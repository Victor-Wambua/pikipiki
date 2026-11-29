/**
 * Late fee rule, pure. A fee is a flat amount charged once per missed payment after its grace days, capped per
 * calendar month and in total. A fee is not a payment slot, so a late fee can never be charged on a late fee.
 * Guardrails stop a financier from setting a rule that is out of proportion (docs/DECISIONS.md, ADR 6).
 */
import { MAX_KES } from './money.ts';
import { addDays } from './time.ts';

export interface LateFeeRule {
  /** Flat fee for one missed payment. 0 means no late fee. */
  flatKes: number;
  /** All late fees assessed in one calendar month together never exceed this. */
  capMonthKes: number;
  /** All late fees on a contract together never exceed this. */
  capTotalKes: number;
  /** Days after the due date during which paying is still on time. */
  graceDays: number;
}

export const MAX_GRACE_DAYS = 7;
/** The total of late fees on a contract may not exceed this share of the cash price. */
export const MAX_TOTAL_CAP_PERCENT = 5;
/** One late fee may not exceed this share of one payment. */
export const MAX_FLAT_PERCENT_OF_PAYMENT = 10;

export const NO_LATE_FEE: LateFeeRule = {
  flatKes: 0,
  capMonthKes: 0,
  capTotalKes: 0,
  graceDays: 0,
};

/** The last day on which paying a payment is still on time. */
export const lastOnTimeDay = (dueDate: string, graceDays: number): string =>
  addDays(dueDate, graceDays);

/** True when `today` (a Nairobi date) is after the last on-time day: 00:00 the next day is the cut-off. */
export const isMissed = (dueDate: string, graceDays: number, today: string): boolean =>
  today > lastOnTimeDay(dueDate, graceDays);

/** The date a fee for a missed payment is assessed: the first day after the last on-time day. */
export const assessmentDate = (dueDate: string, graceDays: number): string =>
  addDays(lastOnTimeDay(dueDate, graceDays), 1);

/** The fee for one newly missed payment, given the fees already charged this month and in total. */
export function feeFor(rule: LateFeeRule, feesThisMonthKes: number, feesTotalKes: number): number {
  const room = Math.min(rule.capMonthKes - feesThisMonthKes, rule.capTotalKes - feesTotalKes);
  return Math.max(0, Math.min(rule.flatKes, room));
}

export const maxTotalCap = (cashPriceKes: number): number =>
  Math.floor((cashPriceKes * MAX_TOTAL_CAP_PERCENT) / 100);
export const maxFlat = (paymentKes: number): number =>
  Math.floor((paymentKes * MAX_FLAT_PERCENT_OF_PAYMENT) / 100);

/** The rule that applies to a contract: the template's, limited by the guardrails. */
export function effectiveRule(
  rule: LateFeeRule,
  cashPriceKes: number,
  paymentKes: number,
): LateFeeRule {
  const capTotalKes = Math.min(rule.capTotalKes, maxTotalCap(cashPriceKes));
  return {
    graceDays: rule.graceDays,
    flatKes: Math.min(rule.flatKes, maxFlat(paymentKes)),
    capMonthKes: Math.min(rule.capMonthKes, capTotalKes),
    capTotalKes,
  };
}

export function validateRule(rule: LateFeeRule): string | null {
  const whole = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= MAX_KES;
  if (![rule.flatKes, rule.capMonthKes, rule.capTotalKes].every(whole))
    return 'Late fee amounts must be whole shillings, zero or more.';
  if (!Number.isInteger(rule.graceDays) || rule.graceDays < 0 || rule.graceDays > MAX_GRACE_DAYS)
    return `Grace days must be from 0 to ${MAX_GRACE_DAYS}.`;
  if (rule.flatKes > 0 && rule.capMonthKes < rule.flatKes)
    return 'Set a monthly cap of at least one late fee.';
  if (rule.flatKes > 0 && rule.capTotalKes < rule.capMonthKes)
    return 'The total cap cannot be smaller than the monthly cap.';
  return null;
}
