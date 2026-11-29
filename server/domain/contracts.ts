import {
  allocate,
  type OpenFee,
  type OpenSlot,
  type AllocationResult,
} from '../../shared/allocation.ts';
import { ACCOUNTS, type AccountId } from '../../shared/accounts.ts';
import { buildAgreement, transferNote, type Agreement } from '../../shared/agreement.ts';
import { effectiveRule, validateRule, type LateFeeRule } from '../../shared/lateFee.ts';
import { roundDiv } from '../../shared/money.ts';
import { maskPhone, normalisePhone } from '../../shared/phone.ts';
import { daysLate } from '../../shared/risk.ts';
import {
  buildSchedule,
  daysToOwn,
  depositFor,
  dueDates,
  expectedFinish,
  totalToPayKes,
  validateTerms,
  type Cadence,
  type ContractTerms,
  type DateRule,
  type ScheduleLine,
} from '../../shared/schedule.ts';
import { nairobiDate } from '../../shared/time.ts';
import { all, get, insert, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { hmacHex, sha256Hex } from '../lib/crypto.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { post } from './journal.ts';

export type ContractStatus = 'active' | 'completed' | 'defaulted' | 'cancelled';

export interface ContractRow {
  id: number;
  code: string;
  rider_id: number;
  model_id: number;
  model_name: string;
  template_id: number;
  template_name: string;
  cash_price_kes: number;
  deposit_percent: number;
  deposit_kes: number;
  finance_charge_kes: number;
  payments: number;
  cadence: Cadence;
  rest_weekday: number | null;
  agreement_date: string;
  grace_days: number;
  late_fee_flat_kes: number;
  late_fee_cap_month_kes: number;
  late_fee_cap_total_kes: number;
  off_days_per_month: number;
  total_to_pay_kes: number;
  agreement_text: string;
  agreement_hash: string;
  confirmed_phone_masked: string;
  created_at: number;
  status: ContractStatus;
  status_reason: string;
  status_at: number | null;
}

export const loadContract = (db: Db, id: number): ContractRow => {
  const c = get<ContractRow>(db, 'SELECT * FROM contracts WHERE id = ?', id);
  if (!c) throw notFound('We could not find that contract.');
  return c;
};

export const ruleOf = (c: ContractRow): LateFeeRule => ({
  flatKes: c.late_fee_flat_kes,
  capMonthKes: c.late_fee_cap_month_kes,
  capTotalKes: c.late_fee_cap_total_kes,
  graceDays: c.grace_days,
});

export const dateRuleOf = (c: ContractRow): DateRule => ({
  cadence: c.cadence,
  restWeekday: c.rest_weekday,
  startDate: c.agreement_date,
});

/** Approved off-days of a contract, as a set of dates. */
export const offDaySet = (db: Db, contractId: number): Set<string> =>
  new Set(
    all<{ date: string }>(db, 'SELECT date FROM off_days WHERE contract_id = ?', contractId).map(
      (r) => r.date,
    ),
  );

/** The account that holds this contract's unpaid balance: a defaulted contract's balance is kept apart. */
export const receivableAccount = (c: Pick<ContractRow, 'status'>): AccountId =>
  c.status === 'defaulted' ? ACCOUNTS.defaulted : ACCOUNTS.receivable;

export interface SlotPos {
  id: number;
  seq: number;
  pos: number;
  kind: 'deposit' | 'instalment';
  principalKes: number;
  chargeKes: number;
  amountKes: number;
  dueDate: string;
  paidKes: number;
  paidPrincipalKes: number;
  paidChargeKes: number;
  /** What a reschedule moved to later slots. A closed slot owes nothing any more. */
  closedKes: number;
  outstandingKes: number;
}

export interface FeePos {
  id: number;
  slotId: number;
  slotSeq: number;
  amountKes: number;
  assessedOn: string;
  paidKes: number;
  waivedKes: number;
  outstandingKes: number;
}

interface SlotRow {
  id: number;
  seq: number;
  pos: number;
  kind: 'deposit' | 'instalment';
  principal_kes: number;
  charge_kes: number;
  amount_kes: number;
  paid: number;
  pp: number;
  pc: number;
  closed: number;
}

/**
 * Every payment slot of a contract with its due date (derived from its position and the approved off-days), what
 * has been paid and what is left. One query, then pure date arithmetic.
 */
export function slotPositions(db: Db, c: ContractRow): SlotPos[] {
  const rows = all<SlotRow>(
    db,
    `SELECT s.id, s.seq, s.pos, s.kind, s.principal_kes, s.charge_kes, s.amount_kes,
            COALESCE(a.paid, 0) AS paid, COALESCE(a.pp, 0) AS pp, COALESCE(a.pc, 0) AS pc,
            COALESCE(cl.moved, 0) AS closed
       FROM schedule_days s
       LEFT JOIN (SELECT slot_id, SUM(amount_kes) AS paid, SUM(principal_kes) AS pp, SUM(charge_kes) AS pc
                    FROM allocations
                   WHERE slot_id IN (SELECT id FROM schedule_days WHERE contract_id = ?)
                   GROUP BY slot_id) a ON a.slot_id = s.id
       LEFT JOIN (SELECT slot_id, SUM(principal_kes + charge_kes) AS moved FROM slot_closures GROUP BY slot_id) cl
              ON cl.slot_id = s.id
      WHERE s.contract_id = ? ORDER BY s.seq`,
    c.id,
    c.id,
  );
  const maxPos = rows.reduce((m, r) => Math.max(m, r.pos), 0);
  const dates = dueDates(dateRuleOf(c), offDaySet(db, c.id), maxPos);
  return rows.map((r) => ({
    id: r.id,
    seq: r.seq,
    pos: r.pos,
    kind: r.kind,
    principalKes: r.principal_kes,
    chargeKes: r.charge_kes,
    amountKes: r.amount_kes,
    dueDate: r.pos === 0 ? c.agreement_date : (dates[r.pos - 1] as string),
    paidKes: r.paid,
    paidPrincipalKes: r.pp,
    paidChargeKes: r.pc,
    closedKes: r.closed,
    outstandingKes: r.amount_kes - r.paid - r.closed,
  }));
}

export function feePositions(db: Db, contractId: number): FeePos[] {
  return all<{
    id: number;
    slot_id: number;
    seq: number;
    amount_kes: number;
    assessed_on: string;
    paid: number;
    waived: number;
  }>(
    db,
    `SELECT f.id, f.slot_id, s.seq, f.amount_kes, f.assessed_on,
            COALESCE((SELECT SUM(amount_kes) FROM allocations WHERE fee_id = f.id), 0) AS paid,
            COALESCE((SELECT SUM(amount_kes) FROM waivers WHERE fee_id = f.id), 0) AS waived
       FROM fees f JOIN schedule_days s ON s.id = f.slot_id WHERE f.contract_id = ? ORDER BY f.assessed_on, f.id`,
    contractId,
  ).map((r) => ({
    id: r.id,
    slotId: r.slot_id,
    slotSeq: r.seq,
    amountKes: r.amount_kes,
    assessedOn: r.assessed_on,
    paidKes: r.paid,
    waivedKes: r.waived,
    outstandingKes: r.amount_kes - r.paid - r.waived,
  }));
}

/** Money received on the contract and not applied to anything (excludes sandbox test payments). */
export const creditBalance = (db: Db, contractId: number): number =>
  (
    get<{ c: number }>(
      db,
      `SELECT COALESCE(SUM(p.amount_kes
                - COALESCE((SELECT SUM(amount_kes) FROM allocations WHERE payment_id = p.id), 0)
                - COALESCE((SELECT SUM(amount_kes) FROM credits WHERE payment_id = p.id AND kind = 'refunded'), 0)), 0) AS c
         FROM payments p WHERE p.contract_id = ? AND p.is_test = 0`,
      contractId,
    ) as { c: number }
  ).c;

export interface Totals {
  totalToPayKes: number;
  paidKes: number;
  paidToBikeKes: number;
  paidChargeKes: number;
  paidLateFeesKes: number;
  waivedKes: number;
  lateFeesKes: number;
  outstandingKes: number;
  creditKes: number;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export function totalsOf(
  c: ContractRow,
  slots: SlotPos[],
  fees: FeePos[],
  creditKes: number,
): Totals {
  const paidToBike = sum(slots.map((s) => s.paidPrincipalKes));
  const paidCharge = sum(slots.map((s) => s.paidChargeKes));
  const paidFees = sum(fees.map((f) => f.paidKes));
  return {
    totalToPayKes: c.total_to_pay_kes,
    paidKes: paidToBike + paidCharge + paidFees,
    paidToBikeKes: paidToBike,
    paidChargeKes: paidCharge,
    paidLateFeesKes: paidFees,
    waivedKes: sum(fees.map((f) => f.waivedKes)),
    lateFeesKes: sum(fees.map((f) => f.amountKes)),
    outstandingKes:
      c.status === 'cancelled'
        ? 0
        : sum(slots.map((s) => s.outstandingKes)) + sum(fees.map((f) => f.outstandingKes)),
    creditKes,
  };
}

export const toOpenSlots = (slots: SlotPos[]): OpenSlot[] =>
  slots.map((s) => ({
    id: s.id,
    seq: s.seq,
    dueDate: s.dueDate,
    outstandingKes: s.outstandingKes,
    principalKes: s.principalKes,
    chargeKes: s.chargeKes,
    paidKes: s.paidKes,
  }));
export const toOpenFees = (fees: FeePos[]): OpenFee[] =>
  fees.map((f) => ({ id: f.id, outstandingKes: f.outstandingKes, assessedOn: f.assessedOn }));

/** Days late of the oldest overdue payment, counted from its due date. 0 when none is overdue. */
export function oldestDaysLate(slots: SlotPos[], today: string): number {
  let worst = 0;
  for (const s of slots)
    if (s.outstandingKes > 0) worst = Math.max(worst, daysLate(s.dueDate, today));
  return worst;
}

export interface Progress {
  /** Payments with anything still owed. */
  unpaidPayments: number;
  /** The due date of the last payment on the schedule as it stands, off-days included. */
  scheduledEnd: string;
  /** When the rider owns the bike if they pay one payment on each paying day from now. Null when nothing is owed. */
  expectedFinish: string | null;
  /** Calendar days from today to `expectedFinish`. Derived from the schedule, never typed. */
  daysToOwn: number;
}

export function progressOf(db: Db, c: ContractRow, slots: SlotPos[], today: string): Progress {
  const open = slots.filter((s) => s.outstandingKes > 0);
  const live = slots.filter((s) => s.closedKes === 0);
  const finish = expectedFinish(
    open.length,
    today,
    open.some((s) => s.dueDate <= today),
    dateRuleOf(c),
    offDaySet(db, c.id),
  );
  return {
    unpaidPayments: open.length,
    scheduledEnd: live.reduce((m, s) => (s.dueDate > m ? s.dueDate : m), c.agreement_date),
    expectedFinish: finish,
    daysToOwn: daysToOwn(finish, today),
  };
}

/** What one payment would do right now. Writes nothing. */
export function previewPayment(
  db: Db,
  c: ContractRow,
  amountKes: number,
  today: string,
): AllocationResult {
  const live = c.status === 'active' || c.status === 'defaulted';
  return allocate({
    paymentKes: amountKes,
    today,
    fees: live ? toOpenFees(feePositions(db, c.id)) : [],
    slots: live ? toOpenSlots(slotPositions(db, c)) : [],
  });
}

export interface BikeRef {
  bikeId: number;
  modelName: string;
  plate: string | null;
}

/** The bike a contract holds now: its newest row in `contract_bikes`. */
export function currentBike(db: Db, contractId: number): BikeRef {
  const b = get<{ bike_id: number; name: string; plate: string | null }>(
    db,
    `SELECT cb.bike_id, m.name, b.plate FROM contract_bikes cb
       JOIN bikes b ON b.id = cb.bike_id JOIN bike_models m ON m.id = b.model_id
      WHERE cb.contract_id = ? ORDER BY cb.id DESC LIMIT 1`,
    contractId,
  );
  if (!b) throw notFound('That contract has no bike recorded.');
  return { bikeId: b.bike_id, modelName: b.name, plate: b.plate };
}

/** The live contract (active or defaulted) that holds this bike now, if any. */
export const liveContractOfBike = (
  db: Db,
  bikeId: number,
  exceptContractId = 0,
): string | undefined =>
  get<{ code: string }>(
    db,
    `SELECT c.code FROM contract_bikes cb JOIN contracts c ON c.id = cb.contract_id
      WHERE cb.bike_id = ? AND c.id <> ? AND c.status IN ('active','defaulted')
        AND cb.id = (SELECT MAX(id) FROM contract_bikes WHERE contract_id = c.id)`,
    bikeId,
    exceptContractId,
  )?.code;

export const bikeLabel = (b: BikeRef): string =>
  b.plate ? `${b.modelName} (${b.plate})` : `${b.modelName} (plate not yet registered)`;

/** Mark the contract completed when nothing is owed, and issue its ownership-transfer note. True if it just completed. */
export function refreshStatus(ctx: Ctx, contractId: number): boolean {
  const c = loadContract(ctx.db, contractId);
  if (c.status !== 'active' && c.status !== 'defaulted') return false;
  const slots = slotPositions(ctx.db, c);
  const fees = feePositions(ctx.db, contractId);
  if (
    [...slots.map((s) => s.outstandingKes), ...fees.map((f) => f.outstandingKes)].some((n) => n > 0)
  )
    return false;
  ctx.db
    .prepare('UPDATE contracts SET status = ?, status_at = ?, status_reason = ? WHERE id = ?')
    .run('completed', ctx.now(), '', contractId);
  const totals = totalsOf({ ...c, status: 'completed' }, slots, fees, 0);
  const no =
    (get<{ n: number | null }>(ctx.db, 'SELECT MAX(no) AS n FROM transfer_notes')?.n ?? 0) + 1;
  const rider = get<{ name: string }>(ctx.db, 'SELECT name FROM riders WHERE id = ?', c.rider_id);
  const fin = get<{ name: string }>(ctx.db, 'SELECT name FROM financiers WHERE id = 1');
  const bike = currentBike(ctx.db, contractId);
  const lines = transferNote({
    noteNo: `TN-${String(no).padStart(4, '0')}`,
    financier: fin?.name ?? 'The financier',
    riderName: rider?.name ?? 'The rider',
    bikeModel: bike.modelName,
    plate: bike.plate,
    contractCode: c.code,
    paidKes: totals.paidKes,
    agreedOn: c.agreement_date,
    completedOn: nairobiDate(ctx.now()),
  });
  insert(
    ctx.db,
    'INSERT INTO transfer_notes (no, contract_id, issued_at, text) VALUES (?,?,?,?)',
    no,
    contractId,
    ctx.now(),
    lines.join('\n'),
  );
  audit(ctx, 'contract.completed', 'contract', contractId, { from: c.status, transferNote: no });
  return true;
}

// ---- quote and create -------------------------------------------------------------------------

export interface QuoteInput {
  riderId: number;
  bikeId: number;
  templateId: number;
}

export interface Quote {
  riderId: number;
  bikeId: number;
  templateId: number;
  riderName: string;
  modelName: string;
  templateName: string;
  terms: ContractTerms;
  schedule: ScheduleLine[];
  rule: LateFeeRule;
  offDaysPerMonth: number;
  agreement: Agreement;
  /** SHA-256 of the agreement text, which the caller must echo to create the contract. */
  summaryHash: string;
  depositKes: number;
  totalKes: number;
  /** The flat finance charge, as one number. */
  financeChargeKes: number;
  regularPaymentKes: number;
  firstDueDate: string;
  finalDate: string;
}

interface RiderRow {
  id: number;
  name: string;
  phone_masked: string;
  phone_hash: string;
}

/** Work out the terms from the financier's own records. Writes nothing. The client sends ids, never amounts. */
export async function quoteContract(ctx: Ctx, input: QuoteInput): Promise<Quote> {
  const rider = get<RiderRow>(
    ctx.db,
    'SELECT id, name, phone_masked, phone_hash FROM riders WHERE id = ?',
    input.riderId,
  );
  if (!rider) throw notFound('Choose a rider from the list.');
  const bike = get<{ id: number; model_id: number; name: string; price: number; active: number }>(
    ctx.db,
    `SELECT b.id, b.model_id, m.name, m.cash_price_kes AS price, m.active
       FROM bikes b JOIN bike_models m ON m.id = b.model_id WHERE b.id = ?`,
    input.bikeId,
  );
  if (!bike || bike.active !== 1) throw notFound('Choose a bike from the list.');
  const taken = liveContractOfBike(ctx.db, bike.id);
  if (taken)
    throw conflict(
      `That bike is already on contract ${taken}. One bike can be on one live contract only.`,
      'bike_taken',
    );
  const tpl = get<{
    id: number;
    name: string;
    deposit_percent: number;
    finance_charge_percent: number;
    payments: number;
    cadence: Cadence;
    rest_weekday: number | null;
    grace_days: number;
    late_fee_flat_kes: number;
    late_fee_cap_month_kes: number;
    late_fee_cap_total_kes: number;
    off_days_per_month: number;
    active: number;
  }>(ctx.db, 'SELECT * FROM contract_templates WHERE id = ?', input.templateId);
  if (!tpl || tpl.active !== 1) throw notFound('Choose a contract template from the list.');
  const fin = get<{ name: string }>(ctx.db, 'SELECT name FROM financiers WHERE id = 1');
  if (!fin) throw notFound('Set up the financier first.');

  const deposit = depositFor(bike.price, tpl.deposit_percent);
  const financeChargeKes = roundDiv((bike.price - deposit) * tpl.finance_charge_percent, 100);
  const terms: ContractTerms = {
    cashPriceKes: bike.price,
    depositPercent: tpl.deposit_percent,
    financeChargeKes,
    payments: tpl.payments,
    cadence: tpl.cadence,
    restWeekday: tpl.rest_weekday,
    agreementDate: nairobiDate(ctx.now()),
  };
  const problem = validateTerms(terms);
  if (problem)
    throw unprocessable(`This template does not fit this bike. ${problem}`, 'templateId');
  const schedule = buildSchedule(terms);
  const regular = schedule[1];
  const rule = effectiveRule(
    {
      flatKes: tpl.late_fee_flat_kes,
      capMonthKes: tpl.late_fee_cap_month_kes,
      capTotalKes: tpl.late_fee_cap_total_kes,
      graceDays: tpl.grace_days,
    },
    terms.cashPriceKes,
    regular?.amountKes ?? 0,
  );
  const ruleProblem = validateRule(rule);
  if (ruleProblem)
    throw unprocessable(`This template's late fee rule is not valid. ${ruleProblem}`);
  const dates = dueDates(
    { cadence: terms.cadence, restWeekday: terms.restWeekday, startDate: terms.agreementDate },
    new Set(),
    terms.payments,
  );
  const finalDate = dates[dates.length - 1] as string;
  const agreement = buildAgreement({
    financier: fin.name,
    riderName: rider.name,
    riderPhoneMasked: rider.phone_masked,
    bikeModel: bike.name,
    terms,
    schedule,
    rule,
    offDaysPerMonth: tpl.off_days_per_month,
    finalDate,
  });
  return {
    riderId: rider.id,
    bikeId: bike.id,
    templateId: tpl.id,
    riderName: rider.name,
    modelName: bike.name,
    templateName: tpl.name,
    terms,
    schedule,
    rule,
    offDaysPerMonth: tpl.off_days_per_month,
    agreement,
    summaryHash: await sha256Hex(agreement.text),
    depositKes: deposit,
    totalKes: totalToPayKes(terms),
    financeChargeKes,
    regularPaymentKes: regular?.amountKes ?? 0,
    firstDueDate: dates[0] as string,
    finalDate,
  };
}

export interface CreateInput extends QuoteInput {
  /** The hash the screen showed: must equal the hash of the agreement as it stands now. */
  summaryHash: string;
  /** The rider's phone number, typed by the rider to confirm. */
  confirmPhone: string;
}

const DUPLICATE_WINDOW_MS = 10 * 60_000;

export async function createContract(
  ctx: Ctx,
  phoneKey: string,
  input: CreateInput,
): Promise<{ contractId: number; code: string }> {
  const quote = await quoteContract(ctx, input);
  if (quote.summaryHash !== input.summaryHash)
    throw conflict(
      'The terms changed after you looked at them. Nothing was agreed. Review the new summary and confirm again.',
      'terms_changed',
    );
  const phone = normalisePhone(input.confirmPhone);
  if (!phone) throw unprocessable('Type the rider’s number like 0712 345 678.', 'confirmPhone');
  const rider = get<RiderRow>(
    ctx.db,
    'SELECT id, name, phone_masked, phone_hash FROM riders WHERE id = ?',
    input.riderId,
  ) as RiderRow;
  if ((await hmacHex(phoneKey, phone)) !== rider.phone_hash)
    throw unprocessable(
      'That number does not match the rider’s number on file. Ask the rider to type their own number.',
      'confirmPhone',
      'phone_mismatch',
    );

  return tx(ctx.db, () => {
    const taken = liveContractOfBike(ctx.db, quote.bikeId);
    if (taken)
      throw conflict(
        `That bike was just put on contract ${taken}. Nothing was agreed.`,
        'bike_taken',
      );
    const recent = get<{ code: string }>(
      ctx.db,
      `SELECT code FROM contracts WHERE rider_id = ? AND model_id = (SELECT model_id FROM bikes WHERE id = ?)
          AND status = 'active' AND created_at > ?`,
      quote.riderId,
      quote.bikeId,
      ctx.now() - DUPLICATE_WINDOW_MS,
    );
    if (recent)
      throw conflict(
        `This rider already has a contract for this model that was just created (${recent.code}). Open it instead of making a second one.`,
        'possible_duplicate',
      );
    const t = quote.terms;
    const seqNo =
      (get<{ n: number }>(ctx.db, 'SELECT COUNT(*) AS n FROM contracts') as { n: number }).n + 1;
    const code = `C${String(seqNo).padStart(4, '0')}`;
    const contractId = insert(
      ctx.db,
      `INSERT INTO contracts (code, rider_id, model_id, model_name, template_id, template_name,
         cash_price_kes, deposit_percent, deposit_kes, finance_charge_kes, payments, cadence, rest_weekday,
         agreement_date, grace_days, late_fee_flat_kes, late_fee_cap_month_kes, late_fee_cap_total_kes,
         off_days_per_month, total_to_pay_kes, agreement_text, agreement_hash, confirmed_phone_masked,
         created_at, created_by)
       VALUES (?,?,(SELECT model_id FROM bikes WHERE id = ?),?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      code,
      quote.riderId,
      quote.bikeId,
      quote.modelName,
      quote.templateId,
      quote.templateName,
      t.cashPriceKes,
      t.depositPercent,
      quote.depositKes,
      t.financeChargeKes,
      t.payments,
      t.cadence,
      t.restWeekday,
      t.agreementDate,
      quote.rule.graceDays,
      quote.rule.flatKes,
      quote.rule.capMonthKes,
      quote.rule.capTotalKes,
      quote.offDaysPerMonth,
      quote.totalKes,
      quote.agreement.text,
      quote.summaryHash,
      maskPhone(phone),
      ctx.now(),
      ctx.actor.id,
    );
    const versionId = insert(
      ctx.db,
      `INSERT INTO contract_versions (contract_id, version, kind, reason, approved_by, created_at) VALUES (?,?,?,?,?,?)`,
      contractId,
      1,
      'agreed',
      'Agreed at the counter',
      ctx.actor.id,
      ctx.now(),
    );
    insert(
      ctx.db,
      'INSERT INTO contract_bikes (contract_id, bike_id, version_id, created_at) VALUES (?,?,?,?)',
      contractId,
      quote.bikeId,
      versionId,
      ctx.now(),
    );
    const stmt = ctx.db.prepare(
      `INSERT INTO schedule_days (contract_id, seq, version_id, pos, kind, principal_kes, charge_kes, amount_kes)
       VALUES (?,?,?,?,?,?,?,?)`,
    );
    for (const l of quote.schedule)
      stmt.run(
        contractId,
        l.seq,
        versionId,
        l.seq,
        l.kind,
        l.principalKes,
        l.chargeKes,
        l.amountKes,
      );
    post(ctx, {
      kind: 'contract_created',
      refType: 'contract',
      refId: contractId,
      memo: `Contract ${code}`,
      lines: [
        { account: ACCOUNTS.receivable, side: 'D', amount: quote.totalKes, contractId },
        { account: ACCOUNTS.sales, side: 'C', amount: t.cashPriceKes, contractId },
        ...(t.financeChargeKes > 0
          ? [
              {
                account: ACCOUNTS.financeCharge,
                side: 'C' as const,
                amount: t.financeChargeKes,
                contractId,
              },
            ]
          : []),
      ],
    });
    audit(ctx, 'contract.create', 'contract', contractId, {
      code,
      riderId: quote.riderId,
      bikeId: quote.bikeId,
      cashPriceKes: t.cashPriceKes,
      financeChargeKes: t.financeChargeKes,
      totalKes: quote.totalKes,
      agreementHash: quote.summaryHash,
    });
    return { contractId, code };
  });
}

/** A contract with no payment and no late fee can be cancelled by a manager, with a reason. It is reversed in the journal. */
export function cancelContract(ctx: Ctx, contractId: number, reason: string): void {
  tx(ctx.db, () => {
    const c = loadContract(ctx.db, contractId);
    if (c.status !== 'active')
      throw conflict('Only an active contract can be cancelled.', 'not_active');
    const hasMoney = get<{ n: number }>(
      ctx.db,
      `SELECT (SELECT COUNT(*) FROM payments WHERE contract_id = ? AND is_test = 0)
            + (SELECT COUNT(*) FROM fees WHERE contract_id = ?) AS n`,
      contractId,
      contractId,
    ) as { n: number };
    if (hasMoney.n > 0)
      throw conflict(
        'This contract already has a payment or a late fee, so it cannot be cancelled. Use the default process instead.',
        'has_money',
      );
    ctx.db
      .prepare('UPDATE contracts SET status = ?, status_reason = ?, status_at = ? WHERE id = ?')
      .run('cancelled', reason, ctx.now(), contractId);
    post(ctx, {
      kind: 'contract_cancelled',
      refType: 'contract',
      refId: contractId,
      memo: `Contract ${c.code} cancelled`,
      lines: [
        { account: ACCOUNTS.sales, side: 'D', amount: c.cash_price_kes, contractId },
        ...(c.finance_charge_kes > 0
          ? [
              {
                account: ACCOUNTS.financeCharge,
                side: 'D' as const,
                amount: c.finance_charge_kes,
                contractId,
              },
            ]
          : []),
        { account: ACCOUNTS.receivable, side: 'C', amount: c.total_to_pay_kes, contractId },
      ],
    });
    audit(ctx, 'contract.cancel', 'contract', contractId, { reason });
  });
}

/** A manager moves a contract to another bike. The terms and the schedule do not change; the swap is a new version. */
export function swapBike(ctx: Ctx, contractId: number, newBikeId: number, reason: string): void {
  tx(ctx.db, () => {
    const c = loadContract(ctx.db, contractId);
    if (c.status !== 'active' && c.status !== 'defaulted')
      throw conflict('Only a live contract can change bike.', 'not_active');
    const bike = get<{ id: number; model_id: number }>(
      ctx.db,
      'SELECT id, model_id FROM bikes WHERE id = ?',
      newBikeId,
    );
    if (!bike) throw notFound('Choose a bike from the list.');
    if (bike.model_id !== c.model_id)
      throw unprocessable(
        'The replacement must be the same model, because the price was agreed for it.',
        'bikeId',
      );
    const current = currentBike(ctx.db, contractId);
    if (current.bikeId === newBikeId)
      throw conflict('That bike is already on this contract.', 'same_bike');
    const taken = liveContractOfBike(ctx.db, newBikeId, contractId);
    if (taken) throw conflict(`That bike is already on contract ${taken}.`, 'bike_taken');
    const version =
      (get<{ n: number }>(
        ctx.db,
        'SELECT MAX(version) AS n FROM contract_versions WHERE contract_id = ?',
        contractId,
      )?.n ?? 0) + 1;
    const versionId = insert(
      ctx.db,
      `INSERT INTO contract_versions (contract_id, version, kind, reason, approved_by, created_at) VALUES (?,?,?,?,?,?)`,
      contractId,
      version,
      'bike_swap',
      reason,
      ctx.actor.id,
      ctx.now(),
    );
    insert(
      ctx.db,
      'INSERT INTO contract_bikes (contract_id, bike_id, version_id, created_at) VALUES (?,?,?,?)',
      contractId,
      newBikeId,
      versionId,
      ctx.now(),
    );
    audit(ctx, 'contract.bike_swap', 'contract', contractId, {
      from: current.bikeId,
      to: newBikeId,
      reason,
    });
  });
}
