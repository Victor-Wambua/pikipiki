import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { verifyBooks } from '../server/domain/books.ts';
import { advanceDemoClock, createDemoClock } from '../server/domain/clock.ts';
import { feePositions } from '../server/domain/contracts.ts';
import { runDay } from '../server/domain/day.ts';
import { recordPayment } from '../server/domain/ledger.ts';
import { listReminders } from '../server/domain/reports.ts';
import { all } from '../server/db/core.ts';
import { addDays, nairobiDate, periodOf } from '../shared/time.ts';
import { makeContract, openTestDb, ref, seedWorld } from './helpers.ts';

async function setup() {
  const db = await openTestDb();
  const w = await seedWorld(db);
  const { contractId } = await makeContract(w);
  recordPayment(w.ctx, {
    contractId,
    amountKes: 22_500,
    method: 'desk',
    sourceRef: ref(),
    deskRef: 'BK-1',
  });
  return { db, w, contractId };
}

describe('the day job and the late-fee cap', () => {
  it('is idempotent per Nairobi date', async () => {
    const { db, w } = await setup();
    w.ctx.clock.set('2026-12-05');
    const a = runDay(w.ctx);
    const b = runDay(w.ctx);
    assert.equal(a.alreadyRun, false);
    assert.equal(b.alreadyRun, true);
    assert.equal(b.feesAssessed, 0);
    assert.equal(all(db, 'SELECT date FROM days').length, 1);
  });

  it('skipping 40 days ahead on the demo clock charges fees once per missed payment, within the monthly and total caps, and never on a fee', async () => {
    const { db, w, contractId } = await setup();
    const clock = createDemoClock(db, () => w.ctx.clock.now());
    const ctx = { ...w.ctx, now: clock.now };
    const result = advanceDemoClock(ctx, clock, 40);
    assert.equal(result.today, nairobiDate(w.ctx.clock.now() + 40 * 86_400_000));
    const fees = feePositions(db, contractId);
    const byMonth = new Map<string, number>();
    for (const f of fees)
      byMonth.set(periodOf(f.assessedOn), (byMonth.get(periodOf(f.assessedOn)) ?? 0) + f.amountKes);
    assert.ok(fees.length > 10);
    for (const [month, n] of byMonth)
      assert.ok(n <= 200, `${month}: ${n} is within the monthly cap`);
    assert.ok(fees.reduce((s, f) => s + f.amountKes, 0) <= 3_000);
    assert.equal(
      new Set(fees.map((f) => f.slotId)).size,
      fees.length,
      'one fee per missed payment',
    );
    assert.equal(
      all(
        db,
        "SELECT 1 FROM fees f JOIN schedule_days s ON s.id = f.slot_id WHERE s.kind = 'deposit'",
      ).length,
      0,
    );
    assert.equal(verifyBooks(db).ok, true);
    assert.equal(addDays('2026-11-30', 40) <= result.today, true);
  });

  it('a late run charges exactly what a run on the day would have, because it looks at the cut-off position', async () => {
    const a = await setup();
    a.w.ctx.clock.set('2026-12-04');
    runDay(a.w.ctx);
    a.w.ctx.clock.set('2026-12-05');
    runDay(a.w.ctx);
    const b = await setup();
    b.w.ctx.clock.set('2026-12-05');
    runDay(b.w.ctx);
    assert.deepEqual(
      feePositions(a.db, a.contractId).map((f) => [f.slotSeq, f.amountKes, f.assessedOn]),
      feePositions(b.db, b.contractId).map((f) => [f.slotSeq, f.amountKes, f.assessedOn]),
    );
  });

  it('a payment made before the cut-off, even late in the grace day, prevents the fee', async () => {
    const { db, w, contractId } = await setup();
    w.ctx.clock.set('2026-12-02', 23, 0);
    recordPayment(w.ctx, {
      contractId,
      amountKes: 510,
      method: 'desk',
      sourceRef: ref(),
      deskRef: 'BK-2',
    });
    w.ctx.clock.set('2026-12-03', 6, 0);
    runDay(w.ctx);
    assert.equal(feePositions(db, contractId).length, 0);
  });

  it('drafts reminders (never sent): due soon and overdue, once per day', async () => {
    const { db, w } = await setup();
    w.ctx.clock.set('2026-12-04');
    const day = runDay(w.ctx);
    assert.ok(day.remindersDrafted > 0);
    const rs = listReminders(w.ctx);
    assert.ok(rs.some((r) => r.kind === 'overdue' && /overdue/.test(r.body)));
    assert.ok(
      rs.every((r) => !/\{\w+\}/.test(r.body)),
      'every field was filled',
    );
    assert.equal(all(db, 'SELECT id FROM reminders').length, rs.length);
  });
});
