/**
 * Wording for the sent estimate / invoice email + SMS (app/api/documents/send/route.ts).
 *
 * The main button opens the /client/approve page where the client can LOOK first (details,
 * photos) and then approve / pay. The amount shown near the button says what is due and that
 * the approve / pay step is on the next page. Pure functions so they can be unit tested.
 */

export type EmailDocType = 'estimate' | 'invoice';

/** Main button text. Estimates mention photos only when the email actually includes some. */
export function emailButtonLabel(documentType: EmailDocType, hasPhotos: boolean): string {
  if (documentType === 'invoice') return 'View invoice';
  return hasPhotos ? 'View estimate & photos' : 'View estimate';
}

/** Link label used in the SMS ("View & approve: <link>"). */
export function emailSmsLinkLabel(documentType: EmailDocType): string {
  return documentType === 'estimate' ? 'View & approve' : 'View & pay';
}

/** Line under the button: the amount, and that approving / paying happens on the next page. */
export function emailButtonSublineText(input: {
  documentType: EmailDocType;
  /** What the client would pay now (deposit for an estimate, balance for an invoice). */
  amountDueNow: number;
  totalDueLabel: string;
  totalDueAmount: number;
  moneyText: string;
}): string {
  const due = input.amountDueNow >= 0.5 && input.totalDueAmount >= 0.5;
  if (input.documentType === 'estimate') {
    return due
      ? `${input.totalDueLabel} ${input.moneyText} — you can approve and pay on the next page.`
      : 'You can approve this estimate on the next page.';
  }
  return due
    ? `${input.totalDueLabel} ${input.moneyText} — you can pay on the next page.`
    : 'You can review this invoice on the next page.';
}
