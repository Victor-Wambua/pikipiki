/**
 * Schedule generation: pure functions of the agreed terms. Nothing here reads a clock or a database.
 *
 * The rules, each stated once (docs/DECISIONS.md, ADR 3 to 5):
 * - Deposit = cash price x percent / 100, rounded half up. It is due on the agreement date.
 * - The balance (cash price - deposit) and the flat finance charge are each split over `payments` with the
 *   integer quotient; **the remainder goes to the final payment**. Nothing else rounds.
 * - Total to pay = cash price + flat finance charge, exactly, in whole shillings. There is no interest.
 * - Payment k (k = 1 to n) sits at position k in a sequence of candidate dates. Daily: every day after the
 *   agreement date except the contract's rest weekday. Weekly: every seventh day. An approved off-day removes
 *   its date from the sequence, so every later payment moves to the next candidate and the end date moves by
 *   exactly the number of off-days that were candidates. Positions never move; dates are derived.
 */
import { MAX_KES, isPositiveKes, roundDiv } from './money.ts';
import { addDays, daysBetween, isDate, weekdayIndex } from './time.ts';

export const CADENCES = ['daily', 'weekly'] as const;
export type Cadence = (typeof CADENCES)[number];

export const MIN_PAYMENTS = 4;
export const MAX_PAYMENTS = 730;

export interface ContractTerms {
  cashPriceKes: number;
  /** Whole percent of the cash price paid on the agreement date. */
  depositPercent: number;
  /** One flat extra cost of paying over time, in whole shillings. Never compounds. */
  financeChargeKes: number;
  /** How many payments follow the deposit. */
  payments: number;
  cadence: Cadence;
  /** 0 Monday to 6 Sunday, or null for no rest day. Used by daily contracts only. */
  restWeekday: number | null;
  /** Nairobi calendar date of the agreement. */
  agreementDate: string;
}

export interface ScheduleLine {
  /** 0 is the deposit; 1 to n are the payments. */
  seq: number;
  kind: 'deposit' | 'instalment';
  /** The part of this line that is the price of the bike. */
  principalKes: number;
  /** The part of this line that is the flat finance charge (always 0 for the deposit). */
  chargeKes: number;
  amountKes: number;
}

export const depositFor = (cashPriceKes: number, depositPercent: number): number =>
  roundDiv(cashPriceKes * depositPercent, 100);

/** Everything the rider pays if they never pay late: cash price plus the flat finance charge. */
export const totalToPayKes = (
  t: Pick<ContractTerms, 'cashPriceKes' | 'financeChargeKes'>,
): number => t.cashPriceKes + t.financeChargeKes;

/** A message a person can act on, or null when the terms can be turned into a schedule. */
export function validateTerms(t: ContractTerms): string | null {
  if (!isPositiveKes(t.cashPriceKes))
    return 'The cash price must be a whole number of shillings above zero.';
  if (!Number.isInteger(t.depositPercent) || t.depositPercent < 5 || t.depositPercent > 60)
    return 'The deposit must be a whole percent from 5 to 60.';
  if (
    !Number.isSafeInteger(t.financeChargeKes) ||
    t.financeChargeKes < 0 ||
    t.financeChargeKes > MAX_KES
  )
    return 'The finance charge must be whole shillings, zero or more.';
  if (!Number.isInteger(t.payments) || t.payments < MIN_PAYMENTS || t.payments > MAX_PAYMENTS)
    return `The number of payments must be from ${MIN_PAYMENTS} to ${MAX_PAYMENTS}.`;
  if (!CADENCES.includes(t.cadence)) return 'Choose daily or weekly.';
  if (t.restWeekday !== null) {
    if (t.cadence !== 'daily') return 'A rest day belongs to a daily contract only.';
    if (!Number.isInteger(t.restWeekday) || t.restWeekday < 0 || t.restWeekday > 6)
      return 'The rest day must be a weekday.';
  }
  if (!isDate(t.agreementDate)) return 'The agreement date is not a valid date.';
  if (totalToPayKes(t) > MAX_KES) return 'The total is above the largest amount allowed.';
  const balance = t.cashPriceKes - depositFor(t.cashPriceKes, t.depositPercent);
  if (balance < t.payments)
    return 'The balance after the deposit is too small to split into that many payments.';
  return null;
}

export function buildSchedule(t: ContractTerms): ScheduleLine[] {
  const problem = validateTerms(t);
  if (problem) throw new RangeError(problem);
  const deposit = depositFor(t.cashPriceKes, t.depositPercent);
  const balance = t.cashPriceKes - deposit;
  const n = t.payments;
  const principalEach = Math.floor(balance / n);
  const chargeEach = Math.floor(t.financeChargeKes / n);
  const lines: ScheduleLine[] = [
    { seq: 0, kind: 'deposit', principalKes: deposit, chargeKes: 0, amountKes: deposit },
  ];
  for (let k = 1; k <= n; k += 1) {
    const last = k === n;
    const principalKes = last ? balance - principalEach * (n - 1) : principalEach;
    const chargeKes = last ? t.financeChargeKes - chargeEach * (n - 1) : chargeEach;
    lines.push({
      seq: k,
      kind: 'instalment',
      principalKes,
      chargeKes,
      amountKes: principalKes + chargeKes,
    });
  }
  return lines;
}

// ---- dates ------------------------------------------------------------------------------------

export interface DateRule {
  cadence: Cadence;
  restWeekday: number | null;
  /** The agreement date. Position 0 (the deposit) is due on it. */
  startDate: string;
}

/** Is this calendar date one on which a payment can fall, ignoring off-days? */
export function isCandidate(rule: DateRule, date: string): boolean {
  if (date <= rule.startDate) return false;
  if (rule.cadence === 'weekly') return daysBetween(rule.startDate, date) % 7 === 0;
  return rule.restWeekday === null || weekdayIndex(date) !== rule.restWeekday;
}

/**
 * The due date of every position 1 to `count`: the first `count` candidate dates that are not off-days.
 * Index 0 of the result is position 1. The deposit (position 0) is due on `rule.startDate`.
 */
export function dueDates(rule: DateRule, offDays: ReadonlySet<string>, count: number): string[] {
  const out: string[] = [];
  const step = rule.cadence === 'weekly' ? 7 : 1;
  let d = addDays(rule.startDate, step);
  while (out.length < count) {
    if (isCandidate(rule, d) && !offDays.has(d)) out.push(d);
    d = addDays(d, step);
  }
  return out;
}

/** How many candidate dates that are not off-days fall on or before `date`. The next new position is this plus one. */
export function positionsThrough(
  rule: DateRule,
  offDays: ReadonlySet<string>,
  date: string,
): number {
  let n = 0;
  const step = rule.cadence === 'weekly' ? 7 : 1;
  for (let d = addDays(rule.startDate, step); d <= date; d = addDays(d, step))
    if (isCandidate(rule, d) && !offDays.has(d)) n += 1;
  return n;
}

/** The off-days that matter: those that are candidate dates. Others change nothing. */
export const effectiveOffDays = (rule: DateRule, offDays: Iterable<string>): string[] =>
  [...new Set(offDays)].filter((d) => isCandidate(rule, d)).sort();

/**
 * When the rider owns the bike if they pay one payment on each paying day from now, which is what "days to
 * own" means. `unpaid` counts the payments with anything still owed. If something is due today or earlier the
 * first of them is paid today; otherwise they start with the next paying day. Derived, never typed.
 */
export function expectedFinish(
  unpaid: number,
  today: string,
  somethingDueByToday: boolean,
  rule: DateRule,
  offDays: ReadonlySet<string>,
): string | null {
  if (unpaid <= 0) return null;
  let left = somethingDueByToday ? unpaid - 1 : unpaid;
  if (left <= 0) return today;
  let d = today;
  while (left > 0) {
    d = addDays(d, 1);
    if (isCandidate(rule, d) && !offDays.has(d)) left -= 1;
  }
  return d;
}

export const daysToOwn = (finish: string | null, today: string): number =>
  finish === null ? 0 : Math.max(0, daysBetween(today, finish));
