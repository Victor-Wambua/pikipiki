import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { verifyBooks } from '../server/domain/books.ts';
import { advanceDemoClock, createDemoClock } from '../server/domain/clock.ts';
import {
  createContract,
  loadContract,
  quoteContract,
  slotPositions,
} from '../server/domain/contracts.ts';
import { runDay } from '../server/domain/day.ts';
import { recordPayment } from '../server/domain/ledger.ts';
import { createOffDayRequest, decideRequest } from '../server/domain/requests.ts';
import { createRider } from '../server/domain/setup.ts';
import { HttpError } from '../server/lib/errors.ts';
import { all } from '../server/db/core.ts';
import {
  AGENT,
  MANAGER,
  PHONE_KEY,
  as,
  makeContract,
  openTestDb,
  ref,
  seedWorld,
} from './helpers.ts';

describe('failure modes from the brief', () => {
  it('two agents confirming a contract for two riders on one bike at once: exactly one succeeds, the other is refused, nobody is double booked', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const second = await createRider(w.ctx, PHONE_KEY, {
      name: 'Second Rider',
      phone: '0700000102',
    });
    const a = { riderId: w.riderId, bikeId: w.bikeId, templateId: w.templateId };
    const b = { riderId: second, bikeId: w.bikeId, templateId: w.templateId };
    const [qa, qb] = await Promise.all([quoteContract(w.ctx, a), quoteContract(w.ctx, b)]);
    const results = await Promise.allSettled([
      createContract(w.ctx, PHONE_KEY, {
        ...a,
        summaryHash: qa.summaryHash,
        confirmPhone: '0700000101',
      }),
      createContract(w.ctx, PHONE_KEY, {
        ...b,
        summaryHash: qb.summaryHash,
        confirmPhone: '0700000102',
      }),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const failure = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    assert.ok(failure.reason instanceof HttpError);
    assert.equal(all(db, 'SELECT id FROM contracts').length, 1);
    assert.equal(verifyBooks(db).ok, true);
  });

  it('paying ahead across an off-day: the days ahead are paid in date order and the off-day just moves the dates', async () => {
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
    const id = createOffDayRequest(w.ctx, {
      contractId,
      from: '2026-12-03',
      to: '2026-12-03',
      reason: 'sick',
      note: '',
    });
    decideRequest(as(w.ctx, AGENT), { id, approve: true, note: '' });
    recordPayment(w.ctx, {
      contractId,
      amountKes: 4 * 510,
      method: 'desk',
      sourceRef: ref(),
      deskRef: 'BK-2',
    });
    const slots = slotPositions(db, loadContract(db, contractId)).filter(
      (s) => s.kind === 'instalment',
    );
    assert.deepEqual(
      slots.slice(0, 5).map((s) => [s.dueDate, s.outstandingKes === 0]),
      [
        ['2026-12-01', true],
        ['2026-12-02', true],
        ['2026-12-04', true],
        ['2026-12-05', true],
        ['2026-12-07', false],
      ],
      '3 December is off, so the third payment is due on the 4th, and the days ahead were paid in order',
    );
    w.ctx.clock.set('2026-12-03');
    assert.equal(runDay(w.ctx).feesAssessed, 0, 'nothing is late on the off-day');
    assert.equal(verifyBooks(db).ok, true);
  });

  it('the demo clock only moves forward, by whole days, and is bounded', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const clock = createDemoClock(db, () => w.ctx.clock.now());
    const ctx = { ...w.ctx, now: clock.now };
    assert.throws(() => advanceDemoClock(ctx, clock, 0), HttpError);
    assert.throws(() => advanceDemoClock(ctx, clock, -3), HttpError);
    assert.throws(() => advanceDemoClock(ctx, clock, 1.5), HttpError);
    assert.throws(() => advanceDemoClock(ctx, clock, 121), HttpError);
    advanceDemoClock(ctx, clock, 120);
    advanceDemoClock(ctx, clock, 120);
    advanceDemoClock(ctx, clock, 120);
    assert.throws(() => advanceDemoClock(ctx, clock, 120), /far enough ahead/);
    assert.equal(clock.offsetDays(), 360);
    // A reload keeps it: a new clock over the same database reads the stored offset.
    assert.equal(createDemoClock(db, () => w.ctx.clock.now()).offsetDays(), 360);
    assert.ok(all(db, "SELECT id FROM audit_log WHERE action = 'clock.advance'").length === 3);
  });

  it('a weekly contract works end to end: a part payment, a due date, and an off-day that moves one whole week', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db, {
      template: {
        cadence: 'weekly',
        restWeekday: null,
        payments: 52,
        offDaysPerMonth: 2,
        graceDays: 2,
        lateFeeFlatKes: 100,
        lateFeeCapMonthKes: 300,
      },
    });
    const { contractId } = await makeContract(w);
    const slots = slotPositions(db, loadContract(db, contractId));
    assert.equal(slots[1]?.dueDate, '2026-12-07');
    assert.equal(slots[2]?.dueDate, '2026-12-14');
    const id = createOffDayRequest(as(w.ctx, AGENT), {
      contractId,
      from: '2026-12-14',
      to: '2026-12-20',
      reason: 'garage',
      note: '',
    });
    decideRequest(as(w.ctx, MANAGER), { id, approve: true, note: 'Garage receipt seen' });
    const after = slotPositions(db, loadContract(db, contractId));
    assert.equal(
      after[2]?.dueDate,
      '2026-12-21',
      'the week of the 14th is off, so the payment moves a whole week',
    );
    assert.equal(after[3]?.dueDate, '2026-12-28');
    assert.equal(
      after[52]?.dueDate,
      '2027-12-06',
      'the last of 52 weekly payments is exactly one week later than it was',
    );
    recordPayment(w.ctx, {
      contractId,
      amountKes: 1_000,
      method: 'desk',
      sourceRef: ref(),
      deskRef: 'BK-W',
    });
    assert.equal(verifyBooks(db).ok, true);
  });

  it('storage that refuses writes leaves nothing half done: a failing statement rolls the whole payment back', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const { contractId } = await makeContract(w);
    db.exec(
      "CREATE TRIGGER fail_on_receipt BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT, 'disk is full'); END;",
    );
    assert.throws(
      () =>
        recordPayment(w.ctx, {
          contractId,
          amountKes: 510,
          method: 'desk',
          sourceRef: ref(),
          deskRef: 'BK-F',
        }),
      /disk is full/,
    );
    assert.equal(
      all(db, 'SELECT id FROM payments').length,
      0,
      'the payment row was rolled back with the receipt',
    );
    assert.equal(all(db, 'SELECT id FROM allocations').length, 0);
    db.exec('DROP TRIGGER fail_on_receipt');
    assert.equal(verifyBooks(db).ok, true);
  });
});
