/**
 * Safety caps for line items on client views, emails, and send payloads.
 * These are intentionally large so real estimates are not truncated.
 */
export const LINE_ITEM_DESCRIPTION_MAX = 12_000;
export const LINE_ITEM_LIST_MAX = 500;

export function clipLineItemDescription(value: unknown, fallback = 'Line item'): string {
  const raw = String(value ?? '');
  const text = raw.length > 0 ? raw : fallback;
  return text.slice(0, LINE_ITEM_DESCRIPTION_MAX);
}

export function clipLineItemList<T>(items: T[] | null | undefined): T[] {
  return (items || []).slice(0, LINE_ITEM_LIST_MAX);
}

/** CSS classes for full, wrapping line-item descriptions (no clamp or ellipsis). */
export const LINE_ITEM_DESCRIPTION_WRAP_CLASS = 'whitespace-pre-wrap break-words';

/** Inline styles for descriptions in HTML emails. */
export const LINE_ITEM_DESCRIPTION_EMAIL_STYLE =
  'white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;';
