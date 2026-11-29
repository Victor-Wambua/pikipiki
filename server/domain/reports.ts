import { reviewAdvice } from '../../shared/gateway.ts';
import { formatKes } from '../../shared/money.ts';
import { plural } from '../../shared/plural.ts';
import { collectionRate, percentOf, summariseRisk, type RiskSummary } from '../../shared/risk.ts';
import { expectedFinish, daysToOwn } from '../../shared/schedule.ts';
import {
  addDays,
  firstOfPeriod,
  nairobiDate,
  periodOf,
  startOfNairobiDay,
  startOfWeek,
} from '../../shared/time.ts';
import { all, get, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { papersOfBike, type PaperView } from './compliance.ts';
import type { Ctx } from './context.ts';
import {
  bikeLabel,
  creditBalance,
  currentBike,
  dateRuleOf,
  feePositions,
  loadContract,
  offDaySet,
  oldestDaysLate,
  previewPayment,
  progressOf,
  slotPositions,
  totalsOf,
  type ContractRow,
  type FeePos,
  type Progress,
  type SlotPos,
  type Totals,
} from './contracts.ts';
import { caseOf, openCases, type CaseView } from './defaults.ts';
import { receiptLabel, recordPayment, refundCredit } from './ledger.ts';
import { contactsOf, promisesOf, type ContactView, type PromiseView } from './followup.ts';
import { listRequests } from './requests.ts';
import { assertContract, riderScope } from './scope.ts';

export type SlotState = 'paid' | 'part' | 'late' | 'due' | 'ahead' | 'closed';

/** What a person should see for one payment slot: a word, never only a colour. */
export function slotState(s: SlotPos, today: string): SlotState {
  if (s.closedKes > 0) return 'closed';
  if (s.outstandingKes <= 0) return 'paid';
  if (s.dueDate < today) return 'late';
  if (s.dueDate === today) return 'due';
  return s.paidKes > 0 ? 'part' : 'ahead';
}

export interface ContractSummary {
  id: number;
  code: string;
  riderId: number;
  riderName: string;
  bike: string;
  status: ContractRow['status'];
  outstandingKes: number;
  daysLate: number;
  daysToOwn: number;
  expectedFinish: string | null;
  scheduledEnd: string;
  nextDue: { date: string; amountKes: number } | null;
  papers: 'lapsed' | 'expiring' | 'valid' | 'missing';
  openCase: boolean;
}

const worstPaper = (papers: PaperView[]): ContractSummary['papers'] => {
  const states = papers.map((p) => p.status?.state ?? 'missing');
  return states.includes('lapsed')
    ? 'lapsed'
    : states.includes('expiring')
      ? 'expiring'
      : states.includes('missing')
        ? 'missing'
        : 'valid';
};

function summarise(
  ctx: Ctx,
  c: ContractRow & { rider_name: string },
  today: string,
): ContractSummary {
  const slots = slotPositions(ctx.db, c);
  const fees = feePositions(ctx.db, c.id);
  const totals = totalsOf(c, slots, fees, creditBalance(ctx.db, c.id));
  const progress = progressOf(ctx.db, c, slots, today);
  const next = slots
    .filter((s) => s.outstandingKes > 0)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.seq - b.seq)[0];
  const bike = currentBike(ctx.db, c.id);
  return {
    id: c.id,
    code: c.code,
    riderId: c.rider_id,
    riderName: c.rider_name,
    bike: bikeLabel(bike),
    status: c.status,
    outstandingKes: totals.outstandingKes,
    daysLate: oldestDaysLate(slots, today),
    daysToOwn: progress.daysToOwn,
    expectedFinish: progress.expectedFinish,
    scheduledEnd: progress.scheduledEnd,
    nextDue: next ? { date: next.dueDate, amountKes: next.outstandingKes } : null,
    papers: worstPaper(papersOfBike(ctx, bike.bikeId)),
    openCase: !!get(
      ctx.db,
      `SELECT id FROM default_cases WHERE contract_id = ? AND status = 'open'`,
      c.id,
    ),
  };
}

export function listContracts(
  ctx: Ctx,
  filter: { status?: string; q?: string; riderId?: number } = {},
): ContractSummary[] {
  const today = nairobiDate(ctx.now());
  const scope = riderScope(ctx);
  const rows = all<ContractRow & { rider_name: string }>(
    ctx.db,
    `SELECT c.*, r.name AS rider_name FROM contracts c JOIN riders r ON r.id = c.rider_id
      WHERE (? IS NULL OR c.status = ?) AND (? IS NULL OR c.rider_id = ?) AND (? IS NULL OR c.rider_id = ?)
      ORDER BY c.id DESC`,
    filter.status ?? null,
    filter.status ?? null,
    scope,
    scope,
    filter.riderId ?? null,
    filter.riderId ?? null,
  );
  const q = filter.q?.trim().toLowerCase();
  return rows
    .filter((c) => !q || c.code.toLowerCase().includes(q) || c.rider_name.toLowerCase().includes(q))
    .map((c) => summarise(ctx, c, today));
}

export interface PaymentView {
  id: number;
  receiptNo: string;
  at: number;
  amountKes: number;
  method: 'mpesa_prompt' | 'sandbox_test' | 'desk';
  isTest: boolean;
  mpesaReceipt: string | null;
  deskRef: string | null;
  toBikeKes: number;
  toChargeKes: number;
  toLateFeesKes: number;
  creditKes: number;
}

export interface VersionView {
  version: number;
  kind: string;
  reason: string;
  at: number;
}

export interface ContractDetail {
  contract: {
    id: number;
    code: string;
    status: ContractRow['status'];
    statusReason: string;
    riderId: number;
    riderName: string;
    riderPhoneMasked: string;
    bike: string;
    bikeId: number;
    modelName: string;
    templateName: string;
    agreementDate: string;
    cashPriceKes: number;
    depositKes: number;
    depositPercent: number;
    financeChargeKes: number;
    totalToPayKes: number;
    payments: number;
    cadence: ContractRow['cadence'];
    restWeekday: number | null;
    graceDays: number;
    lateFeeFlatKes: number;
    lateFeeCapMonthKes: number;
    lateFeeCapTotalKes: number;
    offDaysPerMonth: number;
    agreementLines: string[];
    agreementHash: string;
  };
  totals: Totals;
  progress: Progress;
  daysLate: number;
  /** Everything due today or earlier and unpaid, with any late fees: what to pay to be up to date. */
  upToDateKes: number;
  /** The next payment still owed. */
  next: { date: string; amountKes: number } | null;
  slots: {
    seq: number;
    dueDate: string;
    amountKes: number;
    paidKes: number;
    outstandingKes: number;
    state: SlotState;
    kind: 'deposit' | 'instalment';
  }[];
  fees: (FeePos & { state: 'open' | 'paid' | 'waived' })[];
  paymentList: PaymentView[];
  offDays: { date: string }[];
  offDaysThisMonth: number;
  requests: ReturnType<typeof listRequests>;
  versions: VersionView[];
  promises: PromiseView[];
  contacts: ContactView[];
  papers: PaperView[];
  defaultCase: CaseView | null;
  transferNote: { no: string; at: number; lines: string[] } | null;
  pendingPayment: { id: string; status: string } | null;
}

export function paymentViews(db: Db, contractId: number, limit = 40): PaymentView[] {
  return all<{
    id: number;
    series: string;
    no: number;
    received_at: number;
    amount_kes: number;
    method: PaymentView['method'];
    is_test: number;
    mpesa_receipt: string | null;
    desk_ref: string | null;
    to_bike: number | null;
    to_charge: number | null;
    to_fees: number | null;
    allocated: number | null;
  }>(
    db,
    `SELECT p.id, rc.series, rc.no, p.received_at, p.amount_kes, p.method, p.is_test, p.mpesa_receipt, p.desk_ref,
            (SELECT SUM(principal_kes) FROM allocations WHERE payment_id = p.id) AS to_bike,
            (SELECT SUM(charge_kes) FROM allocations WHERE payment_id = p.id) AS to_charge,
            (SELECT SUM(amount_kes) FROM allocations WHERE payment_id = p.id AND fee_id IS NOT NULL) AS to_fees,
            (SELECT SUM(amount_kes) FROM allocations WHERE payment_id = p.id) AS allocated
       FROM payments p JOIN receipts rc ON rc.payment_id = p.id
      WHERE p.contract_id = ? ORDER BY p.id DESC LIMIT ?`,
    contractId,
    limit,
  ).map((r) => ({
    id: r.id,
    receiptNo: receiptLabel(r.series, r.no),
    at: r.received_at,
    amountKes: r.amount_kes,
    method: r.method,
    isTest: r.is_test === 1,
    mpesaReceipt: r.mpesa_receipt,
    deskRef: r.desk_ref,
    toBikeKes: r.to_bike ?? 0,
    toChargeKes: r.to_charge ?? 0,
    toLateFeesKes: r.to_fees ?? 0,
    creditKes: r.is_test === 1 ? 0 : r.amount_kes - (r.allocated ?? 0),
  }));
}

export function contractDetail(ctx: Ctx, contractId: number): ContractDetail {
  assertContract(ctx, contractId);
  const c = loadContract(ctx.db, contractId);
  const today = nairobiDate(ctx.now());
  const slots = slotPositions(ctx.db, c);
  const fees = feePositions(ctx.db, c.id);
  const totals = totalsOf(c, slots, fees, creditBalance(ctx.db, c.id));
  const progress = progressOf(ctx.db, c, slots, today);
  const rider = get<{ name: string; phone_masked: string }>(
    ctx.db,
    'SELECT name, phone_masked FROM riders WHERE id = ?',
    c.rider_id,
  ) as { name: string; phone_masked: string };
  const bike = currentBike(ctx.db, c.id);
  const open = slots
    .filter((s) => s.outstandingKes > 0)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.seq - b.seq);
  const note = get<{ no: number; issued_at: number; text: string }>(
    ctx.db,
    'SELECT no, issued_at, text FROM transfer_notes WHERE contract_id = ?',
    c.id,
  );
  const month = periodOf(today);
  const pending = get<{ id: string; status: string }>(
    ctx.db,
    `SELECT id, status FROM payment_requests WHERE contract_id = ? AND status IN ('creating','pending') ORDER BY created_at DESC LIMIT 1`,
    c.id,
  );
  return {
    contract: {
      id: c.id,
      code: c.code,
      status: c.status,
      statusReason: c.status_reason,
      riderId: c.rider_id,
      riderName: rider.name,
      riderPhoneMasked: rider.phone_masked,
      bike: bikeLabel(bike),
      bikeId: bike.bikeId,
      modelName: c.model_name,
      templateName: c.template_name,
      agreementDate: c.agreement_date,
      cashPriceKes: c.cash_price_kes,
      depositKes: c.deposit_kes,
      depositPercent: c.deposit_percent,
      financeChargeKes: c.finance_charge_kes,
      totalToPayKes: c.total_to_pay_kes,
      payments: c.payments,
      cadence: c.cadence,
      restWeekday: c.rest_weekday,
      graceDays: c.grace_days,
      lateFeeFlatKes: c.late_fee_flat_kes,
      lateFeeCapMonthKes: c.late_fee_cap_month_kes,
      lateFeeCapTotalKes: c.late_fee_cap_total_kes,
      offDaysPerMonth: c.off_days_per_month,
      agreementLines: c.agreement_text.split('\n'),
      agreementHash: c.agreement_hash,
    },
    totals,
    progress,
    daysLate: oldestDaysLate(slots, today),
    upToDateKes:
      slots.filter((s) => s.dueDate <= today).reduce((a, s) => a + s.outstandingKes, 0) +
      fees.reduce((a, f) => a + f.outstandingKes, 0),
    next: open[0] ? { date: open[0].dueDate, amountKes: open[0].outstandingKes } : null,
    slots: slots
      .filter((s) => s.closedKes === 0 || s.paidKes > 0)
      .map((s) => ({
        seq: s.seq,
        dueDate: s.dueDate,
        amountKes: s.amountKes,
        paidKes: s.paidKes,
        outstandingKes: s.outstandingKes,
        state: slotState(s, today),
        kind: s.kind,
      })),
    fees: fees.map((f) => ({
      ...f,
      state: f.outstandingKes > 0 ? 'open' : f.waivedKes > 0 ? 'waived' : 'paid',
    })),
    paymentList: paymentViews(ctx.db, c.id),
    offDays: [...offDaySet(ctx.db, c.id)].sort().map((date) => ({ date })),
    offDaysThisMonth: [...offDaySet(ctx.db, c.id)].filter((d) => periodOf(d) === month).length,
    requests: listRequests(ctx, c.id),
    versions: all<{ version: number; kind: string; reason: string; created_at: number }>(
      ctx.db,
      'SELECT version, kind, reason, created_at FROM contract_versions WHERE contract_id = ? ORDER BY version',
      c.id,
    ).map((v) => ({ version: v.version, kind: v.kind, reason: v.reason, at: v.created_at })),
    promises: promisesOf(ctx.db, c.id, today),
    contacts: contactsOf(ctx.db, c.id),
    papers: papersOfBike(ctx, bike.bikeId),
    defaultCase: ctx.actor.role === 'rider' ? null : caseOf(ctx, c.id),
    transferNote: note
      ? {
          no: `TN-${String(note.no).padStart(4, '0')}`,
          at: note.issued_at,
          lines: note.text.split('\n'),
        }
      : null,
    pendingPayment: pending ?? null,
  };
}

/** What one payment would do right now, in words a rider can use. Writes nothing. */
export function whatIf(ctx: Ctx, contractId: number, amountKes: number) {
  assertContract(ctx, contractId);
  const c = loadContract(ctx.db, contractId);
  if (!Number.isSafeInteger(amountKes) || amountKes < 1)
    throw unprocessable('Enter a whole number of shillings, at least 1.', 'amount');
  const today = nairobiDate(ctx.now());
  const slots = slotPositions(ctx.db, c);
  const fees = feePositions(ctx.db, c.id);
  const result = previewPayment(ctx.db, c, amountKes, today);
  const paidNow = new Map(
    result.allocations.filter((a) => a.target === 'slot').map((a) => [a.id, a.amountKes]),
  );
  const left = slots.filter((s) => s.outstandingKes - (paidNow.get(s.id) ?? 0) > 0);
  const finish = expectedFinish(
    left.length,
    today,
    left.some((s) => s.dueDate <= today),
    dateRuleOf(c),
    offDaySet(ctx.db, c.id),
  );
  const before = totalsOf(c, slots, fees, 0).outstandingKes;
  const applied = amountKes - result.creditKes;
  return {
    amountKes,
    toLateFeesKes: result.allocations
      .filter((a) => a.target === 'fee')
      .reduce((s, a) => s + a.amountKes, 0),
    toBikeKes: result.allocations.reduce((s, a) => s + a.principalKes, 0),
    toChargeKes: result.allocations.reduce((s, a) => s + a.chargeKes, 0),
    paymentsCleared: result.allocations.filter(
      (a) =>
        a.target === 'slot' &&
        a.amountKes === (slots.find((s) => s.id === a.id)?.outstandingKes ?? -1),
    ).length,
    creditKes: result.creditKes,
    outstandingAfterKes: before - applied,
    daysToOwnAfter: daysToOwn(finish, today),
    finishAfter: finish,
  };
}

// ---- the portfolio ----------------------------------------------------------------------------

export interface Overview {
  today: string;
  contracts: { active: number; completed: number; defaulted: number };
  collected: { todayKes: number; weekKes: number; monthKes: number };
  deskCash: { weekKes: number; count: number };
  schedule: { windowDays: number; dueKes: number; paidKes: number; ratePercent: number };
  risk: RiskSummary;
  ridersAtRisk: number;
  yield: { chargeDueKes: number; chargeCollectedKes: number; percent: number };
  offDays: { usedThisMonth: number; contracts: number };
  papers: { expiring: number; lapsed: number; missing: number };
  exceptionsOpen: number;
  cases: { open: number; waitingSecondPerson: number };
  requestsPending: number;
}

const WINDOW_DAYS = 30;

export function overview(ctx: Ctx): Overview {
  const today = nairobiDate(ctx.now());
  const sums = (from: number) =>
    (
      get<{ s: number }>(
        ctx.db,
        'SELECT COALESCE(SUM(amount_kes),0) AS s FROM payments WHERE is_test = 0 AND received_at >= ?',
        from,
      ) as { s: number }
    ).s;
  const weekFrom = startOfNairobiDay(startOfWeek(today));
  const desk = get<{ s: number; n: number }>(
    ctx.db,
    `SELECT COALESCE(SUM(amount_kes),0) AS s, COUNT(*) AS n FROM payments WHERE method = 'desk' AND received_at >= ?`,
    weekFrom,
  ) as { s: number; n: number };

  const live = all<ContractRow>(
    ctx.db,
    `SELECT * FROM contracts WHERE status IN ('active','defaulted') ORDER BY id`,
  );
  const risks: { outstandingKes: number; oldestDaysLate: number }[] = [];
  let due = 0;
  let paidOfDue = 0;
  let chargeDue = 0;
  let chargeCollected = 0;
  let ridersAtRisk = 0;
  const month = periodOf(today);
  let offUsed = 0;
  let offContracts = 0;
  const windowStart = addDays(today, -WINDOW_DAYS);
  let paperExpiring = 0;
  let paperLapsed = 0;
  let paperMissing = 0;
  for (const c of live) {
    const slots = slotPositions(ctx.db, c);
    const fees = feePositions(ctx.db, c.id);
    const totals = totalsOf(c, slots, fees, 0);
    const late = oldestDaysLate(slots, today);
    risks.push({ outstandingKes: totals.outstandingKes, oldestDaysLate: late });
    if (late >= 8) ridersAtRisk += 1;
    for (const s of slots) {
      if (s.kind !== 'instalment' || s.closedKes > 0) continue;
      if (s.dueDate <= today) chargeDue += s.chargeKes;
      if (s.dueDate <= today && s.dueDate > windowStart) {
        due += s.amountKes;
        paidOfDue += Math.min(s.paidKes, s.amountKes);
      }
    }
    chargeCollected += slots.reduce((a, s) => a + s.paidChargeKes, 0);
    const offs = [...offDaySet(ctx.db, c.id)].filter((d) => periodOf(d) === month);
    if (offs.length) {
      offUsed += offs.length;
      offContracts += 1;
    }
    const papers = papersOfBike(ctx, currentBike(ctx.db, c.id).bikeId);
    for (const p of papers) {
      if (!p.status) paperMissing += 1;
      else if (p.status.state === 'lapsed') paperLapsed += 1;
      else if (p.status.state === 'expiring') paperExpiring += 1;
    }
  }
  const count = (status: string) =>
    (
      get<{ n: number }>(
        ctx.db,
        'SELECT COUNT(*) AS n FROM contracts WHERE status = ?',
        status,
      ) as { n: number }
    ).n;
  const cases = openCases(ctx);
  return {
    today,
    contracts: {
      active: count('active'),
      completed: count('completed'),
      defaulted: count('defaulted'),
    },
    collected: {
      todayKes: sums(startOfNairobiDay(today)),
      weekKes: sums(weekFrom),
      monthKes: sums(startOfNairobiDay(firstOfPeriod(month))),
    },
    deskCash: { weekKes: desk.s, count: desk.n },
    schedule: {
      windowDays: WINDOW_DAYS,
      dueKes: due,
      paidKes: paidOfDue,
      ratePercent: collectionRate(due, paidOfDue),
    },
    risk: summariseRisk(risks),
    ridersAtRisk,
    yield: {
      chargeDueKes: chargeDue,
      chargeCollectedKes: chargeCollected,
      percent: chargeDue <= 0 ? 100 : Math.min(100, percentOf(chargeCollected, chargeDue)),
    },
    offDays: { usedThisMonth: offUsed, contracts: offContracts },
    papers: { expiring: paperExpiring, lapsed: paperLapsed, missing: paperMissing },
    exceptionsOpen: (
      get<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM exceptions WHERE status = 'open'`) as {
        n: number;
      }
    ).n,
    cases: { open: cases.length, waitingSecondPerson: cases.filter((x) => x.pending).length },
    requestsPending: (
      get<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM requests WHERE status = 'pending'`) as {
        n: number;
      }
    ).n,
  };
}

/** A weekly summary a manager can paste into a message to the financier's board. Plain text, from the same figures. */
export function weeklySummary(ctx: Ctx): { title: string; lines: string[] } {
  const o = overview(ctx);
  const b = o.risk.buckets;
  return {
    title: `Week to ${o.today}`,
    lines: [
      `Contracts: ${o.contracts.active} active, ${o.contracts.completed} completed, ${o.contracts.defaulted} treated as defaulted.`,
      `Collected: ${formatKes(o.collected.todayKes)} today, ${formatKes(o.collected.weekKes)} this week, ${formatKes(o.collected.monthKes)} this month. Desk-recorded cash this week: ${formatKes(o.deskCash.weekKes)} in ${plural(o.deskCash.count, 'receipt')}, to check against the bank.`,
      `Collection against schedule over the last ${plural(o.schedule.windowDays, 'day')}: ${o.schedule.ratePercent}% (${formatKes(o.schedule.paidKes)} of ${formatKes(o.schedule.dueKes)}).`,
      `Portfolio at risk: ${formatKes(o.risk.atRiskKes)} of ${formatKes(o.risk.totalOutstandingKes)} outstanding (${o.risk.atRiskPercent}%). 1 to 7 days late: ${plural(b['1-7'].contracts, 'contract')}. 8 to 30: ${b['8-30'].contracts}. Over 30: ${b['30+'].contracts}.`,
      `Finance charges collected against due to date: ${formatKes(o.yield.chargeCollectedKes)} of ${formatKes(o.yield.chargeDueKes)}.`,
      `Off-days used this month: ${plural(o.offDays.usedThisMonth, 'off-day')} on ${plural(o.offDays.contracts, 'contract')}.`,
      `Papers: ${o.papers.lapsed} lapsed, ${o.papers.expiring} expiring within 30 days, ${o.papers.missing} with no date recorded.`,
      `Waiting for a person: ${plural(o.exceptionsOpen, 'exception')}, ${plural(o.requestsPending, 'request')}, ${plural(o.cases.open, 'default case')} (${o.cases.waitingSecondPerson} waiting for a second person).`,
    ],
  };
}

// ---- receipts ---------------------------------------------------------------------------------

export function receiptView(ctx: Ctx, paymentId: number) {
  const p = get<{ id: number; contract_id: number }>(
    ctx.db,
    'SELECT id, contract_id FROM payments WHERE id = ?',
    paymentId,
  );
  if (!p) throw notFound('We could not find that receipt.');
  assertContract(ctx, p.contract_id);
  const c = loadContract(ctx.db, p.contract_id);
  const view = paymentViews(ctx.db, p.contract_id, 500).find(
    (v) => v.id === paymentId,
  ) as PaymentView;
  const rider = get<{ name: string }>(ctx.db, 'SELECT name FROM riders WHERE id = ?', c.rider_id);
  const fin = get<{ name: string }>(ctx.db, 'SELECT name FROM financiers WHERE id = 1');
  const slots = slotPositions(ctx.db, c);
  const today = nairobiDate(ctx.now());
  const progress = progressOf(ctx.db, c, slots, today);
  const totals = totalsOf(c, slots, feePositions(ctx.db, c.id), creditBalance(ctx.db, c.id));
  return {
    ...view,
    financier: fin?.name ?? '',
    contractId: c.id,
    contractCode: c.code,
    riderName: rider?.name ?? '',
    bike: bikeLabel(currentBike(ctx.db, c.id)),
    balanceNowKes: totals.outstandingKes,
    daysToOwnNow: progress.daysToOwn,
    asOf: today,
  };
}

// ---- exceptions -------------------------------------------------------------------------------

export interface ExceptionView {
  id: number;
  kind: 'gateway_review' | 'credit_held' | 'insurance_lapsed';
  contractId: number | null;
  contractCode: string | null;
  amountKes: number;
  raisedAt: number;
  mpesaReceipt: string | null;
  phoneMasked: string | null;
  details: string;
  status: 'open' | 'resolved' | 'dismissed';
  resolution: string;
  why: string;
  steps: string[];
}

export function listExceptions(ctx: Ctx, status?: string): ExceptionView[] {
  return all<{
    id: number;
    kind: ExceptionView['kind'];
    contract_id: number | null;
    code: string | null;
    amount_kes: number;
    raised_at: number;
    mpesa_receipt: string | null;
    phone_masked: string | null;
    details: string;
    status: ExceptionView['status'];
    resolution: string;
  }>(
    ctx.db,
    `SELECT e.*, c.code FROM exceptions e LEFT JOIN contracts c ON c.id = e.contract_id
      WHERE (? IS NULL OR e.status = ?) ORDER BY (e.status = 'open') DESC, e.id DESC LIMIT 100`,
    status ?? null,
    status ?? null,
  ).map((e) => {
    const advice =
      e.kind === 'credit_held'
        ? {
            why: 'Money arrived when nothing was owed, so it is held for the rider.',
            steps: [
              'Check the M-Pesa message from the rider.',
              'Hand the money back and record it here, or keep it for a new contract and say so in a note.',
            ],
          }
        : e.kind === 'insurance_lapsed'
          ? {
              why: 'The insurance date on this bike has passed. A bike with no cover is a risk to the rider and to the financier.',
              steps: [
                'Speak to the rider and ask for the new insurance date.',
                'Record the new date on the contract. This item closes by itself when you do.',
              ],
            }
          : reviewAdvice(
              /late_success/.test(e.details) || /after the gateway/.test(e.details)
                ? ['late_success']
                : /disagree/.test(e.details)
                  ? ['callback_query_mismatch']
                  : [],
            );
    return {
      id: e.id,
      kind: e.kind,
      contractId: e.contract_id,
      contractCode: e.code,
      amountKes: e.amount_kes,
      raisedAt: e.raised_at,
      mpesaReceipt: e.mpesa_receipt,
      phoneMasked: e.phone_masked,
      details: e.details,
      status: e.status,
      resolution: e.resolution,
      why: advice.why,
      steps: advice.steps,
    };
  });
}

export type ExceptionAction = 'apply' | 'dismiss' | 'refund';

/** A manager decides an exception. Applying a held payment is idempotent: the same gateway reference never records twice. */
export function resolveException(
  ctx: Ctx,
  id: number,
  action: ExceptionAction,
  note: string,
): void {
  tx(ctx.db, () => {
    const e = get<{
      id: number;
      kind: string;
      contract_id: number | null;
      status: string;
      source_ref: string;
      amount_kes: number;
      mpesa_receipt: string | null;
      phone_masked: string | null;
    }>(ctx.db, 'SELECT * FROM exceptions WHERE id = ?', id);
    if (!e) throw notFound('We could not find that item.');
    if (e.status !== 'open')
      throw conflict('That item has already been dealt with.', 'already_resolved');
    let paymentId: number | null = null;
    let status: 'resolved' | 'dismissed' = 'resolved';
    if (action === 'dismiss') status = 'dismissed';
    else if (action === 'apply') {
      if (e.kind !== 'gateway_review' || e.contract_id === null)
        throw unprocessable('Only a payment held for review can be applied.', 'action');
      paymentId = recordPayment(ctx, {
        contractId: e.contract_id,
        amountKes: e.amount_kes,
        method: 'mpesa_prompt',
        sourceRef: e.source_ref,
        mpesaReceipt: e.mpesa_receipt,
        payerMasked: e.phone_masked,
        note: 'Applied from the exceptions queue',
      }).paymentId;
    } else {
      if (e.kind !== 'credit_held' || e.contract_id === null)
        throw unprocessable('Only a held credit can be handed back.', 'action');
      refundCredit(ctx, e.contract_id, note);
    }
    ctx.db
      .prepare(
        `UPDATE exceptions SET status = ?, resolution = ?, payment_id = ?, resolved_by = ?, resolved_at = ? WHERE id = ? AND status = 'open'`,
      )
      .run(status, note, paymentId, ctx.actor.id, ctx.now(), id);
    audit(ctx, `exception.${action}`, 'exception', id, { contractId: e.contract_id });
  });
}

// ---- lists ------------------------------------------------------------------------------------

export function listReminders(ctx: Ctx) {
  return all<{
    id: number;
    kind: string;
    drafted_on: string;
    body: string;
    code: string;
    name: string;
  }>(
    ctx.db,
    `SELECT r.id, r.kind, r.drafted_on, r.body, c.code, ri.name FROM reminders r
       JOIN contracts c ON c.id = r.contract_id JOIN riders ri ON ri.id = c.rider_id
      ORDER BY r.id DESC LIMIT 60`,
  ).map((r) => ({
    id: r.id,
    kind: r.kind,
    draftedOn: r.drafted_on,
    body: r.body,
    contractCode: r.code,
    riderName: r.name,
  }));
}

export function auditLog(ctx: Ctx, limit = 100) {
  return all<{
    id: number;
    at: number;
    actor_name: string;
    actor_role: string;
    action: string;
    entity: string;
    entity_id: string;
    detail: string;
  }>(
    ctx.db,
    'SELECT id, at, actor_name, actor_role, action, entity, entity_id, detail FROM audit_log ORDER BY id DESC LIMIT ?',
    limit,
  ).map((r) => ({
    id: r.id,
    at: r.at,
    actorName: r.actor_name,
    actorRole: r.actor_role,
    action: r.action,
    entity: r.entity,
    entityId: r.entity_id,
    detail: r.detail,
  }));
}
