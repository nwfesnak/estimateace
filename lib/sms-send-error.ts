/** Plain-English reason a text did not go out (shown to the contractor, who can act on it). */
export function friendlySmsFailure(result: {
  error?: string;
  optedOut?: boolean;
  errorCode?: number;
}): string {
  if (result.optedOut || result.errorCode === 21610) {
    return 'this number replied STOP to EstimateAce texts, so carriers block our messages. Send it by email instead, or ask your client to text START to the EstimateAce number.';
  }
  return String(result.error || 'the text could not be sent.');
}
