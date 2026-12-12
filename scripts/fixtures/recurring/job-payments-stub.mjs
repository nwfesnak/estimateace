export const CARD_PAYMENTS_NOT_SET_UP = 'x';
export const CARD_PAYMENTS_NOT_SET_UP_CODE = 'x';
export async function ensureConnectReady() { return { ready: true, accountId: 'acct_test_connected' }; }
export async function getPaymentAccount() { return { stripe_account_id: 'acct_test_connected' }; }
