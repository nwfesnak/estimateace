'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getSupabaseClient } from '@/lib/supabase/client';
import {
  LEAD_FORWARD_EXTRA_EMAILS_KEY,
  MAX_EXTRA_LEAD_FORWARD_EMAILS,
  cleanExtraLeadForwardEmails,
  extraLeadForwardEmailsFromProfile,
  isValidLeadEmail,
  normalizeLeadEmail,
  splitLeadEmailInput,
} from '@/lib/lead-forward-emails';

type Props = {
  /** Owner workspace id (SETTINGS-<id>). */
  workspaceUserId: string | null | undefined;
  /** Preview only: skip Supabase and use these values. */
  preview?: { emails: string[]; primaryEmail?: string };
};

/**
 * Profile → "Also send new leads to": extra email addresses that get a copy of each new
 * AI Receptionist lead email, on top of the Notify email. Saves only its own key in the
 * owner's SETTINGS profile JSON (read-merge-write), so other profile saves can't wipe it.
 */
export function ExtraLeadForwardEmails({ workspaceUserId, preview }: Props) {
  const [emails, setEmails] = useState<string[]>(preview?.emails ?? []);
  const [primary, setPrimary] = useState<string>(preview?.primaryEmail ?? '');
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const loadedFor = useRef<string | null>(null);

  useEffect(() => {
    if (preview || !workspaceUserId || loadedFor.current === workspaceUserId) return;
    const supabase = getSupabaseClient();
    if (!supabase) return;
    loadedFor.current = workspaceUserId;
    void (async () => {
      const { data } = await supabase
        .from('estimates')
        .select('profile')
        .eq('id', `SETTINGS-${workspaceUserId}`)
        .maybeSingle();
      const p = (data?.profile && typeof data.profile === 'object' ? data.profile : {}) as Record<string, unknown> & { aiReceptionist?: { notifyEmail?: string }; email?: string };
      setPrimary(String(p.aiReceptionist?.notifyEmail || p.email || '').trim());
      setEmails(extraLeadForwardEmailsFromProfile(p));
    })();
  }, [workspaceUserId, preview]);

  const persist = async (next: string[]): Promise<boolean> => {
    if (preview) return true;
    const supabase = getSupabaseClient();
    if (!supabase || !workspaceUserId) {
      setStatus('Please sign in to save this setting.');
      return false;
    }
    const { data, error: readError } = await supabase
      .from('estimates')
      .select('profile')
      .eq('id', `SETTINGS-${workspaceUserId}`)
      .maybeSingle();
    if (readError) return false;
    const existing = (data?.profile && typeof data.profile === 'object' ? data.profile : {}) as Record<string, unknown>;
    const sid = `SETTINGS-${workspaceUserId}`;
    const { error } = await supabase.from('estimates').upsert({
      id: sid,
      user_id: workspaceUserId,
      jobName: '__settings__',
      documentType: 'settings',
      items: [],
      invoiceNumber: sid,
      profile: { ...existing, [LEAD_FORWARD_EXTRA_EMAILS_KEY]: next },
      updated_at: new Date().toISOString(),
    });
    return !error;
  };

  const save = async (next: string[], okMessage: string) => {
    setBusy(true);
    try {
      const ok = await persist(next);
      if (ok) {
        setEmails(next);
        setStatus(okMessage);
        return true;
      }
      setStatus('Could not save. Check your connection and try again.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const addDraft = async () => {
    const parts = splitLeadEmailInput(draft);
    if (parts.length === 0) return;
    const bad = parts.filter((p) => !isValidLeadEmail(p));
    if (bad.length) {
      setStatus(`Enter a valid email address (${bad[0]} isn't one).`);
      return;
    }
    const primaryKey = normalizeLeadEmail(primary);
    const fresh = parts.filter((p) => {
      const k = normalizeLeadEmail(p);
      return k !== primaryKey && !emails.includes(k);
    });
    if (fresh.length === 0) {
      setStatus(
        parts.some((p) => normalizeLeadEmail(p) === primaryKey)
          ? 'That is already the main lead email address.'
          : 'That address is already on the list.'
      );
      return;
    }
    if (emails.length + fresh.length > MAX_EXTRA_LEAD_FORWARD_EMAILS) {
      setStatus(`You can add up to ${MAX_EXTRA_LEAD_FORWARD_EMAILS} extra email addresses.`);
      return;
    }
    const next = cleanExtraLeadForwardEmails([...emails, ...fresh], primary).emails;
    if (await save(next, '✅ Extra lead email saved.')) setDraft('');
  };

  const remove = (email: string) =>
    save(
      emails.filter((e) => e !== email),
      '✅ Extra lead email removed.'
    );

  const full = emails.length >= MAX_EXTRA_LEAD_FORWARD_EMAILS;

  return (
    <div className="rounded-xl border border-sky-200 bg-white p-3 space-y-2" data-testid="extra-lead-emails">
      <p className="text-sm font-semibold text-slate-800">Also send new leads to (optional)</p>
      <p className="text-xs text-gray-500 leading-relaxed">
        Add up to {MAX_EXTRA_LEAD_FORWARD_EMAILS} extra email addresses. Each new AI Receptionist lead
        (calls and texts) is also emailed to them, on top of{' '}
        {primary ? (
          <>
            your lead notification email <strong className="break-all">{primary}</strong>
          </>
        ) : (
          'your lead notification email'
        )}
        .
      </p>
      {emails.length > 0 && (
        <ul className="space-y-1.5">
          {emails.map((email) => (
            <li
              key={email}
              className="flex items-center justify-between gap-2 rounded-lg border bg-slate-50 px-2 py-1.5"
            >
              <span className="text-sm text-slate-800 break-all">{email}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void remove(email)}
                aria-label={`Remove ${email}`}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!full && (
        <div className="flex flex-col sm:flex-row gap-2">
          <Input
            type="email"
            inputMode="email"
            autoComplete="off"
            placeholder="office@example.com"
            aria-label="Extra lead email address"
            value={draft}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void addDraft();
              }
            }}
            className="bg-white flex-1 max-w-md"
          />
          <Button
            type="button"
            size="sm"
            disabled={busy || !draft.trim()}
            onClick={() => void addDraft()}
            className="bg-[#10b981] text-white"
          >
            Add email
          </Button>
        </div>
      )}
      <p className="text-[11px] text-gray-500">
        {emails.length} of {MAX_EXTRA_LEAD_FORWARD_EMAILS} extra addresses
      </p>
      {status && (
        <p className="text-xs text-slate-700" role="status">
          {status}
        </p>
      )}
    </div>
  );
}

export default ExtraLeadForwardEmails;
