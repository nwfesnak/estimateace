/**
 * AI job renderings: keep them apart from Site Photos, and decide where each one shows.
 *
 * Site Photos (`photoUrls`, `items[n].photos`) are real photos of the job. AI renderings are
 * generated images. They used to share one list: the rendering picker listed every Site Photo,
 * and a photo uploaded in the rendering section was also appended to `photoUrls`. Now:
 *
 *   - Photos taken / picked for a rendering live in `profile._jobRenderPhotos` only.
 *   - Older documents may still have rendering uploads (`<uid>/render/source-…`) inside
 *     `photoUrls`. `splitRenderPhotos` moves those to the rendering list in memory, so they
 *     stop showing as Site Photos without any database migration and nothing is lost: the
 *     next normal save of that document stores them under `_jobRenderPhotos`.
 *   - After a rendering is generated the user places it: on a line item (shown under that
 *     line) or in the "AI Rendering Photos" section of the estimate / invoice. Renderings saved
 *     before placement existed have no `placement` and keep showing in the section, as before.
 *
 * Pure functions only (unit-tested in scripts/test-job-render-placement.test.mjs).
 */

export const AI_RENDERING_SECTION_TITLE = 'AI Rendering Photos';
export const AI_RENDERING_DISCLAIMER = 'This is only an AI rendering. Final results may vary.';
/** Most photos one generate tap may send (each one is a separate AI rendering request). */
export const MAX_RENDER_PHOTOS_PER_GENERATE = 4;

export type RenderingPlacement = 'line' | 'section' | 'unplaced';

export type PlaceableRendering = {
  id: string;
  resultPath?: string;
  sourcePath?: string;
  lineItemId?: number | string | null;
  placement?: RenderingPlacement | string | null;
  status?: string;
};

function decodeRef(ref: string): string {
  let s = String(ref || '').split('?')[0];
  try {
    s = decodeURIComponent(s);
  } catch {
    /* keep raw */
  }
  return s;
}

/** True for files the rendering section uploaded or generated (`<uid>/render/source-…`, `…/render/result-…`). */
export function isRenderMediaPath(ref: unknown): boolean {
  if (typeof ref !== 'string' || !ref.trim()) return false;
  return /(^|\/)render\/(source|result)-[^/]+$/i.test(decodeRef(ref));
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
}

/**
 * Split a document's saved site photo list from its rendering photos.
 * `photoUrls` = the row's site photo refs, `renderPhotos` = `profile._jobRenderPhotos`.
 * Order is kept; duplicates are dropped.
 */
export function splitRenderPhotos(
  photoUrls: unknown,
  renderPhotos?: unknown
): { sitePhotos: string[]; renderPhotos: string[] } {
  const sitePhotos: string[] = [];
  const render: string[] = [];
  for (const ref of strList(renderPhotos)) if (!render.includes(ref)) render.push(ref);
  for (const ref of strList(photoUrls)) {
    if (isRenderMediaPath(ref)) {
      if (!render.includes(ref)) render.push(ref);
    } else if (!sitePhotos.includes(ref)) {
      sitePhotos.push(ref);
    }
  }
  return { sitePhotos, renderPhotos: render };
}

/** Site photos only (drops any rendering upload still stored in an older `photoUrls`). */
export function sitePhotosOnly(photoUrls: unknown): string[] {
  return splitRenderPhotos(photoUrls).sitePhotos;
}

function sameLine(a: unknown, b: unknown): boolean {
  if (a == null || b == null) return false;
  return String(a).trim() !== '' && String(a) === String(b);
}

/**
 * Where a rendering shows. Saved before placement existed (no field) → 'section', so older
 * documents keep showing their renderings. A line placement whose line no longer exists
 * (when `lineIds` is given) falls back to 'unplaced' so the user can choose again.
 */
export function renderingPlacement(r: PlaceableRendering, lineIds?: Array<string | number>): RenderingPlacement {
  const p = r?.placement;
  if (p === 'unplaced') return 'unplaced';
  if (p === 'line') {
    if (r.lineItemId == null || String(r.lineItemId).trim() === '') return 'unplaced';
    if (lineIds && !lineIds.some((id) => sameLine(id, r.lineItemId))) return 'unplaced';
    return 'line';
  }
  return 'section';
}

function isReady(r: PlaceableRendering): boolean {
  return !!r && r.status !== 'error' && !!String(r.resultPath || '').trim();
}

/** Renderings shown in the "AI Rendering Photos" section of the estimate / invoice. */
export function sectionRenderings<T extends PlaceableRendering>(list: T[], lineIds?: Array<string | number>): T[] {
  return (list || []).filter((r) => isReady(r) && renderingPlacement(r, lineIds) === 'section');
}

/** Renderings attached to one line item (shown under that line). */
export function lineRenderings<T extends PlaceableRendering>(list: T[], lineId: string | number | null | undefined): T[] {
  if (lineId == null) return [];
  return (list || []).filter(
    (r) => isReady(r) && renderingPlacement(r) === 'line' && sameLine(r.lineItemId, lineId)
  );
}

/** Renderings that will appear anywhere on the document (section + on a line that still exists). */
export function placedRenderings<T extends PlaceableRendering>(list: T[], lineIds?: Array<string | number>): T[] {
  return (list || []).filter((r) => isReady(r) && renderingPlacement(r, lineIds) !== 'unplaced');
}

export type PlacementTarget = { kind: 'section' } | { kind: 'line'; lineItemId: number | string } | { kind: 'unplaced' };

/**
 * Return a new list with one rendering placed. A line target must be one of `lineIds`;
 * otherwise the list is returned unchanged (same reference) so callers can detect it.
 */
export function placeRendering<T extends PlaceableRendering>(
  list: T[],
  id: string,
  target: PlacementTarget,
  lineIds: Array<string | number> = []
): T[] {
  if (!list.some((r) => r.id === id)) return list;
  if (target.kind === 'line' && !lineIds.some((l) => sameLine(l, target.lineItemId))) return list;
  return list.map((r) => {
    if (r.id !== id) return r;
    if (target.kind === 'line') {
      const numeric = Number(target.lineItemId);
      return {
        ...r,
        placement: 'line',
        lineItemId: Number.isFinite(numeric) && String(numeric) === String(target.lineItemId) ? numeric : target.lineItemId,
      };
    }
    return { ...r, placement: target.kind };
  });
}

/** Rendering photos selected for one generate tap (kept to the list, de-duplicated, capped). */
export function renderPhotosToGenerate(selected: string[], available: string[]): string[] {
  const out: string[] = [];
  for (const p of selected || []) {
    if (available.includes(p) && !out.includes(p)) out.push(p);
    if (out.length >= MAX_RENDER_PHOTOS_PER_GENERATE) break;
  }
  return out;
}
