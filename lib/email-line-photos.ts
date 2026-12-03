/**
 * Line item photos in the estimate / invoice email.
 *
 * Same mechanism as Site Photos in the email: the browser signs the storage paths
 * (long-lived signed URLs, createEmailMediaUrls) and sends https URLs; the server only
 * accepts https URLs and renders <img> thumbnails.
 * - `linePhotoUrls` (keyed by line id) always render under their own line.
 * - `siteLinePhotos` (captioned groups) join the "Site photos" block only when the Send
 *   "Site Photos" switch is on (the browser omits them otherwise; the server re-checks
 *   `includeSitePhotos`).
 */
import { LINE_PHOTO_LIMIT } from '@/lib/line-item-photos';
import { AI_RENDERING_DISCLAIMER, AI_RENDERING_SECTION_TITLE } from '@/lib/job-render-placement';

/*
 * Tappable photos: every thumbnail is wrapped in a link to the SAME /client/approve?token=…
 * page the main button opens (`linkUrl`), never to the raw signed image URL. That page signs
 * fresh 15-minute URLs on each visit and has the full-screen photo viewer, so a tap works for
 * the whole 60-day link life, not just the 14-day email image URLs. Without a `linkUrl`
 * (it must be https) the thumbnails render unlinked, exactly as before.
 */

const MAX_LINES = 40;

function httpsUrls(raw: unknown, max: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const u of raw) {
    const v = String(u || '').trim();
    if (!/^https:\/\//i.test(v) || out.includes(v)) continue;
    out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

export function sanitizeEmailLinePhotoUrls(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let n = 0;
  for (const [id, urls] of Object.entries(raw as Record<string, unknown>)) {
    if (n >= MAX_LINES) break;
    const key = String(id).slice(0, 64);
    const list = httpsUrls(urls, LINE_PHOTO_LIMIT);
    if (key && list.length) {
      out[key] = list;
      n++;
    }
  }
  return out;
}

export type EmailSiteLinePhotoGroup = { caption: string; urls: string[] };

export function sanitizeEmailSiteLinePhotos(raw: unknown, includeSitePhotos: boolean): EmailSiteLinePhotoGroup[] {
  if (!includeSitePhotos || !Array.isArray(raw)) return [];
  const out: EmailSiteLinePhotoGroup[] = [];
  for (const g of raw.slice(0, MAX_LINES)) {
    if (!g || typeof g !== 'object') continue;
    const caption = String((g as { caption?: unknown }).caption || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const urls = httpsUrls((g as { urls?: unknown }).urls, LINE_PHOTO_LIMIT);
    if (urls.length) out.push({ caption: caption || 'Line photos', urls });
  }
  return out;
}

type Esc = (s: string) => string;

/** Only a plain https URL may become a photo link; anything else renders unlinked. */
function safeLink(linkUrl: string | undefined): string {
  const v = String(linkUrl || '').trim();
  return /^https:\/\//i.test(v) ? v : '';
}

function linked(imgHtml: string, esc: Esc, linkUrl: string | undefined, label: string): string {
  const href = safeLink(linkUrl);
  if (!href) return imgHtml;
  return `<a href="${esc(href)}" target="_blank" rel="noopener" aria-label="${esc(label)}" style="text-decoration:none;border:0;display:inline-block;">${imgHtml}</a>`;
}

/** Small line under a photo group telling the client that a tap opens them larger. */
export function emailPhotoTapHintHtml(linkUrl: string | undefined, margin = '4px 0 0'): string {
  if (!safeLink(linkUrl)) return '';
  return `<p style="font-size:11px;color:#64748b;margin:${margin};">Tap a photo to view it larger</p>`;
}

/** Thumbnails under one line's description in the email table. */
export function emailLinePhotoThumbsHtml(urls: string[] | undefined, esc: Esc, linkUrl?: string): string {
  const list = (urls || []).slice(0, LINE_PHOTO_LIMIT);
  if (!list.length) return '';
  const imgs = list
    .map((url) =>
      linked(
        `<img src="${esc(url)}" alt="Line photo" width="64" height="64" style="object-fit:cover;border-radius:6px;border:1px solid #e2e8f0;width:64px;height:64px;margin:4px 4px 0 0;" />`,
        esc,
        linkUrl,
        'View this photo larger'
      )
    )
    .join('');
  return `<div style="margin-top:4px;">${imgs}</div>`;
}

function siteThumb(url: string, esc: Esc, alt: string, linkUrl?: string) {
  return linked(
    `<img src="${esc(url)}" alt="${esc(alt)}" width="96" height="96" style="object-fit:cover;border-radius:8px;border:1px solid #e2e8f0;width:96px;height:96px;margin:3px;" />`,
    esc,
    linkUrl,
    'View this photo larger'
  );
}

/** The email "Site photos" block: site photos, then captioned line photo groups. '' when empty. */
export function emailSitePhotosBlockHtml(
  sitePhotoUrls: string[],
  siteLinePhotos: EmailSiteLinePhotoGroup[],
  esc: Esc,
  linkUrl?: string
): string {
  if (!sitePhotoUrls.length && !siteLinePhotos.length) return '';
  const site = sitePhotoUrls.map((u) => siteThumb(u, esc, 'Site photo', linkUrl)).join('');
  const groups = siteLinePhotos
    .map(
      (g) =>
        `<p style="font-size:12px;color:#475569;margin:10px 0 2px;">${esc(g.caption)}</p>${g.urls
          .map((u) => siteThumb(u, esc, `${g.caption} photo`, linkUrl))
          .join('')}`
    )
    .join('');
  return `<div style="margin-top:20px;"><p style="font-size:13px;font-weight:600;margin:0 0 4px;">Site photos</p>${emailPhotoTapHintHtml(linkUrl, '0 0 8px')}${site}${groups}</div>`;
}

export type EmailRendering = { lineDescription: string; notes: string; beforeUrl: string; afterUrl: string };

/** AI Rendering Photos block with the AI-rendering disclaimer (each picture links to the approve page). '' when empty. */
export function emailRenderingsBlockHtml(renderings: EmailRendering[], esc: Esc, linkUrl?: string): string {
  if (!renderings.length) return '';
  const blocks = renderings
    .map((r) => {
      const after = r.afterUrl
        ? linked(
            `<img src="${esc(r.afterUrl)}" alt="After" width="140" style="max-width:100%;border-radius:8px;border:1px solid #ddd6fe;" />`,
            esc,
            linkUrl,
            'View this picture larger'
          )
        : '';
      const before = r.beforeUrl
        ? linked(
            `<img src="${esc(r.beforeUrl)}" alt="Before" width="140" style="max-width:100%;border-radius:8px;border:1px solid #e2e8f0;" />`,
            esc,
            linkUrl,
            'View this picture larger'
          )
        : '';
      const label = r.lineDescription
        ? `<p style="font-size:12px;color:#334155;margin:0 0 4px;">${esc(r.lineDescription)}</p>`
        : '';
      return `<div style="margin:8px 0;">${label}${before} ${after}</div>`;
    })
    .join('');
  return `<div style="margin-top:16px;"><p style="font-size:13px;font-weight:600;margin:0 0 4px;">${esc(AI_RENDERING_SECTION_TITLE)}</p><p style="font-size:12px;font-weight:600;color:#92400e;margin:0 0 8px;">${esc(AI_RENDERING_DISCLAIMER)}</p>${emailPhotoTapHintHtml(linkUrl, '0 0 4px')}${blocks}</div>`;
}
