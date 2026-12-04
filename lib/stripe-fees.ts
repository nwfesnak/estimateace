/**
 * Processing fees passed to the client (payee) only when the contractor
 * enables "charge processing fee" — and only for methods that have fees.
 *
 * No fee methods: Zelle, mail a check, cash (free bank/mail transfer).
 * Fee methods (when enabled): Card/Stripe, Venmo, PayPal (default 2.9% + $0.30).
 */

export const STRIPE_CARD_PERCENT = 2.9;
export const STRIPE_CARD_FIXED_USD = 0.3;

/** Default % for fee-bearing apps (Venmo, PayPal) — same as card unless customized */
export const DEFAULT_METHOD_FEE_PERCENT = 2.9;
export const DEFAULT_METHOD_FEE_FIXED = 0.3;

export type StripeFeeBreakdown = {
  baseAmount: number;
  percentRate: number;
  fixedFee: number;
  feeAmount: number;
  totalAmount: number;
  feeLabel: string;
  feeDescription: string;
  method: string;
};

function roundMoney(n: number) {
  return Math.round(Math.max(0, n) * 100) / 100;
}

/**
 * Methods that can include a processing fee when chargeCCFee is on.
 * Venmo, Zelle, mail check, cash: never charged a processing fee.
 */
export function methodHasProcessingFee(method: string): boolean {
  const m = (method || '').toLowerCase().replace(/[\s-]+/g, '_');
  if (
    m === 'zelle' ||
    m === 'venmo' ||
    m === 'mailcheck' ||
    m === 'mail_check' ||
    m === 'check' ||
    m === 'cash' ||
    m === 'money_order'
  ) {
    return false;
  }
  // Stripe card / PayPal (and similar) only
  if (
    m === 'stripe' ||
    m === 'card' ||
    m === 'apple_pay' ||
    m === 'ach' ||
    m === 'us_bank_account' ||
    m === 'paypal'
  ) {
    return true;
  }
  return false;
}

/**
 * Fee schedule per method.
 * Venmo / Zelle / mail check / cash: always $0.
 * Card / PayPal: rates apply only when contractor enables chargeCCFee.
 */
export function feeRatesForMethod(method: string): { percentRate: number; fixedFee: number; feeLabel: string } {
  const m = (method || 'stripe').toLowerCase();
  if (!methodHasProcessingFee(m)) {
    return {
      percentRate: 0,
      fixedFee: 0,
      feeLabel: 'No processing fee',
    };
  }
  if (m === 'stripe' || m === 'card' || m === 'apple_pay' || m === 'ach' || m === 'us_bank_account') {
    return {
      percentRate: STRIPE_CARD_PERCENT,
      fixedFee: STRIPE_CARD_FIXED_USD,
      feeLabel: 'Card / Stripe processing fee',
    };
  }
  if (m === 'paypal') {
    return {
      percentRate: DEFAULT_METHOD_FEE_PERCENT,
      fixedFee: DEFAULT_METHOD_FEE_FIXED,
      feeLabel: 'PayPal processing fee',
    };
  }
  return {
    percentRate: DEFAULT_METHOD_FEE_PERCENT,
    fixedFee: DEFAULT_METHOD_FEE_FIXED,
    feeLabel: 'Payment processing fee',
  };
}

/**
 * Compute processing fee on a base charge (job amount due).
 * @param baseAmount dollars owed for the job portion
 * @param options.method payment method key
 * @param options.percentRate override % (0 disables %)
 * @param options.fixedFee override fixed $ (0 disables fixed)
 * @param options.chargeFees when false, fee is always $0 (contractor absorbs fees)
 */
export function computeProcessingFee(
  baseAmount: number,
  options?: {
    method?: string;
    percentRate?: number;
    fixedFee?: number;
    /** If false, never add a fee (company does not charge processing fees). Default true for backward compat when method has rates. */
    chargeFees?: boolean;
  }
): StripeFeeBreakdown {
  const method = options?.method || 'stripe';
  const rates = feeRatesForMethod(method);
  const base = roundMoney(baseAmount);

  // Company opted out, or method is free (Zelle / mail check)
  if (options?.chargeFees === false || !methodHasProcessingFee(method)) {
    return {
      baseAmount: base,
      percentRate: 0,
      fixedFee: 0,
      feeAmount: 0,
      totalAmount: base,
      feeLabel: 'No processing fee',
      feeDescription: 'No processing fee for this payment method',
      method,
    };
  }

  const percentRate =
    options?.percentRate != null && Number.isFinite(options.percentRate)
      ? Math.max(0, Number(options.percentRate))
      : rates.percentRate;
  const fixedFee =
    options?.fixedFee != null && Number.isFinite(options.fixedFee)
      ? Math.max(0, Number(options.fixedFee))
      : rates.fixedFee;

  // Both zero → no fee line
  if (percentRate <= 0 && fixedFee <= 0) {
    return {
      baseAmount: base,
      percentRate: 0,
      fixedFee: 0,
      feeAmount: 0,
      totalAmount: base,
      feeLabel: 'No processing fee',
      feeDescription: 'No processing fee for this payment method',
      method,
    };
  }

  const feeAmount = roundMoney(base * (percentRate / 100) + fixedFee);
  const totalAmount = roundMoney(base + feeAmount);

  const feeDescription =
    percentRate > 0 && fixedFee > 0
      ? `${rates.feeLabel} (${percentRate}% + $${fixedFee.toFixed(2)}) so the contractor receives the job amount`
      : percentRate > 0
        ? `${rates.feeLabel} (${percentRate}%)`
        : `${rates.feeLabel} ($${fixedFee.toFixed(2)})`;

  return {
    baseAmount: base,
    percentRate,
    fixedFee,
    feeAmount,
    totalAmount,
    feeLabel: rates.feeLabel,
    feeDescription,
    method,
  };
}

/** @deprecated use computeProcessingFee — kept for existing imports */
export function computeStripeCardFee(
  baseAmount: number,
  options?: {
    percentRate?: number;
    fixedFee?: number;
    chargeFees?: boolean;
    method?: string;
  }
): StripeFeeBreakdown {
  return computeProcessingFee(baseAmount, {
    method: options?.method || 'stripe',
    percentRate: options?.percentRate,
    fixedFee: options?.fixedFee,
    chargeFees: options?.chargeFees,
  });
}

/** Whether env allows passing fees to the customer (default true). Company setting still required. */
export function shouldPassProcessingFeeToPayee(): boolean {
  const v = String(process.env.STRIPE_PASS_FEES_TO_CUSTOMER || 'true').toLowerCase();
  return v !== 'false' && v !== '0' && v !== 'no';
}

/** Stripe's minimum card charge. Anything below this cannot be collected online. */
export const MIN_ONLINE_PAYMENT_USD = 0.5;

/**
 * Amount the client should pay on this document:
 * - estimate → deposit (if enabled) MINUS any deposit already paid
 * - invoice → full balance (grandTotal − amountPaid)
 *
 * Estimates: a deposit already recorded (amountPaid) is never asked for again. If the
 * contractor raises prices after the deposit, only the difference between the new deposit
 * and what was paid is due. If prices drop (or the deposit is fully paid), nothing more is
 * due on the estimate (never negative). A remaining amount under $0.50 cannot be charged
 * online and counts as covered (depositCovered).
 */
export function resolveAmountDue(input: {
  documentType: string;
  grandTotal: number;
  amountPaid?: number;
  depositPercent?: number;
  showDepositOnApproval?: boolean;
  /** If > 0, only ask for a deposit when grandTotal is at least this amount. */
  depositMinimumAmount?: number;
}): {
  documentType: 'estimate' | 'invoice';
  grandTotal: number;
  amountPaid: number;
  depositPercent: number;
  depositDue: number;
  balanceDue: number;
  /** What the client is asked to pay now (before processing fee) */
  amountDueNow: number;
  payKind: 'deposit' | 'balance';
  payLabel: string;
  /**
   * Estimate with deposits on: deposit for the current total minus amountPaid (≥ 0).
   * 0 when deposits are off for this estimate or for invoices.
   */
  depositRemaining: number;
  /** Estimate with deposits on, and some deposit already paid, and remaining < $0.50. */
  depositCovered: boolean;
  /** Estimate with deposits on, and some (but not all) of the deposit already paid. */
  depositPartlyPaid: boolean;
} {
  const documentType =
    String(input.documentType || '').toLowerCase() === 'invoice' ? 'invoice' : 'estimate';
  const grandTotal = roundMoney(Number(input.grandTotal) || 0);
  const amountPaid = roundMoney(Number(input.amountPaid) || 0);
  const depositPercent = Math.max(0, Number(input.depositPercent) || 0);
  const depositMinimum = Math.max(0, Number(input.depositMinimumAmount) || 0);
  const meetsDepositMinimum = depositMinimum <= 0 || grandTotal + 0.009 >= depositMinimum;
  const showDeposit =
    documentType === 'estimate' &&
    input.showDepositOnApproval !== false &&
    depositPercent > 0 &&
    meetsDepositMinimum;
  const depositDue = showDeposit
    ? roundMoney((grandTotal * depositPercent) / 100)
    : 0;
  // Final invoice = full job − deposits already paid
  const balanceDue = roundMoney(Math.max(0, grandTotal - amountPaid));

  if (documentType === 'estimate') {
    // Deposits on and (a deposit of at least $0.50, or a deposit already paid even if prices
    // dropped the deposit under $0.50): ask only for the deposit still owed.
    const depositConfigured =
      documentType === 'estimate' && input.showDepositOnApproval !== false && depositPercent > 0;
    const depositStage =
      showDeposit && depositDue >= MIN_ONLINE_PAYMENT_USD
      ? true
      : // A deposit was already paid, but the estimate no longer asks for one (prices fell under
        // the deposit minimum, or the deposit is under $0.50): nothing more is due now.
        depositConfigured && amountPaid > 0.009;
    const depositRemaining = depositStage
      ? roundMoney(Math.max(0, depositDue - amountPaid))
      : 0;
    const depositCovered =
      depositStage && amountPaid > 0.009 && depositRemaining < MIN_ONLINE_PAYMENT_USD;
    const depositPartlyPaid =
      depositStage && amountPaid > 0.009 && depositRemaining >= MIN_ONLINE_PAYMENT_USD;
    const amountDueNow = depositStage ? depositRemaining : balanceDue;
    const payLabel = depositCovered
      ? 'Deposit received'
      : depositPartlyPaid
        ? 'Remaining deposit'
        : depositStage
          ? 'Deposit due'
          : 'Amount due';
    return {
      documentType,
      grandTotal,
      amountPaid,
      depositPercent,
      depositDue,
      balanceDue,
      amountDueNow,
      payKind: depositStage ? 'deposit' : 'balance',
      payLabel,
      depositRemaining,
      depositCovered,
      depositPartlyPaid,
    };
  }

  return {
    documentType: 'invoice',
    grandTotal,
    amountPaid,
    depositPercent,
    depositDue: 0,
    balanceDue,
    amountDueNow: balanceDue,
    payKind: 'balance',
    payLabel: amountPaid > 0 ? 'Balance due (after deposit)' : 'Total due',
    depositRemaining: 0,
    depositCovered: false,
    depositPartlyPaid: false,
  };
}

/**
 * Deposits are an estimate-stage step: the client approve page and Send preview only ask for a
 * deposit while the document is still an estimate (resolveAmountDue above). Once it becomes an
 * invoice the full remaining balance is due. This helper tells the editor when an estimate still
 * has an uncollected deposit so it can steer the owner to the deposit screen instead of silently
 * skipping it (e.g. on Mark Approved or Convert to Invoice).
 */
export function estimateDepositPending(input: {
  grandTotal: number;
  amountPaid?: number;
  depositPercent?: number;
  showDepositOnApproval?: boolean;
  depositMinimumAmount?: number;
}): { pending: boolean; depositDue: number; depositPercent: number } {
  const due = resolveAmountDue({
    documentType: 'estimate',
    grandTotal: input.grandTotal,
    amountPaid: input.amountPaid,
    depositPercent: input.depositPercent,
    showDepositOnApproval: input.showDepositOnApproval,
    depositMinimumAmount: input.depositMinimumAmount,
  });
  const pending = due.payKind === 'deposit' && due.amountPaid < 0.01;
  return { pending, depositDue: due.depositDue, depositPercent: due.depositPercent };
}
