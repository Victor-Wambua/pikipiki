/**
 * Reschedule, pure: what is still owed on the open payments of a contract is spread over a new number of payments.
 * The price part and the finance-charge part are each split with the integer quotient and the remainder goes to
 * the last payment, exactly as at the start, so what is owed in total never changes by a shilling.
 */
export interface OwedPart {
  principalKes: number;
  chargeKes: number;
}

export interface ReschedulePlan {
  movedPrincipalKes: number;
  movedChargeKes: number;
  lines: { principalKes: number; chargeKes: number; amountKes: number }[];
}

/** An extension can at most double the number of payments that are left. */
export const MAX_EXTENSION_FACTOR = 2;

export function planReschedule(
  open: OwedPart[],
  newPayments: number,
  maxPayments: number,
): ReschedulePlan | string {
  if (open.length === 0) return 'Nothing is owed on the payments, so there is nothing to spread.';
  if (!Number.isInteger(newPayments) || newPayments < 1)
    return 'Choose how many payments to spread the balance over.';
  if (newPayments < open.length)
    return `Choose at least ${open.length} payments. To finish sooner, pay ahead.`;
  if (newPayments > open.length * MAX_EXTENSION_FACTOR || newPayments > maxPayments)
    return `Choose at most ${Math.min(open.length * MAX_EXTENSION_FACTOR, maxPayments)} payments.`;
  const p = open.reduce((s, x) => s + x.principalKes, 0);
  const c = open.reduce((s, x) => s + x.chargeKes, 0);
  const pEach = Math.floor(p / newPayments);
  const cEach = Math.floor(c / newPayments);
  const lines: ReschedulePlan['lines'] = [];
  for (let k = 1; k <= newPayments; k += 1) {
    const last = k === newPayments;
    const principalKes = last ? p - pEach * (newPayments - 1) : pEach;
    const chargeKes = last ? c - cEach * (newPayments - 1) : cEach;
    if (principalKes + chargeKes <= 0)
      return 'That is too many payments for what is left. Choose fewer.';
    lines.push({ principalKes, chargeKes, amountKes: principalKes + chargeKes });
  }
  return { movedPrincipalKes: p, movedChargeKes: c, lines };
}
