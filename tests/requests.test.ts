import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { verifyBooks } from '../server/domain/books.ts';
import {
  loadContract,
  oldestDaysLate,
  progressOf,
  slotPositions,
  totalsOf,
  feePositions,
} from '../server/domain/contracts.ts';
import { runDay } from '../server/domain/day.ts';
import { recordPayment } from '../server/domain/ledger.ts';
import {
  createOffDayRequest,
  createRescheduleRequest,
  decideRequest,
  listRequests,
  previewOffDays,
} from '../server/domain/requests.ts';
import { HttpError } from '../server/lib/errors.ts';
import { all, get } from '../server/db/core.ts';
import { dueDates } from '../shared/schedule.ts';
import {
  as,
  AGENT,
  MANAGER,
  MANAGER2,
  makeContract,
  openTestDb,
  ref,
  seedWorld,
  type World,
} from './helpers.ts';
import type { Actor } from '../server/domain/context.ts';

const RIDER = (w: World): Actor => ({
  id: 10,
  name: 'Test Rider',
  role: 'rider',
  riderId: w.riderId,
});
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof HttpError ? e.code : `other:${(e as Error).message}`;
  }
  return 'none';
};

async function setup(opts?: Parameters<typeof seedWorld>[1]) {
  const db = await openTestDb();
  const w = await seedWorld(db, opts);
  const { contractId } = await makeContract(w);
  recordPayment(w.ctx, {
    contractId,
    amountKes: 22_500,
    method: 'desk',
    sourceRef: ref(),
    deskRef: `BK-${ref()}`,
  });
  return { db, w, contractId };
}

describe('off-days and breakdowns', () => {
  it('a garage week reported by the rider and approved by an agent moves the end date by exactly the paying days in it, and creates no arrears', async () => {
    const { db, w, contractId } = await setup();
    const c0 = loadContract(db, contractId);
    const before = progressOf(db, c0, slotPositions(db, c0), '2026-11-30').scheduledEnd;
    const id = createOffDayRequest(as(w.ctx, RIDER(w)), {
      contractId,
      from: '2026-12-07',
      to: '2026-12-13',
      reason: 'garage',
      note: 'Clutch',
    });
    const preview = previewOffDays(w.ctx, contractId, '2026-12-07', '2026-12-13');
    assert.equal(
      preview.days,
      6,
      'Sunday the 13th is the rest day, so a garage week is six paying days',
    );
    const result = decideRequest(as(w.ctx, AGENT), { id, approve: true, note: 'Receipt seen' });
    assert.equal(result.status, 'approved');
    const c = loadContract(db, contractId);
    const after = progressOf(db, c, slotPositions(db, c), '2026-11-30').scheduledEnd;
    const none = dueDates(
      { cadence: 'daily', restWeekday: 6, startDate: '2026-11-30' },
      new Set(),
      300,
    );
    const expected = dueDates(
      { cadence: 'daily', restWeekday: 6, startDate: '2026-11-30' },
      new Set(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']),
      300,
    );
    assert.equal(before, none[299]);
    assert.equal(after, expected[299]);
    assert.ok(after > before);
    assert.equal(all(db, 'SELECT date FROM off_days WHERE contract_id = ?', contractId).length, 6);
    // Nothing is late in the garage week even though nothing is paid: the slots on those dates simply moved.
    w.ctx.clock.set('2026-12-14');
    const day = runDay(w.ctx);
    const slots = slotPositions(db, loadContract(db, contractId));
    const late = slots.filter(
      (s) => s.outstandingKes > 0 && s.dueDate < '2026-12-14' && s.dueDate >= '2026-12-07',
    );
    assert.equal(late.length, 0, 'no payment falls on an off-day, so none of them is late');
    assert.ok(day.feesAssessed >= 0);
    assert.equal(verifyBooks(db).ok, true);
  });

  it('a different person must decide: not the requester, and a rider cannot decide at all', async () => {
    const { db, w, contractId } = await setup();
    const id = createOffDayRequest(as(w.ctx, AGENT), {
      contractId,
      from: '2026-12-02',
      to: '2026-12-02',
      reason: 'sick',
      note: '',
    });
    assert.equal(
      code(() => decideRequest(as(w.ctx, AGENT), { id, approve: true, note: 'me' })),
      'forbidden',
    );
    assert.equal(
      code(() => decideRequest(as(w.ctx, RIDER(w)), { id, approve: true, note: '' })),
      'forbidden',
    );
    assert.equal(
      decideRequest(as(w.ctx, MANAGER), { id, approve: true, note: '' }).status,
      'approved',
    );
    assert.equal(
      code(() => decideRequest(as(w.ctx, MANAGER), { id, approve: true, note: '' })),
      'already_decided',
    );
    // The database says the same: an approval by the proposer is refused.
    assert.throws(
      () =>
        db
          .prepare(
            "INSERT INTO approvals (subject_type, subject_id, action, proposed_by, decided_by, decision, at) VALUES ('request',1,'x',5,5,'approve',0)",
          )
          .run(),
      /CHECK/,
    );
  });

  it('refuses dates in the past, runs that are too long, and days with nothing due', async () => {
    const { w, contractId } = await setup();
    const agent = as(w.ctx, AGENT);
    const f = (from: string, to: string) => () =>
      createOffDayRequest(agent, { contractId, from, to, reason: 'sick', note: '' });
    assert.equal(code(f('2026-11-29', '2026-12-02')), 'unprocessable');
    assert.equal(code(f('2026-12-05', '2026-12-02')), 'unprocessable');
    assert.equal(code(f('2026-12-02', '2026-12-20')), 'unprocessable');
    assert.equal(code(f('2026-12-02', '2027-03-02')), 'unprocessable');
    assert.equal(
      code(f('2026-12-06', '2026-12-06')),
      'unprocessable',
      'a Sunday is already a rest day',
    );
    assert.equal(
      code(() =>
        createOffDayRequest(agent, { contractId, from: 'x', to: 'y', reason: 'sick', note: '' }),
      ),
      'unprocessable',
    );
  });

  it('keeps to the monthly allowance: a request that passes it needs a manager and a reason', async () => {
    const { db, w, contractId } = await setup({ template: { offDaysPerMonth: 4 } });
    const first = createOffDayRequest(as(w.ctx, RIDER(w)), {
      contractId,
      from: '2026-12-07',
      to: '2026-12-10',
      reason: 'garage',
      note: '',
    });
    assert.equal(
      decideRequest(as(w.ctx, AGENT), { id: first, approve: true, note: 'ok' }).status,
      'approved',
    );
    const over = createOffDayRequest(as(w.ctx, RIDER(w)), {
      contractId,
      from: '2026-12-14',
      to: '2026-12-15',
      reason: 'family',
      note: '',
    });
    assert.equal(
      get<{ o: number }>(db, 'SELECT over_allowance AS o FROM requests WHERE id = ?', over)?.o,
      1,
    );
    assert.equal(
      code(() => decideRequest(as(w.ctx, AGENT), { id: over, approve: true, note: 'ok' })),
      'forbidden',
    );
    assert.equal(
      code(() => decideRequest(as(w.ctx, MANAGER), { id: over, approve: true, note: '' })),
      'unprocessable',
    );
    assert.equal(
      decideRequest(as(w.ctx, MANAGER), { id: over, approve: true, note: 'Funeral in the family' })
        .status,
      'approved',
    );
    assert.equal(get<{ n: number }>(db, 'SELECT COUNT(*) n FROM off_days')?.n, 6);
  });

  it('a rejected request changes nothing, and two requests of one kind cannot be pending at once', async () => {
    const { db, w, contractId } = await setup();
    const id = createOffDayRequest(as(w.ctx, RIDER(w)), {
      contractId,
      from: '2026-12-02',
      to: '2026-12-03',
      reason: 'other',
      note: '',
    });
    assert.equal(
      code(() =>
        createOffDayRequest(as(w.ctx, RIDER(w)), {
          contractId,
          from: '2026-12-08',
          to: '2026-12-09',
          reason: 'other',
          note: '',
        }),
      ),
      'request_pending',
    );
    assert.equal(
      decideRequest(as(w.ctx, AGENT), { id, approve: false, note: 'No receipt' }).status,
      'rejected',
    );
    assert.equal(get<{ n: number }>(db, 'SELECT COUNT(*) n FROM off_days')?.n, 0);
    assert.equal(listRequests(w.ctx, contractId)[0]?.status, 'rejected');
  });

  it('a rider cannot ask on, or even see, someone else’s contract', async () => {
    const { w, contractId } = await setup();
    const stranger: Actor = { id: 11, name: 'Stranger', role: 'rider', riderId: 999 };
    assert.equal(
      code(() =>
        createOffDayRequest(as(w.ctx, stranger), {
          contractId,
          from: '2026-12-02',
          to: '2026-12-02',
          reason: 'sick',
          note: '',
        }),
      ),
      'not_found',
    );
    assert.equal(
      code(() => previewOffDays(as(w.ctx, stranger), contractId, '2026-12-02', '2026-12-02')),
      'not_found',
    );
  });
});

describe('reschedule', () => {
  it('spreads exactly what is owed over more payments, needs a different manager, and never changes the total', async () => {
    const { db, w, contractId } = await setup();
    w.ctx.clock.set('2026-12-10');
    const c = loadContract(db, contractId);
    const owedBefore = totalsOf(
      c,
      slotPositions(db, c),
      feePositions(db, contractId),
      0,
    ).outstandingKes;
    const id = createRescheduleRequest(as(w.ctx, MANAGER), {
      contractId,
      newPayments: 400,
      note: 'Slow business',
    });
    assert.equal(
      code(() => decideRequest(as(w.ctx, MANAGER), { id, approve: true, note: '' })),
      'forbidden',
      'the manager who asked cannot decide',
    );
    assert.equal(
      code(() => decideRequest(as(w.ctx, AGENT), { id, approve: true, note: '' })),
      'forbidden',
      'an agent cannot decide a reschedule',
    );
    const r = decideRequest(as(w.ctx, MANAGER2), { id, approve: true, note: 'Agreed once' });
    assert.equal(r.status, 'approved');
    const after = loadContract(db, contractId);
    const slots = slotPositions(db, after);
    const owedAfter = totalsOf(after, slots, feePositions(db, contractId), 0).outstandingKes;
    assert.equal(owedAfter, owedBefore);
    assert.equal(slots.filter((s) => s.outstandingKes > 0).length, 400);
    assert.equal(
      oldestDaysLate(slots, '2026-12-10'),
      0,
      'the late days were folded into the new schedule',
    );
    assert.equal(verifyBooks(db).ok, true);
    const next = slots
      .filter((s) => s.outstandingKes > 0)
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
    assert.equal(next?.dueDate, '2026-12-11', 'the first new payment is the next paying day');
    assert.deepEqual(
      all<{ kind: string }>(db, 'SELECT kind FROM contract_versions ORDER BY version').map(
        (v) => v.kind,
      ),
      ['agreed', 'reschedule'],
    );
  });

  it('refuses more or fewer payments than allowed', async () => {
    const { w, contractId } = await setup();
    const f = (n: number) => () =>
      createRescheduleRequest(as(w.ctx, RIDER(w)), { contractId, newPayments: n, note: '' });
    assert.equal(code(f(100)), 'unprocessable', 'fewer than are left: pay ahead instead');
    assert.equal(code(f(700)), 'unprocessable', 'more than double');
    assert.equal(code(f(1.5)), 'unprocessable');
  });

  it('paying after a reschedule is applied to the new slots, and the books still balance', async () => {
    const { db, w, contractId } = await setup();
    w.ctx.clock.set('2026-12-10');
    const id = createRescheduleRequest(as(w.ctx, RIDER(w)), {
      contractId,
      newPayments: 450,
      note: '',
    });
    decideRequest(as(w.ctx, MANAGER), { id, approve: true, note: 'ok' });
    w.ctx.clock.set('2026-12-11');
    const r = recordPayment(w.ctx, {
      contractId,
      amountKes: 400,
      method: 'desk',
      sourceRef: ref(),
      deskRef: 'BK-RS',
    });
    assert.equal(r.creditKes, 0);
    assert.equal(verifyBooks(db).ok, true);
  });
});
