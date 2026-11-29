import { ACCOUNTS } from '../../shared/accounts.ts';
import {
  MIN_DAYS_LATE_TO_OPEN,
  OUTCOMES,
  approverAllowed,
  nextStage,
  noticeText,
  type Outcome,
  type Stage,
} from '../../shared/defaults.ts';
import { formatKes } from '../../shared/money.ts';
import { can } from '../../shared/permissions.ts';
import { formatDate, nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import {
  bikeLabel,
  creditBalance,
  currentBike,
  feePositions,
  loadContract,
  oldestDaysLate,
  refreshStatus,
  slotPositions,
  totalsOf,
  type ContractRow,
} from './contracts.ts';
import { post } from './journal.ts';
import { assertContract } from './scope.ts';

export interface CaseRow {
  id: number;
  contract_id: number;
  stage: Stage;
  status: 'open' | 'closed';
  opened_by: number | null;
  opened_at: number;
  pending_stage: Stage | null;
  pending_outcome: Outcome | null;
  pending_by: number | null;
  pending_note: string;
  outcome: Outcome | null;
  closed_at: number | null;
}

export interface CaseEventView {
  id: number;
  at: number;
  kind: string;
  stage: Stage;
  by: string;
  note: string;
  notice: string[];
}

export interface CaseView {
  id: number;
  contractId: number;
  code: string;
  riderName: string;
  stage: Stage;
  status: 'open' | 'closed';
  outcome: Outcome | null;
  openedAt: number;
  /** A proposal waiting for a second person. The proposer cannot approve it. */
  pending: {
    toStage: Stage | null;
    outcome: Outcome | null;
    by: string;
    byId: number;
    note: string;
  } | null;
  events: CaseEventView[];
}

const userName = (db: Db, id: number | null): string =>
  id === null
    ? 'System'
    : (get<{ name: string }>(db, 'SELECT name FROM users WHERE id = ?', id)?.name ?? 'Unknown');

function factsFor(ctx: Ctx, c: ContractRow, stage: Stage) {
  const today = nairobiDate(ctx.now());
  const slots = slotPositions(ctx.db, c);
  const totals = totalsOf(c, slots, feePositions(ctx.db, c.id), creditBalance(ctx.db, c.id));
  const rider = get<{ name: string }>(ctx.db, 'SELECT name FROM riders WHERE id = ?', c.rider_id);
  const fin = get<{ name: string }>(ctx.db, 'SELECT name FROM financiers WHERE id = 1');
  return noticeText(stage, {
    riderName: rider?.name ?? 'Rider',
    contractCode: c.code,
    bikeLabel: bikeLabel(currentBike(ctx.db, c.id)),
    outstandingKes: formatKes(totals.outstandingKes),
    daysLate: oldestDaysLate(slots, today),
    financier: fin?.name ?? 'The financier',
    date: formatDate(today),
  }).join('\n');
}

const event = (
  ctx: Ctx,
  caseId: number,
  kind: 'opened' | 'proposed' | 'approved' | 'rejected' | 'decision_proposed' | 'decided',
  stage: Stage,
  note: string,
  notice = '',
) =>
  insert(
    ctx.db,
    'INSERT INTO default_events (case_id, at, kind, stage, by_user, note, notice) VALUES (?,?,?,?,?,?,?)',
    caseId,
    ctx.now(),
    kind,
    stage,
    ctx.actor.id,
    note,
    notice,
  );

/** Open a case on a contract whose oldest unpaid payment is far enough behind. It starts at the reminder stage. */
export function openCase(ctx: Ctx, contractId: number, note: string): number {
  assertContract(ctx, contractId);
  return tx(ctx.db, () => {
    const c = loadContract(ctx.db, contractId);
    if (c.status !== 'active')
      throw conflict('A default case can only be opened on an active contract.', 'not_active');
    const late = oldestDaysLate(slotPositions(ctx.db, c), nairobiDate(ctx.now()));
    if (late < MIN_DAYS_LATE_TO_OPEN)
      throw conflict(
        `A case opens only when the oldest unpaid payment is ${MIN_DAYS_LATE_TO_OPEN} or more days late. This one is ${late}.`,
        'not_late_enough',
      );
    if (
      get(
        ctx.db,
        `SELECT id FROM default_cases WHERE contract_id = ? AND status = 'open'`,
        contractId,
      )
    )
      throw conflict('A case is already open on this contract.', 'case_open');
    const id = insert(
      ctx.db,
      `INSERT INTO default_cases (contract_id, stage, opened_by, opened_at) VALUES (?,?,?,?)`,
      contractId,
      'reminder',
      ctx.actor.id,
      ctx.now(),
    );
    event(ctx, id, 'opened', 'reminder', note, factsFor(ctx, c, 'reminder'));
    audit(ctx, 'default.open', 'default_case', id, { contractId, daysLate: late });
    return id;
  });
}

function loadCase(ctx: Ctx, id: number): CaseRow {
  const row = get<CaseRow>(ctx.db, 'SELECT * FROM default_cases WHERE id = ?', id);
  if (!row) throw notFound('We could not find that case.');
  assertContract(ctx, row.contract_id);
  return row;
}

/**
 * Propose the next step. Moving to the notice or committee stage is proposed by an agent or a manager; recording the
 * decision is proposed by a manager. Nothing moves until a different manager approves.
 */
export function propose(
  ctx: Ctx,
  caseId: number,
  input: { outcome?: Outcome; note: string },
): void {
  tx(ctx.db, () => {
    const cs = loadCase(ctx, caseId);
    if (cs.status !== 'open') throw conflict('That case is closed.', 'case_closed');
    if (cs.pending_by !== null)
      throw conflict(
        'A step is already waiting for a second person to approve it.',
        'already_pending',
      );
    const next = nextStage(cs.stage);
    if (next === null) {
      if (ctx.actor.role !== 'manager') throw forbidden('Only a manager can propose the decision.');
      if (!input.outcome || !(OUTCOMES as readonly string[]).includes(input.outcome))
        throw unprocessable('Choose the decision to propose.', 'outcome');
      if (input.note.length < 10)
        throw unprocessable('Write the reasons for the decision, at least a sentence.', 'note');
      run(
        ctx.db,
        'UPDATE default_cases SET pending_outcome = ?, pending_by = ?, pending_note = ? WHERE id = ?',
        input.outcome,
        ctx.actor.id,
        input.note,
        caseId,
      );
      event(ctx, caseId, 'decision_proposed', cs.stage, `${input.outcome}: ${input.note}`);
      audit(ctx, 'default.propose_decision', 'default_case', caseId, { outcome: input.outcome });
      return;
    }
    run(
      ctx.db,
      'UPDATE default_cases SET pending_stage = ?, pending_by = ?, pending_note = ? WHERE id = ?',
      next,
      ctx.actor.id,
      input.note,
      caseId,
    );
    event(ctx, caseId, 'proposed', cs.stage, input.note);
    audit(ctx, 'default.propose', 'default_case', caseId, { from: cs.stage, to: next });
  });
}

/** A manager other than the proposer approves or rejects the waiting step. Only an approval moves the case. */
export function decide(ctx: Ctx, caseId: number, approve: boolean, note: string): void {
  tx(ctx.db, () => {
    const cs = loadCase(ctx, caseId);
    if (!can(ctx.actor.role, 'default.approve'))
      throw forbidden('Only a manager can approve a step.');
    if (cs.status !== 'open') throw conflict('That case is closed.', 'case_closed');
    if (cs.pending_by === null)
      throw conflict('Nothing is waiting for approval.', 'nothing_pending');
    if (!approverAllowed(cs.pending_by, ctx.actor.id))
      throw forbidden(
        'A second person must approve this. The person who proposed it cannot approve it.',
      );
    const c = loadContract(ctx.db, cs.contract_id);
    const isDecision = cs.pending_outcome !== null;
    const action = isDecision ? `decision:${cs.pending_outcome}` : `stage:${cs.pending_stage}`;
    insert(
      ctx.db,
      `INSERT INTO approvals (subject_type, subject_id, action, proposed_by, decided_by, decision, note, at)
       VALUES (?,?,?,?,?,?,?,?)`,
      'default_case',
      caseId,
      action,
      cs.pending_by,
      ctx.actor.id ?? 0,
      approve ? 'approve' : 'reject',
      note,
      ctx.now(),
    );
    if (!approve) {
      run(
        ctx.db,
        'UPDATE default_cases SET pending_stage = NULL, pending_outcome = NULL, pending_by = NULL, pending_note = ? WHERE id = ?',
        '',
        caseId,
      );
      event(ctx, caseId, 'rejected', cs.stage, note);
      audit(ctx, 'default.reject', 'default_case', caseId, { action });
      return;
    }
    if (!isDecision) {
      const to = cs.pending_stage as Stage;
      run(
        ctx.db,
        'UPDATE default_cases SET stage = ?, pending_stage = NULL, pending_by = NULL, pending_note = ? WHERE id = ?',
        to,
        '',
        caseId,
      );
      event(ctx, caseId, 'approved', to, note, factsFor(ctx, c, to));
      audit(ctx, 'default.approve', 'default_case', caseId, { to });
      return;
    }
    const outcome = cs.pending_outcome as Outcome;
    run(
      ctx.db,
      `UPDATE default_cases SET status = 'closed', outcome = ?, closed_at = ?, pending_outcome = NULL, pending_by = NULL, pending_note = ? WHERE id = ?`,
      outcome,
      ctx.now(),
      '',
      caseId,
    );
    if (outcome === 'treat_as_defaulted')
      markDefaulted(ctx, c, `Committee decision, case ${caseId}`);
    event(ctx, caseId, 'decided', 'decision', `${outcome}: ${note}`, factsFor(ctx, c, 'decision'));
    audit(ctx, 'default.decide', 'default_case', caseId, { outcome });
  });
}

/** The balance moves to the defaulted account and late fees stop. Nothing is recovered, locked or tracked. */
function markDefaulted(ctx: Ctx, c: ContractRow, reason: string): void {
  const totals = totalsOf(c, slotPositions(ctx.db, c), feePositions(ctx.db, c.id), 0);
  run(
    ctx.db,
    `UPDATE contracts SET status = 'defaulted', status_reason = ?, status_at = ? WHERE id = ? AND status = 'active'`,
    reason,
    ctx.now(),
    c.id,
  );
  if (totals.outstandingKes > 0)
    post(ctx, {
      kind: 'defaulted',
      refType: 'contract',
      refId: c.id,
      memo: `Contract ${c.code} treated as defaulted`,
      lines: [
        { account: ACCOUNTS.defaulted, side: 'D', amount: totals.outstandingKes, contractId: c.id },
        {
          account: ACCOUNTS.receivable,
          side: 'C',
          amount: totals.outstandingKes,
          contractId: c.id,
        },
      ],
    });
  refreshStatus(ctx, c.id);
}

export function caseOf(ctx: Ctx, contractId: number): CaseView | null {
  assertContract(ctx, contractId);
  const row = get<CaseRow>(
    ctx.db,
    'SELECT * FROM default_cases WHERE contract_id = ? ORDER BY id DESC LIMIT 1',
    contractId,
  );
  return row ? viewOf(ctx.db, row) : null;
}

export function openCases(ctx: Ctx): CaseView[] {
  return all<CaseRow>(ctx.db, `SELECT * FROM default_cases WHERE status = 'open' ORDER BY id`).map(
    (r) => viewOf(ctx.db, r),
  );
}

function viewOf(db: Db, row: CaseRow): CaseView {
  const c = get<{ code: string; name: string }>(
    db,
    'SELECT c.code, r.name FROM contracts c JOIN riders r ON r.id = c.rider_id WHERE c.id = ?',
    row.contract_id,
  ) as { code: string; name: string };
  const events = all<{
    id: number;
    at: number;
    kind: string;
    stage: Stage;
    by_user: number | null;
    note: string;
    notice: string;
  }>(db, 'SELECT * FROM default_events WHERE case_id = ? ORDER BY id', row.id);
  return {
    id: row.id,
    contractId: row.contract_id,
    code: c.code,
    riderName: c.name,
    stage: row.stage,
    status: row.status,
    outcome: row.outcome,
    openedAt: row.opened_at,
    pending:
      row.pending_by === null
        ? null
        : {
            toStage: row.pending_stage,
            outcome: row.pending_outcome,
            by: userName(db, row.pending_by),
            byId: row.pending_by,
            note: row.pending_note,
          },
    events: events.map((e) => ({
      id: e.id,
      at: e.at,
      kind: e.kind,
      stage: e.stage,
      by: userName(db, e.by_user),
      note: e.note,
      notice: e.notice ? e.notice.split('\n') : [],
    })),
  };
}
