/**
 * The contract in plain words, built from the same numbers the schedule uses so the text can never disagree with
 * the money. The screen shows these lines before anything is agreed; the text is stored with its hash.
 */
import { formatKes } from './money.ts';
import type { LateFeeRule } from './lateFee.ts';
import type { ContractTerms, ScheduleLine } from './schedule.ts';
import { depositFor, totalToPayKes } from './schedule.ts';
import { formatDateLong } from './time.ts';

export const WEEKDAY_NAME = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

export interface AgreementInput {
  financier: string;
  riderName: string;
  riderPhoneMasked: string;
  bikeModel: string;
  terms: ContractTerms;
  schedule: ScheduleLine[];
  rule: LateFeeRule;
  offDaysPerMonth: number;
  /** The date of the last payment if no off-day is ever used. */
  finalDate: string;
}

export interface Agreement {
  /** One sentence per line, each a plain statement of one term. */
  lines: string[];
  /** The same lines joined, which is what is hashed and stored. */
  text: string;
}

export function buildAgreement(a: AgreementInput): Agreement {
  const t = a.terms;
  const deposit = depositFor(t.cashPriceKes, t.depositPercent);
  const regular = a.schedule.find((l) => l.kind === 'instalment');
  const last = a.schedule[a.schedule.length - 1];
  const unit = t.cadence === 'daily' ? 'paying day' : 'week';
  const each = regular ? formatKes(regular.amountKes) : formatKes(0);
  const lastLine =
    regular && last && last.amountKes !== regular.amountKes
      ? ` The last payment is ${formatKes(last.amountKes)} because it takes up the rounding.`
      : '';
  const lines: string[] = [
    `${a.financier} and ${a.riderName} (phone ${a.riderPhoneMasked}) agree that the rider buys the ${a.bikeModel} over time.`,
    `Cash price of the bike: ${formatKes(t.cashPriceKes)}.`,
    `Deposit: ${formatKes(deposit)} (${t.depositPercent} percent), due on ${formatDateLong(t.agreementDate)}.`,
    `Finance charge: ${formatKes(t.financeChargeKes)}. It is one flat amount, fixed today, and it never grows. There is no interest on it.`,
    `Total to pay: ${formatKes(totalToPayKes(t))}, which is the cash price plus the finance charge.`,
    `After the deposit: ${t.payments} payments of ${each}, one for each ${unit}.${lastLine}`,
  ];
  if (t.cadence === 'daily')
    lines.push(
      t.restWeekday === null
        ? 'There is no rest day: a payment falls on every day.'
        : `${WEEKDAY_NAME[t.restWeekday]} is a rest day. Nothing is due on it.`,
    );
  lines.push(
    `Expected final date: ${formatDateLong(a.finalDate)}, if no off-day is used. Each approved off-day moves it by one ${unit}.`,
    a.offDaysPerMonth > 0
      ? `Off-days: up to ${a.offDaysPerMonth} in a month, for example a bike in the garage or an illness, approved by an agent. An approved off-day creates no arrears and no late fee. More than ${a.offDaysPerMonth} in a month needs a manager and a reason.`
      : 'Off-days: none are allowed in this contract.',
    a.rule.flatKes > 0
      ? `Grace: pay within ${a.rule.graceDays} ${a.rule.graceDays === 1 ? 'day' : 'days'} after a due date and there is no late fee. After that, a late fee of ${formatKes(a.rule.flatKes)} is added once for each missed payment, never more than ${formatKes(a.rule.capMonthKes)} in a month or ${formatKes(a.rule.capTotalKes)} in all. A late fee never earns another late fee.`
      : 'There is no late fee in this contract.',
    'Every payment is applied in this order: late fees first, then the oldest day owed, then days ahead in date order. Each receipt shows how much went to the bike, to the finance charge and to late fees.',
    'The financier does not track the bike, lock it or take it because a payment is late. A default needs written steps and the approval of two different managers.',
    'This text is exactly what the rider saw on the screen. It is not legal advice for either side.',
  );
  return { lines, text: lines.join('\n') };
}

export interface TransferFacts {
  noteNo: string;
  financier: string;
  riderName: string;
  bikeModel: string;
  plate: string | null;
  contractCode: string;
  paidKes: number;
  agreedOn: string;
  completedOn: string;
}

/** The ownership-transfer note. It records what the financier's books show; the logbook transfer is a separate step. */
export function transferNote(f: TransferFacts): string[] {
  return [
    `Ownership-transfer note ${f.noteNo}`,
    `${f.financier} confirms that contract ${f.contractCode} for the ${f.bikeModel}${f.plate ? `, plate ${f.plate}` : ''}, agreed on ${formatDateLong(f.agreedOn)}, was paid in full on ${formatDateLong(f.completedOn)}.`,
    `Total paid under the contract: ${formatKes(f.paidKes)}. Nothing further is owed on it.`,
    `${f.riderName} is recorded as the owner of this bike in the financier's books from ${formatDateLong(f.completedOn)}.`,
    'This note records the financier’s books. Moving the logbook into the owner’s name at the registry is a separate step that the financier and the owner complete together. This note is not legal advice.',
  ];
}
