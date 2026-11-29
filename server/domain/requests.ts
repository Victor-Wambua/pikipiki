import { can } from '../../shared/permissions.ts';
import { planReschedule } from '../../shared/reschedule.ts';
import { effectiveOffDays, positionsThrough, MAX_PAYMENTS } from '../../shared/schedule.ts';
import { addDays, daysBetween, isDate, nairobiDate, periodOf } from '../../shared/time.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import {
  dateRuleOf,
  loadContract,
  offDaySet,
  slotPositions,
  type ContractRow,
} from './contracts.ts';
import { assertContract } from './scope.ts';

export const OFF_DAY_REASONS = ['garage', 'sick', 'family', 'other'] as const;
export type OffDayReason = (typeof OFF_DAY_REASONS)[number];

/** A request can name a run of at most this many calendar days, starting today or later and within 60 days. */
export const MAX_OFF_RUN_DAYS = 14;
export const MAX_OFF_AHEAD_DAYS = 60;

export interface RequestRow {
  id: number;
  contract_id: number;
  kind: 'off_days' | 'reschedule';
  from_date: string | null;
  to_date: string | null;
  reason: OffDayReason | '';
  new_payments: number | null;
  over_allowance: number;
  note: string;
  status: 'pending' | 'approved' | 'rejected';
  created_by: number | null;
  created_at: number;
  decided_by: number | null;
  decided_at: number | null;
  decision_note: string;
}

/** The dates in a run that actually matter for this contract: paying days not already off, in the run. */
export function effectiveDatesFor(
  c: ContractRow,
  offs: ReadonlySet<string>,
  from: string,
  to: string,
): string[] {
  const dates: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  return effectiveOffDays(dateRuleOf(c), dates).filter((d) => !offs.has(d));
}

/** Off-days approved so far in each month, from the stored dates. */
export function offDaysByMonth(ctx: Ctx, contractId: number): Map<string, number> {
  const m = new Map<string, number>();
  for (const d of offDaySet(ctx.db, contractId)) m.set(periodOf(d), (m.get(periodOf(d)) ?? 0) + 1);
  return m;
}

/** Would approving these dates pass the contract's monthly allowance in any month? */
export function overAllowance(ctx: Ctx, c: ContractRow, dates: string[]): boolean {
  const used = offDaysByMonth(ctx, c.id);
  const add = new Map<string, number>();
  for (const d of dates) add.set(periodOf(d), (add.get(periodOf(d)) ?? 0) + 1);
  return [...add].some(([p, n]) => (used.get(p) ?? 0) + n > c.off_days_per_month);
}

export interface NewOffDayRequest {
  contractId: number;
  from: string;
  to: string;
  reason: OffDayReason;
  note: string;
}

/** A rider (or an agent for them) reports a run of off-days. Nothing changes until a different person approves it. */
export function createOffDayRequest(ctx: Ctx, input: NewOffDayRequest): number {
  assertContract(ctx, input.contractId);
  return tx(ctx.db, () => {
    const c = loadContract(ctx.db, input.contractId);
    if (c.status !== 'active')
      throw conflict('Off-days can only be reported on an active contract.', 'not_active');
    const today = nairobiDate(ctx.now());
    if (!isDate(input.from) || !isDate(input.to))
      throw unprocessable('Choose the first and the last day.', 'from');
    if (input.from < today)
      throw unprocessable(
        'Off-days start today or later. Past days cannot be changed, so ask an agent to speak to a manager.',
        'from',
      );
    if (input.to < input.from)
      throw unprocessable('The last day cannot be before the first day.', 'to');
    if (daysBetween(input.from, input.to) + 1 > MAX_OFF_RUN_DAYS)
      throw unprocessable(`Report at most ${MAX_OFF_RUN_DAYS} days at a time.`, 'to');
    if (daysBetween(today, input.to) > MAX_OFF_AHEAD_DAYS)
      throw unprocessable(`Off-days can be reported up to ${MAX_OFF_AHEAD_DAYS} days ahead.`, 'to');
    const dates = effectiveDatesFor(c, offDaySet(ctx.db, c.id), input.from, input.to);
    if (dates.length === 0)
      throw unprocessable(
        'No payment is due on those days, or they are already off, so nothing needs to move.',
        'from',
      );
    if (
      get(
        ctx.db,
        `SELECT id FROM requests WHERE contract_id = ? AND kind = 'off_days' AND status = 'pending'`,
        c.id,
      )
    )
      throw conflict('An off-day request is already waiting for a decision.', 'request_pending');
    const over = overAllowance(ctx, c, dates);
    const id = insert(
      ctx.db,
      `INSERT INTO requests (contract_id, kind, from_date, to_date, reason, over_allowance, note, created_by, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      c.id,
      'off_days',
      input.from,
      input.to,
      input.reason,
      over ? 1 : 0,
      input.note,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'request.create', 'request', id, {
      contractId: c.id,
      kind: 'off_days',
      days: dates.length,
      overAllowance: over,
    });
    return id;
  });
}

/** The price and charge still owed on each open payment slot, for a reschedule. */
function openParts(ctx: Ctx, c: ContractRow) {
  return slotPositions(ctx.db, c)
    .filter((s) => s.outstandingKes > 0)
    .map((s) => ({
      id: s.id,
      principalKes: s.principalKes - s.paidPrincipalKes,
      chargeKes: s.chargeKes - s.paidChargeKes,
    }));
}

export function createRescheduleRequest(
  ctx: Ctx,
  input: { contractId: number; newPayments: number; note: string },
): number {
  assertContract(ctx, input.contractId);
  return tx(ctx.db, () => {
    const c = loadContract(ctx.db, input.contractId);
    if (c.status !== 'active')
      throw conflict('A schedule can only be changed on an active contract.', 'not_active');
    const plan = planReschedule(openParts(ctx, c), input.newPayments, MAX_PAYMENTS);
    if (typeof plan === 'string') throw unprocessable(plan, 'newPayments');
    if (
      get(
        ctx.db,
        `SELECT id FROM requests WHERE contract_id = ? AND kind = 'reschedule' AND status = 'pending'`,
        c.id,
      )
    )
      throw conflict('A schedule change is already waiting for a decision.', 'request_pending');
    const id = insert(
      ctx.db,
      `INSERT INTO requests (contract_id, kind, new_payments, note, created_by, created_at) VALUES (?,?,?,?,?,?)`,
      c.id,
      'reschedule',
      input.newPayments,
      input.note,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'request.create', 'request', id, {
      contractId: c.id,
      kind: 'reschedule',
      newPayments: input.newPayments,
    });
    return id;
  });
}

export interface Decision {
  id: number;
  approve: boolean;
  note: string;
}

export interface DecisionResult {
  status: 'approved' | 'rejected';
  version?: number;
  /** For approved off-days: the scheduled end date after the change. */
  scheduledEnd?: string;
}

function nextVersion(ctx: Ctx, contractId: number): number {
  return (
    (get<{ n: number | null }>(
      ctx.db,
      'SELECT MAX(version) AS n FROM contract_versions WHERE contract_id = ?',
      contractId,
    )?.n ?? 0) + 1
  );
}

/**
 * A different person from the one who raised the request decides it. Off-days: an agent or a manager, and a manager
 * (with a reason) when the monthly allowance would be passed. A reschedule: a manager. The decision is recorded in
 * `approvals`, whose own constraint refuses an approver who is the proposer.
 */
export function decideRequest(ctx: Ctx, d: Decision): DecisionResult {
  return tx(ctx.db, () => {
    const req = get<RequestRow>(ctx.db, 'SELECT * FROM requests WHERE id = ?', d.id);
    if (!req) throw notFound('We could not find that request.');
    if (req.status !== 'pending')
      throw conflict('That request has already been decided.', 'already_decided');
    const perm = req.kind === 'off_days' ? 'offday.decide' : 'reschedule.decide';
    if (!can(ctx.actor.role, perm))
      throw forbidden(`Your role (${ctx.actor.role}) cannot decide this.`);
    if (req.created_by === ctx.actor.id)
      throw forbidden('A different person must decide a request from you. Ask a colleague.');
    const c = loadContract(ctx.db, req.contract_id);
    const today = nairobiDate(ctx.now());
    const record = (decision: 'approve' | 'reject') => {
      run(
        ctx.db,
        `UPDATE requests SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = 'pending'`,
        decision === 'approve' ? 'approved' : 'rejected',
        ctx.actor.id,
        ctx.now(),
        d.note,
        d.id,
      );
      insert(
        ctx.db,
        `INSERT INTO approvals (subject_type, subject_id, action, proposed_by, decided_by, decision, note, at)
         VALUES (?,?,?,?,?,?,?,?)`,
        'request',
        d.id,
        req.kind,
        req.created_by ?? 0,
        ctx.actor.id ?? 0,
        decision,
        d.note,
        ctx.now(),
      );
      audit(ctx, decision === 'approve' ? 'request.approve' : 'request.reject', 'request', d.id, {
        contractId: c.id,
        kind: req.kind,
      });
    };
    if (!d.approve) {
      record('reject');
      return { status: 'rejected' };
    }
    if (c.status !== 'active')
      throw conflict(
        'That contract is no longer active, so the request cannot be approved.',
        'not_active',
      );

    if (req.kind === 'off_days') {
      const dates = effectiveDatesFor(
        c,
        offDaySet(ctx.db, c.id),
        (req.from_date as string) < today ? today : (req.from_date as string),
        req.to_date as string,
      );
      if (dates.length === 0)
        throw conflict(
          'The days in this request have passed or are already off. Reject it and ask the rider to report again.',
          'dates_passed',
        );
      if (overAllowance(ctx, c, dates)) {
        if (ctx.actor.role !== 'manager')
          throw forbidden(
            `This passes the ${c.off_days_per_month} off-days a month the contract allows. Only a manager can approve it, with a reason.`,
          );
        if (d.note.length < 5)
          throw unprocessable('Give the reason for going over the allowance.', 'note');
      }
      const versionNo = nextVersion(ctx, c.id);
      insert(
        ctx.db,
        `INSERT INTO contract_versions (contract_id, version, kind, reason, request_id, approved_by, created_at) VALUES (?,?,?,?,?,?,?)`,
        c.id,
        versionNo,
        'off_days',
        `${dates.length} off-day${dates.length === 1 ? '' : 's'}: ${req.reason}`,
        req.id,
        ctx.actor.id,
        ctx.now(),
      );
      for (const date of dates)
        insert(
          ctx.db,
          'INSERT INTO off_days (contract_id, date, request_id, approved_by, created_at) VALUES (?,?,?,?,?)',
          c.id,
          date,
          req.id,
          ctx.actor.id,
          ctx.now(),
        );
      record('approve');
      const slots = slotPositions(ctx.db, c);
      const end = slots
        .filter((s) => s.closedKes === 0)
        .reduce((m, s) => (s.dueDate > m ? s.dueDate : m), c.agreement_date);
      return { status: 'approved', version: versionNo, scheduledEnd: end };
    }

    // reschedule
    const open = openParts(ctx, c);
    const plan = planReschedule(open, req.new_payments as number, MAX_PAYMENTS);
    if (typeof plan === 'string')
      throw conflict(
        `${plan} The balance has changed since this was asked. Reject it and ask again.`,
        'plan_changed',
      );
    const versionNo = nextVersion(ctx, c.id);
    const versionId = insert(
      ctx.db,
      `INSERT INTO contract_versions (contract_id, version, kind, reason, request_id, approved_by, created_at) VALUES (?,?,?,?,?,?,?)`,
      c.id,
      versionNo,
      'reschedule',
      `Spread over ${req.new_payments} payments`,
      req.id,
      ctx.actor.id,
      ctx.now(),
    );
    for (const o of open)
      insert(
        ctx.db,
        'INSERT INTO slot_closures (slot_id, version_id, principal_kes, charge_kes, created_at) VALUES (?,?,?,?,?)',
        o.id,
        versionId,
        o.principalKes,
        o.chargeKes,
        ctx.now(),
      );
    const maxSeq = (
      get<{ n: number }>(
        ctx.db,
        'SELECT MAX(seq) AS n FROM schedule_days WHERE contract_id = ?',
        c.id,
      ) as { n: number }
    ).n;
    const startPos = positionsThrough(dateRuleOf(c), offDaySet(ctx.db, c.id), today);
    plan.lines.forEach((l, i) =>
      insert(
        ctx.db,
        `INSERT INTO schedule_days (contract_id, seq, version_id, pos, kind, principal_kes, charge_kes, amount_kes)
         VALUES (?,?,?,?,?,?,?,?)`,
        c.id,
        maxSeq + 1 + i,
        versionId,
        startPos + 1 + i,
        'instalment',
        l.principalKes,
        l.chargeKes,
        l.amountKes,
      ),
    );
    record('approve');
    return { status: 'approved', version: versionNo };
  });
}

export function listRequests(ctx: Ctx, contractId?: number): RequestRow[] {
  if (contractId !== undefined) assertContract(ctx, contractId);
  const scope = ctx.actor.role === 'rider' ? ctx.actor.riderId : null;
  return all<RequestRow>(
    ctx.db,
    `SELECT r.* FROM requests r JOIN contracts c ON c.id = r.contract_id
      WHERE (? IS NULL OR r.contract_id = ?) AND (? IS NULL OR c.rider_id = ?)
      ORDER BY (r.status = 'pending') DESC, r.id DESC LIMIT 100`,
    contractId ?? null,
    contractId ?? null,
    scope,
    scope,
  );
}

/** How many days a run would move and whether it passes the allowance, for the form to show before anyone asks. */
export function previewOffDays(
  ctx: Ctx,
  contractId: number,
  from: string,
  to: string,
): { days: number; overAllowance: boolean; allowedPerMonth: number; usedThisMonth: number } {
  assertContract(ctx, contractId);
  const c = loadContract(ctx.db, contractId);
  if (!isDate(from) || !isDate(to) || to < from || daysBetween(from, to) + 1 > MAX_OFF_RUN_DAYS)
    throw unprocessable('Choose a first and last day, at most 14 days apart.', 'from');
  const dates = effectiveDatesFor(c, offDaySet(ctx.db, c.id), from, to);
  const used = offDaysByMonth(ctx, c.id).get(periodOf(from)) ?? 0;
  return {
    days: dates.length,
    overAllowance: overAllowance(ctx, c, dates),
    allowedPerMonth: c.off_days_per_month,
    usedThisMonth: used,
  };
}
