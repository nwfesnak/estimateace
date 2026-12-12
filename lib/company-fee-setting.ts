/**
 * Company "Charge customers a credit card processing fee" setting (chargeCCFee, ccFeePercentage)
 * on the SETTINGS-<owner> row.
 *
 * Every Profile save writes a whole-profile snapshot, so any save made from an out-of-date copy of
 * the profile (a debounced AI price-memory save, another open device, a logo upload) used to write
 * chargeCCFee: false back and silently turn the fee off. Only the fee switch itself (and the
 * explicit Save Profile button) may change these two fields; every other save keeps what is
 * already stored.
 */

type Obj = Record<string, unknown>;

function asObj(v: unknown): Obj {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
}

/**
 * Profile about to be written to SETTINGS. When this save did not come from the fee controls,
 * the stored fee fields win over whatever the caller's in-memory profile holds.
 */
export function keepStoredFeeSetting<T extends Obj>(
  toWrite: T,
  stored: unknown,
  options?: { writeFee?: boolean }
): T {
  if (options?.writeFee) return toWrite;
  const s = asObj(stored);
  const out: Obj = { ...toWrite };
  if (typeof s.chargeCCFee === 'boolean') out.chargeCCFee = s.chargeCCFee;
  if (s.ccFeePercentage !== undefined && s.ccFeePercentage !== null && s.ccFeePercentage !== '' && Number.isFinite(Number(s.ccFeePercentage))) {
    out.ccFeePercentage = Number(s.ccFeePercentage);
  }
  return out as T;
}

/**
 * Same-device guard: a save that is not about the fee uses the live in-memory fee setting
 * (the switch updates it immediately) instead of the possibly older copy the caller captured.
 */
export function applyLiveFeeSetting<T extends Obj>(
  next: T,
  live: unknown,
  options?: { writeFee?: boolean }
): T {
  if (options?.writeFee) return next;
  const l = asObj(live);
  return {
    ...next,
    chargeCCFee: l.chargeCCFee === true,
    ccFeePercentage: l.ccFeePercentage ?? next.ccFeePercentage,
  };
}
