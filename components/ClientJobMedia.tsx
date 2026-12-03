'use client';

/* eslint-disable @next/next/no-img-element -- short-lived signed Supabase URLs, not optimizable */
import * as React from 'react';
import { PhotoViewer, type ViewerPhoto } from '@/components/PhotoViewer';
import { AI_RENDERING_DISCLAIMER, AI_RENDERING_SECTION_TITLE } from '@/lib/job-render-placement';

export type ClientJobMediaData = {
  photos?: Array<{ url: string }>;
  renderings?: Array<{
    beforeUrl: string | null;
    afterUrl: string;
    label: string;
    /** 'line' renderings show under their line item (ClientLineRenderingStrip), not in the section. */
    placement?: 'line' | 'section';
    lineId?: string | null;
  }>;
  expiresAt?: string | null;
  /** Per-line photos keyed by the line id from the document's items list. */
  linePhotos?: Record<string, Array<{ url: string }>>;
  /** Line photos repeated in the Site Photos section, captioned by line. */
  siteLinePhotos?: Array<{ caption: string; photos: Array<{ url: string }> }>;
};

type Props = {
  media?: ClientJobMediaData | null;
  /** Called when a signed URL has expired so the page can fetch fresh ones. */
  onExpired?: () => void;
};

const RENDERING_NOTE = AI_RENDERING_DISCLAIMER;

/** Small "tap to enlarge" cue printed on a thumbnail corner (the button itself is the tap target). */
function EnlargeBadge() {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute bottom-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-[11px] leading-none text-white"
    >
      ⤢
    </span>
  );
}

/** Customer approve-page gallery: site photos + the AI Rendering Photos section. */
export function ClientJobMedia({ media, onExpired }: Props) {
  const photos = media?.photos || [];
  // Renderings placed on a line item show under that line instead (see ClientLineRenderingStrip).
  const renderings = (media?.renderings || []).filter((r) => r.placement !== 'line');
  const lineGroups = (media?.siteLinePhotos || []).filter((g) => g.photos?.length);
  const linePhotoTotal = lineGroups.reduce((n, g) => n + g.photos.length, 0);
  // Which section's photos the viewer is paging through, and where. The photo list is derived
  // from `media` on every render, so a refreshed set of signed URLs swaps in while it is open.
  const [viewer, setViewer] = React.useState<{ section: 'site' | 'renderings'; index: number } | null>(null);
  const expiredRef = React.useRef(false);

  React.useEffect(() => {
    expiredRef.current = false;
  }, [media?.expiresAt]);

  const siteViewerPhotos = React.useMemo<ViewerPhoto[]>(() => {
    const out: ViewerPhoto[] = photos.map((p, i) => ({ url: p.url, alt: `Site photo ${i + 1}` }));
    for (const g of lineGroups) {
      g.photos.forEach((p, i) => out.push({ url: p.url, alt: `${g.caption} photo ${i + 1}`, caption: g.caption }));
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media]);

  const renderingViewerPhotos = React.useMemo<ViewerPhoto[]>(() => {
    const out: ViewerPhoto[] = [];
    for (const r of renderings) {
      if (r.beforeUrl) out.push({ url: r.beforeUrl, alt: 'Before (photo)', caption: r.label || 'Before' });
      out.push({ url: r.afterUrl, alt: 'AI rendering', caption: r.label || 'AI rendering', note: RENDERING_NOTE });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media]);

  if (photos.length === 0 && renderings.length === 0 && linePhotoTotal === 0) return null;

  const handleError = () => {
    if (expiredRef.current) return;
    expiredRef.current = true;
    onExpired?.();
  };

  const thumb = (
    section: 'site' | 'renderings',
    index: number,
    url: string,
    alt: string,
    className?: string
  ) => (
    <button
      type="button"
      onClick={() => setViewer({ section, index })}
      className={`relative block w-full overflow-hidden rounded-lg border bg-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500 ${className || ''}`}
      aria-label={`View larger: ${alt}`}
    >
      <img
        src={url}
        alt={alt}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={handleError}
        className="h-full w-full object-cover"
      />
      <EnlargeBadge />
    </button>
  );

  // Index of each photo inside its section's viewer list (same order as the lists above).
  let renderingIndex = 0;
  let siteIndex = 0;
  const sitePhotoIndexes = photos.map(() => siteIndex++);
  const lineIndexes = lineGroups.map((g) => g.photos.map(() => siteIndex++));

  const viewerPhotos = viewer?.section === 'renderings' ? renderingViewerPhotos : siteViewerPhotos;

  return (
    <div className="space-y-4" data-testid="client-job-media">
      {renderings.length > 0 && (
        <section
          className="rounded-xl border border-amber-300 bg-amber-50/60 p-3 space-y-3"
          data-testid="client-ai-rendering-section"
        >
          <div>
            <p className="text-sm font-semibold text-slate-900">{AI_RENDERING_SECTION_TITLE}</p>
            <p
              className="mt-1 rounded-md border border-amber-300 bg-white/70 px-2 py-1.5 text-xs font-semibold text-amber-900"
              data-testid="ai-rendering-disclaimer"
            >
              ⚠️ {AI_RENDERING_DISCLAIMER}
            </p>
            <p className="mt-1 text-xs font-medium text-slate-600" data-testid="tap-to-enlarge-hint">
              Tap a picture to enlarge it.
            </p>
          </div>
          {renderings.map((r, i) => {
            const beforeIdx = r.beforeUrl ? renderingIndex++ : -1;
            const afterIdx = renderingIndex++;
            return (
              <figure key={`${r.afterUrl}-${i}`} className="space-y-1">
                {r.label ? <figcaption className="text-xs font-medium text-slate-700">{r.label}</figcaption> : null}
                <div className={`grid gap-2 ${r.beforeUrl ? 'grid-cols-2' : 'grid-cols-1'}`}>
                  {r.beforeUrl ? (
                    <div>
                      {thumb('renderings', beforeIdx, r.beforeUrl, 'Before (photo)', 'aspect-[4/3]')}
                      <p className="mt-1 text-center text-[11px] text-slate-600">Before</p>
                    </div>
                  ) : null}
                  <div>
                    {thumb('renderings', afterIdx, r.afterUrl, 'AI rendering', 'aspect-[4/3]')}
                    <p className="mt-1 text-center text-[11px] font-medium text-amber-900">
                      AI rendering
                    </p>
                  </div>
                </div>
              </figure>
            );
          })}
        </section>
      )}

      {(photos.length > 0 || linePhotoTotal > 0) && (
        <section className="space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-sm font-semibold text-slate-900">Site photos ({photos.length + linePhotoTotal})</p>
            <p className="text-xs font-medium text-emerald-700" data-testid="tap-to-enlarge-hint">
              Tap a photo to enlarge
            </p>
          </div>
          {photos.length > 0 && (
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {photos.map((p, i) => (
                <React.Fragment key={`${p.url}-${i}`}>
                  {thumb('site', sitePhotoIndexes[i], p.url, `Site photo ${i + 1}`, 'aspect-square')}
                </React.Fragment>
              ))}
            </div>
          )}
          {lineGroups.map((g, gi) => (
            <div key={`${g.caption}-${gi}`} className="space-y-1" data-testid="client-site-line-photos">
              <p className="text-xs font-medium text-slate-600">{g.caption}</p>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {g.photos.map((p, i) => (
                  <React.Fragment key={`${p.url}-${i}`}>
                    {thumb('site', lineIndexes[gi][i], p.url, `${g.caption} photo ${i + 1}`, 'aspect-square')}
                  </React.Fragment>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}

      {viewer && viewerPhotos.length > 0 && (
        <PhotoViewer
          photos={viewerPhotos}
          index={viewer.index}
          onIndexChange={(index) => setViewer((v) => (v ? { ...v, index } : v))}
          onClose={() => setViewer(null)}
          onImageError={handleError}
        />
      )}
    </div>
  );
}

/** Customer approve page: up to 5 photos shown under one line's description. */
export function ClientLinePhotoStrip({
  photos,
  lineLabel,
  onExpired,
}: {
  photos?: Array<{ url: string }> | null;
  lineLabel: string;
  onExpired?: () => void;
}) {
  const [viewerIndex, setViewerIndex] = React.useState<number | null>(null);
  const expiredRef = React.useRef(false);
  const list = (photos || []).filter((p) => p?.url).slice(0, 5);
  React.useEffect(() => {
    expiredRef.current = false;
  }, [photos]);
  if (list.length === 0) return null;
  const handleError = () => {
    if (expiredRef.current) return;
    expiredRef.current = true;
    onExpired?.();
  };
  const viewerPhotos: ViewerPhoto[] = list.map((p, i) => ({
    url: p.url,
    alt: `${lineLabel} photo ${i + 1}`,
    caption: lineLabel,
  }));
  return (
    <>
      <p className="mt-2 text-[11px] font-medium text-emerald-700" data-testid="tap-to-enlarge-hint">
        Tap a photo to enlarge
      </p>
      <div className="mt-1 flex flex-wrap gap-2" data-testid="client-line-photos">
        {list.map((p, i) => (
          <button
            key={`${p.url}-${i}`}
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setViewerIndex(i);
            }}
            className="relative h-16 w-16 sm:h-20 sm:w-20 overflow-hidden rounded-md border bg-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            aria-label={`View larger: ${lineLabel} photo ${i + 1}`}
          >
            <img
              src={p.url}
              alt={`${lineLabel} photo ${i + 1}`}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={handleError}
              className="h-full w-full object-cover"
            />
            <EnlargeBadge />
          </button>
        ))}
      </div>
      {viewerIndex !== null && (
        <PhotoViewer
          photos={viewerPhotos}
          index={viewerIndex}
          onIndexChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
          onImageError={handleError}
        />
      )}
    </>
  );
}

/** Customer approve page: AI renderings the contractor attached to one line, with the disclaimer. */
export function ClientLineRenderingStrip({
  renderings,
  lineId,
  lineLabel,
  onExpired,
}: {
  renderings?: ClientJobMediaData['renderings'] | null;
  lineId: string;
  lineLabel: string;
  onExpired?: () => void;
}) {
  const [viewerIndex, setViewerIndex] = React.useState<number | null>(null);
  const expiredRef = React.useRef(false);
  const list = (renderings || []).filter(
    (r) => r?.afterUrl && r.placement === 'line' && lineId !== '' && String(r.lineId ?? '') === lineId
  );
  React.useEffect(() => {
    expiredRef.current = false;
  }, [renderings]);
  if (list.length === 0) return null;
  const handleError = () => {
    if (expiredRef.current) return;
    expiredRef.current = true;
    onExpired?.();
  };
  const viewerPhotos: ViewerPhoto[] = list.map((r, i) => ({
    url: r.afterUrl,
    alt: `${lineLabel} AI rendering ${i + 1}`,
    caption: lineLabel,
    note: RENDERING_NOTE,
  }));
  return (
    <div className="mt-2" data-testid="client-line-renderings">
      <p className="text-[11px] font-semibold text-violet-800">AI rendering</p>
      <div className="mt-1 flex flex-wrap gap-2">
        {list.map((r, i) => (
          <button
            key={`${r.afterUrl}-${i}`}
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setViewerIndex(i);
            }}
            className="relative h-20 w-28 overflow-hidden rounded-md border border-violet-200 bg-slate-100 focus:outline-none focus:ring-2 focus:ring-violet-500"
            aria-label={`View larger: ${lineLabel} AI rendering ${i + 1}`}
          >
            <img
              src={r.afterUrl}
              alt={`${lineLabel} AI rendering ${i + 1}`}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={handleError}
              className="h-full w-full object-cover"
            />
            <EnlargeBadge />
          </button>
        ))}
      </div>
      <p className="mt-1 text-[11px] font-semibold text-amber-900" data-testid="ai-rendering-disclaimer">
        ⚠️ {AI_RENDERING_DISCLAIMER}
      </p>
      {viewerIndex !== null && (
        <PhotoViewer
          photos={viewerPhotos}
          index={viewerIndex}
          onIndexChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
          onImageError={handleError}
        />
      )}
    </div>
  );
}
