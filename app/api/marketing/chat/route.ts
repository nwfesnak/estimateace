import { NextRequest, NextResponse } from 'next/server';
import { clientIp, rateLimit } from '@/lib/rate-limit';
import { getXaiApiKey, getXaiChatModel, reasoningEffortFields } from '@/lib/xai-config';
import { MARKETING_FALLBACK, MARKETING_KNOWLEDGE } from '@/lib/marketing-knowledge';
import { sendEmailNotification } from '@/lib/notifications';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED_ORIGINS = new Set([
  'https://estimateace.com',
  'https://www.estimateace.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);


function corsHeaders(origin: string | null): HeadersInit {
  // Reflect only allowlisted origins — never "*" and never a foreign Origin.
  const allow = origin && ALLOWED_ORIGINS.has(origin) ? origin : null;
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
  if (allow) headers['Access-Control-Allow-Origin'] = allow;
  return headers;
}


function supportInbox(): string {
  return (
    (process.env.ADMIN_EMAIL || '').trim() ||
    (process.env.SUPPORT_EMAIL || '').trim() ||
    (process.env.NEXT_PUBLIC_SUPPORT_EMAIL || '').trim() ||
    'admin@estimateace.com'
  );
}

function looksLikeConfidentAnswer(text: string): boolean {
  const t = text.toLowerCase();
  if (t.includes('__need_human__')) return false;
  if (t.includes("i don't know") || t.includes('i do not know')) return false;
  if (t.includes("i'm not sure") || t.includes('i am not sure')) return false;
  if (t.includes("can't find") || t.includes('cannot find')) return false;
  if (t.includes('someone will get back') || t.includes('within 48 hours') || t.includes('within 49 hours')) return false;
  return text.trim().length > 40;
}

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders(request.headers.get('origin')),
  });
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get('origin');
  const headers = corsHeaders(origin);

  try {
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return NextResponse.json({ error: 'Origin not allowed' }, { status: 403, headers });
    }

    const ip = clientIp(request);
    const perIp = await rateLimit(`mkt-chat:ip:${ip}`, 60 * 60, 20);
    const global = perIp.allowed ? await rateLimit('mkt-chat:global', 24 * 60 * 60, 2000) : perIp;
    if (!perIp.allowed || !global.allowed) {
      return NextResponse.json(
        { error: 'Too many messages. Please try again later.' },
        { status: 429, headers }
      );
    }

    const body = await request.json().catch(() => ({}));
    const question = String(body.question || body.message || '').trim().slice(0, 1500);
    const name = String(body.name || '').trim().slice(0, 120);
    const email = String(body.email || '').trim().slice(0, 200);
    const history = Array.isArray(body.history) ? body.history.slice(-6) : [];

    if (!question) {
      return NextResponse.json({ error: 'Please enter a question.' }, { status: 400, headers });
    }

    const apiKey = getXaiApiKey();
    let answer = '';
    let needsHuman = false;

    if (!apiKey) {
      needsHuman = true;
      answer = MARKETING_FALLBACK;
    } else {
      const historyText = history
        .map((h: any) => `${h.role === 'assistant' ? 'Assistant' : 'Visitor'}: ${String(h.text || '').slice(0, 500)}`)
        .join('\n');

      const system = `You are the EstimateAce website assistant for contractors interested in the product.
Answer ONLY using the knowledge base below. Be concise (2–5 short sentences), friendly, and accurate.
If the question is outside the knowledge base, or you are unsure, reply with exactly this token on its own first line: __NEED_HUMAN__
Then on the following lines give a brief polite note.

Knowledge base:
${MARKETING_KNOWLEDGE}`;

      const userContent = [
        historyText ? `Recent chat:\n${historyText}\n` : '',
        `Visitor question: ${question}`,
        name ? `Visitor name: ${name}` : '',
        email ? `Visitor email: ${email}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const model = getXaiChatModel();
      const res = await fetch('https://api.x.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          max_tokens: 500,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: userContent },
          ],
          ...reasoningEffortFields(model),
        }),
      });

      const json = await res.json().catch(() => ({}));
      const raw = String(json?.choices?.[0]?.message?.content || '').trim();

      if (!res.ok || !raw) {
        if (!res.ok) {
          const errMsg = json && typeof json === 'object' ? (json as { error?: { message?: string } }).error?.message : '';
          console.error('marketing/chat xAI error:', res.status, model, errMsg || '');
        }
        needsHuman = true;
        answer = MARKETING_FALLBACK;
      } else if (raw.includes('__NEED_HUMAN__') || !looksLikeConfidentAnswer(raw)) {
        needsHuman = true;
        answer = MARKETING_FALLBACK;
      } else {
        answer = raw.replace(/__NEED_HUMAN__/g, '').trim();
        needsHuman = false;
      }
    }

    // Email the team when we need a human, or when visitor left contact info with a hard question
    if (needsHuman || (email && email.includes('@'))) {
      const inbox = supportInbox();
      void sendEmailNotification(
        inbox,
        needsHuman
          ? `[Website chat] Needs reply within 48h`
          : `[Website chat] Lead question`,
        [
          `Question: ${question}`,
          `AI answered confidently: ${needsHuman ? 'no' : 'yes'}`,
          `AI reply shown to visitor: ${answer}`,
          '',
          `Name: ${name || '(not provided)'}`,
          `Email: ${email || '(not provided)'}`,
          `IP: ${ip}`,
          `Origin: ${origin || '(none)'}`,
        ].join('\n'),
        { companyName: 'EstimateAce Website' }
      ).catch((e) => console.warn('marketing chat notify:', e));
    }

    return NextResponse.json(
      {
        ok: true,
        answer,
        needsHuman,
        followUpHours: needsHuman ? 48 : null,
      },
      { headers }
    );
  } catch (e: unknown) {
    console.error('marketing/chat:', e);
    return NextResponse.json(
      { ok: true, answer: MARKETING_FALLBACK, needsHuman: true, followUpHours: 48 },
      { headers: corsHeaders(origin) }
    );
  }
}
