import { DAY_MS, isDate, nairobiDate, startOfNairobiDay } from '../../shared/time.ts';
import { daysLate } from '../../shared/risk.ts';
import { all, get, insert, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import {
  bikeLabel,
  currentBike,
  feePositions,
  loadContract,
  oldestDaysLate,
  slotPositions,
  totalsOf,
  creditBalance,
  type ContractRow,
} from './contracts.ts';
import { assertContract } from './scope.ts';

export const CHANNELS = ['call', 'visit', 'message'] as const;
export const OUTCOMES = ['reached', 'no_answer', 'promised', 'refused', 'other'] as const;
export type Channel = (typeof CHANNELS)[number];
export type ContactOutcome = (typeof OUTCOMES)[number];

export interface ContactView {
  id: number;
  at: number;
  channel: Channel;
  outcome: ContactOutcome;
  note: string;
  by: string;
}

export interface PromiseView {
  id: number;
  promisedOn: string;
  amountKes: number;
  note: string;
  madeAt: number;
  by: string;
  /** Derived from the payments that followed, never typed. A promise is a record, not money. */
  status: 'open' | 'kept' | 'broken';
  paidSinceKes: number;
}

export function recordContact(
  ctx: Ctx,
  input: { contractId: number; channel: Channel; outcome: ContactOutcome; note: string },
): number {
  assertContract(ctx, input.contractId);
  return tx(ctx.db, () => {
    loadContract(ctx.db, input.contractId);
    const id = insert(
      ctx.db,
      'INSERT INTO contacts (contract_id, channel, outcome, note, made_by, at) VALUES (?,?,?,?,?,?)',
      input.contractId,
      input.channel,
      input.outcome,
      input.note,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'contact.record', 'contract', input.contractId, {
      channel: input.channel,
      outcome: input.outcome,
    });
    return id;
  });
}

export function recordPromise(
  ctx: Ctx,
  input: { contractId: number; promisedOn: string; amountKes: number; note: string },
): number {
  assertContract(ctx, input.contractId);
  return tx(ctx.db, () => {
    const c = loadContract(ctx.db, input.contractId);
    if (c.status !== 'active' && c.status !== 'defaulted')
      throw conflict('A promise can only be recorded on a live contract.', 'not_active');
    const today = nairobiDate(ctx.now());
    if (!isDate(input.promisedOn) || input.promisedOn < today)
      throw unprocessable('Choose a day that is today or later.', 'promisedOn');
    const id = insert(
      ctx.db,
      'INSERT INTO promises (contract_id, promised_on, amount_kes, note, made_by, created_at) VALUES (?,?,?,?,?,?)',
      c.id,
      input.promisedOn,
      input.amountKes,
      input.note,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'promise.record', 'contract', c.id, {
      promisedOn: input.promisedOn,
      amountKes: input.amountKes,
    });
    return id;
  });
}

const userName = (db: Db, id: number | null): string =>
  id === null
    ? 'System'
    : (get<{ name: string }>(db, 'SELECT name FROM users WHERE id = ?', id)?.name ?? 'Unknown');

export function contactsOf(db: Db, contractId: number, limit = 20): ContactView[] {
  return all<{
    id: number;
    at: number;
    channel: Channel;
    outcome: ContactOutcome;
    note: string;
    made_by: number | null;
  }>(
    db,
    'SELECT id, at, channel, outcome, note, made_by FROM contacts WHERE contract_id = ? ORDER BY id DESC LIMIT ?',
    contractId,
    limit,
  ).map((r) => ({
    id: r.id,
    at: r.at,
    channel: r.channel,
    outcome: r.outcome,
    note: r.note,
    by: userName(db, r.made_by),
  }));
}

export function promisesOf(db: Db, contractId: number, today: string, limit = 10): PromiseView[] {
  return all<{
    id: number;
    promised_on: string;
    amount_kes: number;
    note: string;
    created_at: number;
    made_by: number | null;
  }>(
    db,
    'SELECT id, promised_on, amount_kes, note, created_at, made_by FROM promises WHERE contract_id = ? ORDER BY id DESC LIMIT ?',
    contractId,
    limit,
  ).map((p) => {
    const paid = (
      get<{ s: number }>(
        db,
        `SELECT COALESCE(SUM(amount_kes),0) AS s FROM payments
          WHERE contract_id = ? AND is_test = 0 AND received_at >= ? AND received_at < ?`,
        contractId,
        p.created_at,
        startOfNairobiDay(p.promised_on) + DAY_MS,
      ) as { s: number }
    ).s;
    return {
      id: p.id,
      promisedOn: p.promised_on,
      amountKes: p.amount_kes,
      note: p.note,
      madeAt: p.created_at,
      by: userName(db, p.made_by),
      paidSinceKes: paid,
      status: paid >= p.amount_kes ? 'kept' : p.promised_on < today ? 'broken' : 'open',
    };
  });
}

export interface CallListRow {
  contractId: number;
  code: string;
  riderName: string;
  bike: string;
  status: ContractRow['status'];
  daysLate: number;
  overdueKes: number;
  outstandingKes: number;
  lastContact: ContactView | null;
  promise: PromiseView | null;
}

/** Contracts that are behind, worst first, with the last contact and the latest promise. The agent's day. */
export function callList(ctx: Ctx): CallListRow[] {
  const today = nairobiDate(ctx.now());
  const rows: CallListRow[] = [];
  for (const c of all<ContractRow & { rider_name: string }>(
    ctx.db,
    `SELECT c.*, r.name AS rider_name FROM contracts c JOIN riders r ON r.id = c.rider_id
      WHERE c.status IN ('active','defaulted') ORDER BY c.id`,
  )) {
    const slots = slotPositions(ctx.db, c);
    const late = oldestDaysLate(slots, today);
    if (late <= 0) continue;
    const fees = feePositions(ctx.db, c.id);
    const totals = totalsOf(c, slots, fees, creditBalance(ctx.db, c.id));
    rows.push({
      contractId: c.id,
      code: c.code,
      riderName: c.rider_name,
      bike: bikeLabel(currentBike(ctx.db, c.id)),
      status: c.status,
      daysLate: late,
      overdueKes:
        slots
          .filter((s) => s.outstandingKes > 0 && daysLate(s.dueDate, today) > 0)
          .reduce((a, s) => a + s.outstandingKes, 0) +
        fees.reduce((a, f) => a + f.outstandingKes, 0),
      outstandingKes: totals.outstandingKes,
      lastContact: contactsOf(ctx.db, c.id, 1)[0] ?? null,
      promise: promisesOf(ctx.db, c.id, today, 1)[0] ?? null,
    });
  }
  return rows.sort((a, b) => b.daysLate - a.daysLate || a.code.localeCompare(b.code));
}
