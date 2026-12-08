import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { sendEmailNotification, sendSmsNotification } from '@/lib/notifications';
import { createClientActionToken } from '@/lib/client-action-token';
import { getAppUrl } from '@/lib/stripe-server';
import { computeDocumentGrandTotal } from '@/lib/document-totals';
import {
  invoiceReminderDue,
  isInvoiceDocument,
  isInvoiceSettledForReminders,
  normalizeInvoiceReminderDays,
  profileOf,
  readInvoiceReminderCount,
  recipientEmails,
  recipientPhones,
  type InvoiceReminderDays,
} from '@/lib/invoice-reminders';
import {
  isInvoiceNotificationsPaused,
  readInvoiceNotificationState,
  withInvoiceNotificationSent,
  type InvoiceNotificationChannel,
  type InvoiceNotificationStateMap,
} from '@/lib/invoice-notification-state';
import { settingsRowId, updateSettingsProfile } from '@/lib/invoice-notification-state-server';

export const maxDuration = 60;

/** Fresh read of the per-invoice pause flag (SETTINGS profile) just before a reminder goes out. */
async function pausedNow(
  admin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  ownerId: string,
  invoiceId: string
): Promise<boolean> {
  if (!ownerId || !invoiceId) return false;
  try {
    const { data } = await admin
      .from('estimates')
      .select('profile')
      .eq('id', settingsRowId(ownerId))
      .maybeSingle();
    return isInvoiceNotificationsPaused(readInvoiceNotificationState(profileOf(data)), invoiceId);
  } catch {
    return false;
  }
}

function money(n: number) {
  return `$${Number(n || 0).toFixed(2)}`;
}

function escapeHtml(s: string) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Daily job: unpaid sent invoices get a client email and text on the
 * contractor's cadence (every 2, 4, or 6 days) until marked paid.
 * Cadence 0 sends nothing here — only the Send button emails the client.
 */
export async function GET(request: NextRequest) {
  const cronSecret = (process.env.CRON_SECRET || '').trim();
  const authHeader = request.headers.get('authorization');

  if (!cronSecret) {
    if (process.env.NODE_ENV === 'production' || process.env.VERCEL) {
      return NextResponse.json(
        { error: 'CRON_SECRET is not configured. Refusing to run invoice reminders.' },
        { status: 503 }
      );
    }
  } else if (authHeader !== `Bearer ${cronSecret}`) {
    // Vercel Cron sends Authorization: Bearer $CRON_SECRET. The x-vercel-cron header is
    // not trusted because anyone can send it.
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const admin = getSupabaseAdmin();
  if (!admin) {
    return NextResponse.json(
      { error: 'Supabase service role not configured for invoice reminders.' },
      { status: 500 }
    );
  }

  const { data, error } = await admin.from('estimates').select('*').limit(2000);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const appUrl = getAppUrl(request.url);
  const nowIso = new Date().toISOString();
  const intervalByUser = new Map<string, InvoiceReminderDays>();
  const notificationStateByUser = new Map<string, InvoiceNotificationStateMap>();
  for (const row of data || []) {
    const id = String(row.id || '');
    const docType = String(row.documentType ?? row.documenttype ?? '').toLowerCase();
    if (!id.startsWith('SETTINGS-') && docType !== 'settings') continue;
    const uid = String(row.user_id || id.replace(/^SETTINGS-/, '')).trim();
    if (!uid) continue;
    intervalByUser.set(uid, normalizeInvoiceReminderDays(profileOf(row).invoiceReminderDays));
    notificationStateByUser.set(uid, readInvoiceNotificationState(profileOf(row)));
  }
  const summary = {
    checked: 0,
    due: 0,
    sent: 0,
    skipped: 0,
    paused: 0,
    errors: [] as string[],
  };

  for (const row of data || []) {
    if (!isInvoiceDocument(row) || isInvoiceSettledForReminders(row)) continue;
    summary.checked += 1;
    // Paused from the dashboard Invoices section: no automatic reminders for this invoice.
    const ownerId = String(row.user_id || '').trim();
    if (isInvoiceNotificationsPaused(notificationStateByUser.get(ownerId), row.id)) {
      summary.paused += 1;
      continue;
    }
    const reminderDays =
      intervalByUser.get(String(row.user_id || '').trim()) ??
      normalizeInvoiceReminderDays(profileOf(row).invoiceReminderDays);
    if (!invoiceReminderDue(row, Date.now(), reminderDays)) {
      summary.skipped += 1;
      continue;
    }

    const { data: fresh, error: freshError } = await admin
      .from('estimates')
      .select('*')
      .eq('id', row.id)
      .maybeSingle();
    const current = fresh || row;
    if (
      freshError ||
      !invoiceReminderDue(current, Date.now(), reminderDays) ||
      isInvoiceSettledForReminders(current)
    ) {
      summary.skipped += 1;
      continue;
    }
    // Re-read the pause flag right before sending in case it was paused during this run.
    if (await pausedNow(admin, ownerId, String(current.id || ''))) {
      summary.paused += 1;
      continue;
    }

    summary.due += 1;
    const profile = profileOf(current);
    const company = String(profile.company || 'Your contractor').trim() || 'Your contractor';
    const invoiceNumber = String(
      current.invoiceNumber || current.invoicenumber || current.id || 'Invoice'
    );
    const jobName = String(current.jobName || current.jobname || 'your project');
    let items = current.items;
    if (typeof items === 'string') {
      try {
        items = JSON.parse(items);
      } catch {
        items = [];
      }
    }
    const total = computeDocumentGrandTotal({
      ...current,
      items: Array.isArray(items) ? items : [],
    });
    const paid = Number(current.amountPaid ?? current.amountpaid) || 0;
    const balance = Math.max(0, Math.round((total - paid) * 100) / 100);
    const companyPhone = String(profile.phone || '').trim();
    const companyEmail = String(profile.email || '').trim();

    let actionUrl = '';
    try {
      const token = createClientActionToken({
        uid: String(current.user_id),
        inv: String(current.id || invoiceNumber),
        typ: 'invoice',
        expDays: 60,
      });
      actionUrl = `${appUrl}/client/approve?token=${encodeURIComponent(token)}`;
    } catch (e: any) {
      summary.errors.push(`${invoiceNumber}: ${e?.message || 'Could not build pay link'}`);
      continue;
    }

    const emails = recipientEmails(current);
    const phones = recipientPhones(current);
    if (emails.length === 0 && phones.length === 0) {
      summary.errors.push(`${invoiceNumber}: no client email or phone`);
      summary.skipped += 1;
      continue;
    }

    const subject = `Reminder: Invoice ${invoiceNumber} from ${company}`;
    const text = [
      `${company}: this is a reminder that invoice ${invoiceNumber} for ${jobName} is still unpaid.`,
      `Balance due: ${money(balance)}.`,
      `Pay now: ${actionUrl}`,
      companyPhone ? `Call ${companyPhone}.` : '',
      `Reminders repeat every ${reminderDays} days until the invoice is paid. Card payments stop them automatically.`,
    ]
      .filter(Boolean)
      .join('\n');

    const html = `<div style="font-family:Arial,sans-serif;color:#0f172a;line-height:1.45">
      <p style="margin:0 0 8px;">${escapeHtml(company)} sent a reminder for invoice <strong>${escapeHtml(invoiceNumber)}</strong>${jobName ? ` (${escapeHtml(jobName)})` : ''}.</p>
      <p style="margin:0 0 12px;font-size:18px;"><strong>Balance due: ${money(balance)}</strong></p>
      <p style="margin:0 0 16px;"><a href="${escapeHtml(actionUrl)}" style="display:inline-block;background:#0f766e;color:#fff;text-decoration:none;padding:10px 16px;border-radius:8px;font-weight:700;">Pay ${money(balance)}</a></p>
      <p style="margin:0;font-size:13px;color:#475569;">This reminder repeats every ${reminderDays} days until the invoice is paid. A card payment stops them automatically.${companyPhone ? ` Call ${escapeHtml(companyPhone)}.` : ''}</p>
    </div>`;

    const smsBody = `${company}: Invoice ${invoiceNumber} is unpaid. Pay ${money(balance)} here: ${actionUrl}${companyPhone ? ` Call ${companyPhone}.` : ''} Reply STOP to opt out.`;

    let notified = false;
    const channels: InvoiceNotificationChannel[] = [];
    for (const email of emails) {
      const result = await sendEmailNotification(email, subject, text, {
        html,
        replyTo: companyEmail,
        companyName: company,
      });
      if (result.ok) {
        notified = true;
        if (!channels.includes('email')) channels.push('email');
      } else if (result.error) summary.errors.push(`${invoiceNumber} email ${email}: ${result.error}`);
    }
    for (const phone of phones) {
      const result = await sendSmsNotification(phone, smsBody);
      if (result.ok) {
        notified = true;
        if (!channels.includes('sms')) channels.push('sms');
      } else if (result.error) summary.errors.push(`${invoiceNumber} sms ${phone}: ${result.error}`);
    }

    if (!notified) {
      summary.skipped += 1;
      continue;
    }

    const nextProfile = {
      ...profile,
      _invoiceLastReminderAt: nowIso,
      _invoiceReminderCount: readInvoiceReminderCount(current) + 1,
    };
    const { error: saveError } = await admin
      .from('estimates')
      .update({ profile: nextProfile, updated_at: nowIso })
      .eq('id', current.id)
      .eq('user_id', current.user_id);
    if (saveError) {
      summary.errors.push(`${invoiceNumber}: sent but could not save reminder time (${saveError.message})`);
    }
    // Dashboard "Last notification" with channel: stored in the company SETTINGS profile.
    try {
      await updateSettingsProfile(admin, ownerId, (p) =>
        withInvoiceNotificationSent(p, String(current.id || ''), {
          at: nowIso,
          channels,
          kind: 'reminder',
        })
      );
    } catch (e: unknown) {
      summary.errors.push(`${invoiceNumber}: sent but could not log notification (${e instanceof Error ? e.message : String(e)})`);
    }
    summary.sent += 1;
  }

  return NextResponse.json({ ok: true, ...summary });
}
