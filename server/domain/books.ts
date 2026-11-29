import { ACCOUNTS } from '../../shared/accounts.ts';
import { all, get } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { accountNet, trialBalance } from './journal.ts';
import {
  creditBalance,
  feePositions,
  slotPositions,
  totalsOf,
  type ContractRow,
} from './contracts.ts';

export interface BooksReport {
  ok: boolean;
  problems: string[];
  checks: number;
}

/**
 * Re-checks every invariant from the stored rows, independently of the code that wrote them: the journal balances;
 * each contract's receivable (or defaulted) balance equals what the contract still owes; held credit equals the
 * overpayments account; allocations never exceed payments; late fees are within the flat amount, the monthly cap
 * and the total cap; deposit plus payments equal the total to pay and the total is the price plus the charge;
 * receipt and transfer-note numbers have no gaps; a test payment has no allocation or journal entry; no bike is
 * on two live contracts.
 */
export function verifyBooks(db: Db): BooksReport {
  const problems: string[] = [];
  let checks = 0;
  const check = (ok: boolean, message: string) => {
    checks += 1;
    if (!ok) problems.push(message);
  };

  const tb = trialBalance(db);
  check(
    tb.reduce((s, r) => s + r.debit, 0) === tb.reduce((s, r) => s + r.credit, 0),
    'The journal does not balance.',
  );

  const contracts = all<ContractRow>(db, 'SELECT * FROM contracts ORDER BY id');
  let creditTotal = 0;
  for (const c of contracts) {
    const slots = slotPositions(db, c);
    const fees = feePositions(db, c.id);
    const credit = creditBalance(db, c.id);
    creditTotal += credit;
    const t = totalsOf(c, slots, fees, credit);
    const original = slots.filter((s) => s.closedKes === 0 || s.paidKes > 0);
    check(
      // Slots a reschedule closed hold only what was paid on them; what they owed moved to new slots.
      slots.reduce((s, x) => s + x.amountKes - x.closedKes, 0) === c.total_to_pay_kes &&
        original.length > 0,
      `${c.code}: the payments do not add up to the total to pay.`,
    );
    check(
      c.total_to_pay_kes === c.cash_price_kes + c.finance_charge_kes,
      `${c.code}: total to pay is not cash price plus finance charge.`,
    );
    const receivable = accountNet(db, ACCOUNTS.receivable, c.id);
    const defaulted = accountNet(db, ACCOUNTS.defaulted, c.id);
    const expectReceivable = c.status === 'defaulted' ? 0 : t.outstandingKes;
    const expectDefaulted = c.status === 'defaulted' ? t.outstandingKes : 0;
    check(
      c.status === 'cancelled'
        ? receivable === 0 && defaulted === 0
        : receivable === expectReceivable && defaulted === expectDefaulted,
      `${c.code}: the journal says ${receivable + defaulted} is owed, the contract says ${t.outstandingKes}.`,
    );
    const feeTotal = fees.reduce((s, f) => s + f.amountKes, 0);
    check(feeTotal <= c.late_fee_cap_total_kes, `${c.code}: late fees exceed the total cap.`);
    const byMonth = new Map<string, number>();
    for (const f of fees)
      byMonth.set(
        f.assessedOn.slice(0, 7),
        (byMonth.get(f.assessedOn.slice(0, 7)) ?? 0) + f.amountKes,
      );
    check(
      [...byMonth.values()].every((n) => n <= c.late_fee_cap_month_kes),
      `${c.code}: late fees exceed the monthly cap.`,
    );
    check(
      fees.every((f) => f.amountKes <= c.late_fee_flat_kes),
      `${c.code}: a late fee exceeds the flat amount.`,
    );
    check(
      slots.every((s) => s.paidKes + s.closedKes <= s.amountKes) &&
        fees.every((f) => f.paidKes + f.waivedKes <= f.amountKes),
      `${c.code}: something is allocated beyond what it owes.`,
    );
    check(credit >= 0, `${c.code}: credit went negative.`);
  }
  check(
    -accountNet(db, ACCOUNTS.overpaid) === creditTotal,
    `The overpayments account (${-accountNet(db, ACCOUNTS.overpaid)}) differs from credit held on contracts (${creditTotal}).`,
  );

  const over = get<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM payments p
      WHERE (SELECT COALESCE(SUM(amount_kes),0) FROM allocations WHERE payment_id = p.id) > p.amount_kes`,
  ) as { n: number };
  check(over.n === 0, 'A payment is allocated for more than it was.');

  for (const series of ['R', 'T']) {
    const row = get<{ n: number; max: number | null }>(
      db,
      'SELECT COUNT(*) AS n, MAX(no) AS max FROM receipts WHERE series = ?',
      series,
    ) as { n: number; max: number | null };
    check(row.n === (row.max ?? 0), `Receipt series ${series} has a gap.`);
  }
  const tn = get<{ n: number; max: number | null }>(
    db,
    'SELECT COUNT(*) AS n, MAX(no) AS max FROM transfer_notes',
  ) as { n: number; max: number | null };
  check(tn.n === (tn.max ?? 0), 'Transfer note numbers have a gap.');
  const testTouch = get<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM payments p WHERE p.is_test = 1 AND
       (EXISTS (SELECT 1 FROM allocations a WHERE a.payment_id = p.id)
        OR EXISTS (SELECT 1 FROM journal_entries j WHERE j.ref_type = 'payment' AND j.ref_id = p.id))`,
  ) as { n: number };
  check(testTouch.n === 0, 'A sandbox test payment touched a balance.');

  const doubled = get<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM (
       SELECT cb.bike_id FROM contract_bikes cb JOIN contracts c ON c.id = cb.contract_id
        WHERE c.status IN ('active','defaulted')
          AND cb.id = (SELECT MAX(id) FROM contract_bikes WHERE contract_id = c.id)
        GROUP BY cb.bike_id HAVING COUNT(*) > 1)`,
  ) as { n: number };
  check(doubled.n === 0, 'A bike is on two live contracts.');
  return { ok: problems.length === 0, problems, checks };
}
