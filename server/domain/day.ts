import { ACCOUNTS } from '../../shared/accounts.ts';
import { PAPER_KINDS, PAPER_LABEL, REMINDER_DAYS, paperStatus } from '../../shared/compliance.ts';
import { assessmentDate, feeFor, isMissed } from '../../shared/lateFee.ts';
import { DEFAULT_REMINDER, renderReminder, type ReminderKind } from '../../shared/reminders.ts';
import { daysLate } from '../../shared/risk.ts';
import {
  daysBetween,
  formatDate,
  nairobiDate,
  periodOf,
  startOfNairobiDay,
} from '../../shared/time.ts';
import { all, get, insert, tx } from '../db/core.ts';
import { audit } from './audit.ts';
import {
  currentBike,
  bikeLabel,
  feePositions,
  progressOf,
  receivableAccount,
  ruleOf,
  slotPositions,
  type ContractRow,
} from './contracts.ts';
import type { Ctx } from './context.ts';
import { post } from './journal.ts';

export interface DayResult {
  date: string;
  alreadyRun: boolean;
  feesAssessed: number;
  feesTotalKes: number;
  remindersDrafted: number;
  flagsRaised: number;
}

const DUE_SOON_DAYS = 2;

export function reminderTemplate(ctx: Ctx, kind: ReminderKind): string {
  return (
    get<{ value: string }>(ctx.db, 'SELECT value FROM settings WHERE key = ?', `reminder_${kind}`)
      ?.value ?? DEFAULT_REMINDER[kind]
  );
}

/** What was still owed on a payment slot at an instant: allocations made before it. */
function outstandingAt(ctx: Ctx, slotId: number, amountKes: number, cutoffMs: number): number {
  const paid = get<{ s: number }>(
    ctx.db,
    'SELECT COALESCE(SUM(amount_kes),0) AS s FROM allocations WHERE slot_id = ? AND created_at < ?',
    slotId,
    cutoffMs,
  ) as { s: number };
  const closed = get<{ s: number }>(
    ctx.db,
    'SELECT COALESCE(SUM(principal_kes + charge_kes),0) AS s FROM slot_closures WHERE slot_id = ? AND created_at < ?',
    slotId,
    cutoffMs,
  ) as { s: number };
  return amountKes - paid.s - closed.s;
}

/**
 * The day-end job. Idempotent per Nairobi date: a second call the same day does nothing. It
 * (1) charges a late fee on every payment that was unpaid at 00:00 Nairobi after its last grace day, once per
 *     payment, in due-date order, within the flat amount, the monthly cap and the total cap;
 * (2) raises an exception for a bike whose insurance has lapsed (once per lapsed date);
 * (3) drafts the "would be sent" reminders.
 * The fee depends on the position at the cut-off, not on when the job runs, so a late run charges the same.
 */
export function runDay(ctx: Ctx): DayResult {
  return tx(ctx.db, () => {
    const today = nairobiDate(ctx.now());
    if (get(ctx.db, 'SELECT date FROM days WHERE date = ?', today))
      return {
        date: today,
        alreadyRun: true,
        feesAssessed: 0,
        feesTotalKes: 0,
        remindersDrafted: 0,
        flagsRaised: 0,
      };
    let feesAssessed = 0;
    let feesTotalKes = 0;
    const contracts = all<ContractRow>(
      ctx.db,
      `SELECT * FROM contracts WHERE status IN ('active','defaulted') ORDER BY id`,
    );

    for (const c of contracts.filter((x) => x.status === 'active')) {
      const rule = ruleOf(c);
      if (rule.flatKes <= 0) continue;
      const fees = feePositions(ctx.db, c.id);
      const have = new Set(fees.map((f) => f.slotId));
      let total = fees.reduce((s, f) => s + f.amountKes, 0);
      const byMonth = new Map<string, number>();
      for (const f of fees)
        byMonth.set(
          periodOf(f.assessedOn),
          (byMonth.get(periodOf(f.assessedOn)) ?? 0) + f.amountKes,
        );
      const due = slotPositions(ctx.db, c)
        .filter(
          (s) =>
            s.kind === 'instalment' &&
            s.closedKes === 0 &&
            !have.has(s.id) &&
            isMissed(s.dueDate, rule.graceDays, today),
        )
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.seq - b.seq);
      for (const s of due) {
        const assessedOn = assessmentDate(s.dueDate, rule.graceDays);
        if (outstandingAt(ctx, s.id, s.amountKes, startOfNairobiDay(assessedOn)) <= 0) continue;
        const month = periodOf(assessedOn);
        const fee = feeFor(rule, byMonth.get(month) ?? 0, total);
        if (fee <= 0) continue;
        const feeId = insert(
          ctx.db,
          'INSERT INTO fees (contract_id, slot_id, amount_kes, assessed_on, created_at) VALUES (?,?,?,?,?)',
          c.id,
          s.id,
          fee,
          assessedOn,
          ctx.now(),
        );
        post(ctx, {
          kind: 'late_fee',
          refType: 'fee',
          refId: feeId,
          memo: `Late fee on ${c.code}, payment ${s.seq}`,
          lines: [
            { account: receivableAccount(c), side: 'D', amount: fee, contractId: c.id },
            { account: ACCOUNTS.lateFees, side: 'C', amount: fee, contractId: c.id },
          ],
        });
        audit(ctx, 'fee.assess', 'fee', feeId, {
          contractId: c.id,
          payment: s.seq,
          amountKes: fee,
          assessedOn,
        });
        byMonth.set(month, (byMonth.get(month) ?? 0) + fee);
        total += fee;
        feesAssessed += 1;
        feesTotalKes += fee;
      }
    }

    const flagsRaised = raiseInsuranceFlags(ctx, contracts, today);
    const remindersDrafted = draftReminders(ctx, contracts, today);
    insert(
      ctx.db,
      `INSERT INTO days (date, ran_at, fees_count, fees_total_kes, reminders_count, flags_count) VALUES (?,?,?,?,?,?)`,
      today,
      ctx.now(),
      feesAssessed,
      feesTotalKes,
      remindersDrafted,
      flagsRaised,
    );
    audit(ctx, 'day.run', 'day', today, {
      feesAssessed,
      feesTotalKes,
      remindersDrafted,
      flagsRaised,
    });
    return {
      date: today,
      alreadyRun: false,
      feesAssessed,
      feesTotalKes,
      remindersDrafted,
      flagsRaised,
    };
  });
}

interface PaperRow {
  kind: (typeof PAPER_KINDS)[number];
  expires_on: string;
}

/** The newest recorded date of each paper of a bike. */
export function latestPapers(ctx: Ctx, bikeId: number): PaperRow[] {
  return all<PaperRow>(
    ctx.db,
    `SELECT kind, expires_on FROM compliance_dates c WHERE bike_id = ? AND id = (
       SELECT MAX(id) FROM compliance_dates WHERE bike_id = c.bike_id AND kind = c.kind)`,
    bikeId,
  );
}

function raiseInsuranceFlags(ctx: Ctx, contracts: ContractRow[], today: string): number {
  let n = 0;
  for (const c of contracts) {
    const bike = currentBike(ctx.db, c.id);
    const ins = latestPapers(ctx, bike.bikeId).find((p) => p.kind === 'insurance');
    if (!ins || paperStatus(ins.expires_on, today).state !== 'lapsed') continue;
    const ref = `ins:${bike.bikeId}:${ins.expires_on}`;
    if (get(ctx.db, 'SELECT id FROM exceptions WHERE source_ref = ?', ref)) continue;
    insert(
      ctx.db,
      `INSERT INTO exceptions (kind, contract_id, source_ref, amount_kes, raised_at, details) VALUES (?,?,?,?,?,?)`,
      'insurance_lapsed',
      c.id,
      ref,
      0,
      ctx.now(),
      `Insurance for ${bikeLabel(bike)} on ${c.code} ran out on ${formatDate(ins.expires_on)}. An officer should speak to the rider and record the new date.`,
    );
    audit(ctx, 'exception.insurance_lapsed', 'contract', c.id, {
      bikeId: bike.bikeId,
      expiresOn: ins.expires_on,
    });
    n += 1;
  }
  return n;
}

/** Drafts only. Nothing is ever sent. */
function draftReminders(ctx: Ctx, contracts: ContractRow[], today: string): number {
  let count = 0;
  const draft = (c: ContractRow, kind: ReminderKind, subject: string, body: string) => {
    const r = ctx.db
      .prepare(
        'INSERT OR IGNORE INTO reminders (contract_id, kind, subject, drafted_on, body) VALUES (?,?,?,?,?)',
      )
      .run(c.id, kind, subject, today, body);
    if (Number(r.changes) > 0) count += 1;
  };
  for (const c of contracts.filter((x) => x.status === 'active')) {
    const rider = get<{ name: string }>(ctx.db, 'SELECT name FROM riders WHERE id = ?', c.rider_id);
    const first = rider?.name.split(' ')[0] ?? 'Rider';
    const bike = currentBike(ctx.db, c.id);
    const slots = slotPositions(ctx.db, c);
    const open = slots.filter((s) => s.outstandingKes > 0);
    const overdue = open
      .filter((s) => s.dueDate < today)
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    const progress = progressOf(ctx.db, c, slots, today);
    const oldest = overdue[0];
    if (oldest)
      draft(
        c,
        'overdue',
        `slot:${oldest.id}`,
        renderReminder(reminderTemplate(ctx, 'overdue'), {
          name: first,
          amount: overdue.reduce((s, x) => s + x.outstandingKes, 0).toLocaleString('en-KE'),
          bike: bike.modelName,
          contract: c.code,
          due: formatDate(oldest.dueDate),
          days: String(daysLate(oldest.dueDate, today)),
        }),
      );
    for (const s of open.filter(
      (x) => x.dueDate >= today && daysBetween(today, x.dueDate) <= DUE_SOON_DAYS,
    ))
      draft(
        c,
        'due_soon',
        `slot:${s.id}`,
        renderReminder(reminderTemplate(ctx, 'due_soon'), {
          name: first,
          amount: s.outstandingKes.toLocaleString('en-KE'),
          bike: bike.modelName,
          due: formatDate(s.dueDate),
          daysToOwn: String(progress.daysToOwn),
        }),
      );
    for (const p of latestPapers(ctx, bike.bikeId)) {
      const st = paperStatus(p.expires_on, today);
      const values = {
        name: first,
        paper: PAPER_LABEL[p.kind].toLowerCase(),
        bike: bikeLabel(bike),
        due: formatDate(p.expires_on),
      };
      if (st.state === 'lapsed')
        draft(
          c,
          'papers_lapsed',
          `${p.kind}:${p.expires_on}`,
          renderReminder(reminderTemplate(ctx, 'papers_lapsed'), values),
        );
      else if ((REMINDER_DAYS as readonly number[]).includes(st.daysLeft))
        draft(
          c,
          'papers_expiring',
          `${p.kind}:${p.expires_on}:${st.daysLeft}`,
          renderReminder(reminderTemplate(ctx, 'papers_expiring'), values),
        );
    }
  }
  return count;
}
