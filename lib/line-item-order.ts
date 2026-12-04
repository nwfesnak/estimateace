/**
 * Reorder estimate / invoice line items (editor drag handle + move up/down buttons).
 *
 * The saved order IS the `items` array order. Every customer-facing view (client approval
 * page, print / PDF preview, email body, estimate → invoice conversion) renders `items` in
 * array order, so moving an entry inside the array moves the whole line everywhere.
 *
 * Everything attached to a line lives on the line object itself (line photos `photos`,
 * breakdowns, `optional` / `clientSelected`, internal `translation*`) or points at the
 * line's stable `id` (AI renderings `lineItemId`, email line-photo map keyed by id).
 * Reordering moves object references, so all of that travels with its line.
 *
 * The only order-dependent keys are the fallbacks used for lines WITHOUT an id
 * (`lineOptionId` → `idx-<index>`, lib/optional-line-items.ts). Before a move we give such
 * lines a stable id and rewrite `idx-N` references to it, so nothing keyed by position
 * can jump to a different line.
 */

export type LineLike = Record<string, unknown> & { id?: unknown };

export function lineHasId(item: unknown): boolean {
  if (!item || typeof item !== 'object') return false;
  const id = (item as { id?: unknown }).id;
  return id != null && String(id).trim() !== '';
}

function defaultMakeId(index: number): string {
  return `line-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 8)}`;
}

export type StableIdAssignment = {
  /** Position of the line in the array BEFORE any move. */
  index: number;
  id: string;
  /** The positional fallback this line used before it had an id. */
  fallbackKey: string;
};

/**
 * Give every line without an id a stable, unique id. Lines that already have an id are
 * returned unchanged (same object). Duplicate ids are left alone (not created here).
 */
export function withStableLineIds<T>(
  items: readonly T[],
  makeId: (index: number) => string = defaultMakeId
): { items: T[]; assigned: StableIdAssignment[]; changed: boolean } {
  const list = Array.isArray(items) ? items : [];
  const used = new Set<string>();
  for (const it of list) if (lineHasId(it)) used.add(String((it as LineLike).id));
  const assigned: StableIdAssignment[] = [];
  const next = list.map((it, index) => {
    if (!it || typeof it !== 'object' || lineHasId(it)) return it;
    let id = makeId(index);
    let n = 1;
    while (used.has(id) || id.trim() === '') id = `${makeId(index)}-${n++}`;
    used.add(id);
    assigned.push({ index, id, fallbackKey: `idx-${index}` });
    return { ...(it as object), id } as T;
  });
  return { items: next, assigned, changed: assigned.length > 0 };
}

/**
 * Rewrite rendering placements that point at a positional `idx-N` key to the stable id
 * that line just received. Returns the same array when nothing changed.
 */
export function remapRenderingLineRefs<T>(renderings: readonly T[], assigned: readonly StableIdAssignment[]): T[] {
  const list = Array.isArray(renderings) ? (renderings as T[]) : [];
  if (!assigned.length) return list;
  const map = new Map(assigned.map((a) => [a.fallbackKey, a.id] as const));
  let changed = false;
  const next = list.map((r) => {
    if (!r || typeof r !== 'object') return r;
    const ref = (r as { lineItemId?: unknown }).lineItemId;
    if (ref == null) return r;
    const repl = map.get(String(ref));
    if (repl == null) return r;
    changed = true;
    return { ...(r as object), lineItemId: repl } as T;
  });
  return changed ? next : list;
}

function validIndex(i: unknown, length: number): i is number {
  return typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < length;
}

/**
 * Move the line at `from` so it ends up at position `to` (both indexes in the CURRENT array).
 * Out-of-range or equal indexes return a shallow copy in the same order.
 */
export function moveLineItem<T>(items: readonly T[], from: number, to: number): T[] {
  const list = Array.isArray(items) ? [...items] : [];
  if (!validIndex(from, list.length) || !validIndex(to, list.length) || from === to) return list;
  const [moved] = list.splice(from, 1);
  list.splice(to, 0, moved);
  return list;
}

/** Move a line one step up (-1) or down (+1). At the ends it is a no-op. */
export function moveLineItemStep<T>(items: readonly T[], index: number, dir: -1 | 1): T[] {
  return moveLineItem(items, index, index + dir);
}

export function canMoveLineItem(index: number, dir: -1 | 1, length: number): boolean {
  return validIndex(index, length) && validIndex(index + dir, length);
}

/**
 * While dragging, which slot the dragged line would land in, from the pointer's Y and the
 * current on-screen rects of the line cards (in array order). Uses card midpoints: above a
 * card's middle → take that card's slot.
 */
export function dropIndexFromPointerY(
  pointerY: number,
  rects: ReadonlyArray<{ top: number; bottom: number }>
): number {
  if (!rects.length) return 0;
  for (let i = 0; i < rects.length; i++) {
    const mid = (rects[i].top + rects[i].bottom) / 2;
    if (pointerY < mid) return i;
  }
  return rects.length - 1;
}

/**
 * Full reorder used by the editor: stabilise ids (for lines without one), then move.
 * Returns the new items plus any id assignments so the caller can remap id references.
 */
export function reorderLineItems<T>(
  items: readonly T[],
  from: number,
  to: number,
  makeId?: (index: number) => string
): { items: T[]; assigned: StableIdAssignment[]; moved: boolean } {
  const stable = withStableLineIds(items, makeId);
  const movedItems = moveLineItem(stable.items, from, to);
  const moved =
    movedItems.length === stable.items.length && movedItems.some((it, i) => it !== stable.items[i]);
  return { items: moved ? movedItems : stable.items, assigned: stable.assigned, moved };
}
