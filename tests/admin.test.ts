import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { createUser, isValidPin, resetPin, setUserActive } from '../server/auth.ts';
import { DEFAULT_CONFIG } from '../server/config.ts';
import { get } from '../server/db/core.ts';
import {
  createBike,
  createRider,
  listBikes,
  listModels,
  listRiders,
  listTemplates,
  saveModel,
  saveTemplate,
  setReminderWording,
  updateFinancier,
  getFinancier,
} from '../server/domain/setup.ts';
import { HttpError } from '../server/lib/errors.ts';
import { planReschedule } from '../shared/reschedule.ts';
import { validateReminder } from '../shared/reminders.ts';
import { DAILY, PHONE_KEY, ctxFor, makeContract, openTestDb, seedWorld } from './helpers.ts';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof HttpError ? e.code : `other:${(e as Error).message}`;
  }
  return 'none';
};
const fast = { ...DEFAULT_CONFIG, pbkdf2Iterations: 1000 };

describe('set-up', () => {
  it('saves a financier, models, templates and riders, and refuses what does not make sense', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    updateFinancier(w.ctx, { name: 'Renamed Financier', place: 'Mombasa' });
    assert.equal(getFinancier(w.ctx)?.name, 'Renamed Financier');
    const m = saveModel(w.ctx, null, { name: 'Second model', cashPriceKes: 99_000, active: true });
    saveModel(w.ctx, m, { name: 'Second model', cashPriceKes: 101_000, active: false });
    assert.equal(listModels(w.ctx).find((x) => x.id === m)?.cashPriceKes, 101_000);
    assert.equal(
      code(() => saveModel(w.ctx, 999, { name: 'Nope', cashPriceKes: 1, active: true })),
      'not_found',
    );
    // Contracts already agreed keep their price when a model changes.
    const { contractId } = await makeContract(w);
    saveModel(w.ctx, w.modelId, { name: 'Test Roadster', cashPriceKes: 1_000, active: true });
    assert.equal(
      get<{ p: number }>(db, 'SELECT cash_price_kes p FROM contracts WHERE id = ?', contractId)?.p,
      150_000,
    );

    const bad = (over: Partial<typeof DAILY>) =>
      code(() => saveTemplate(w.ctx, null, { ...DAILY, ...over }));
    assert.equal(bad({ depositPercent: 3 }), 'unprocessable');
    assert.equal(bad({ financeChargePercent: 55 }), 'unprocessable');
    assert.equal(bad({ payments: 3 }), 'unprocessable');
    assert.equal(bad({ cadence: 'monthly' as never }), 'unprocessable');
    assert.equal(bad({ cadence: 'weekly', restWeekday: 6 }), 'unprocessable');
    assert.equal(bad({ offDaysPerMonth: 40 }), 'unprocessable');
    assert.equal(bad({ lateFeeFlatKes: 20, lateFeeCapMonthKes: 5 }), 'unprocessable');
    const t = saveTemplate(w.ctx, null, { ...DAILY, name: 'Another template' });
    saveTemplate(w.ctx, t, { ...DAILY, name: 'Another template', active: false });
    assert.equal(listTemplates(w.ctx).find((x) => x.id === t)?.active, false);
    assert.equal(
      code(() => saveTemplate(w.ctx, 999, DAILY)),
      'not_found',
    );

    const r = await createRider(w.ctx, PHONE_KEY, { name: 'New Rider', phone: '+254 700 000 777' });
    assert.ok(r > 0);
    assert.equal(
      await createRider(w.ctx, PHONE_KEY, { name: 'Dup', phone: '0700000777' }).then(
        () => 'none',
        (e: HttpError) => e.code,
      ),
      'duplicate_phone',
    );
    assert.equal(
      await createRider(w.ctx, PHONE_KEY, { name: 'Bad', phone: '123' }).then(
        () => 'none',
        (e: HttpError) => e.code,
      ),
      'unprocessable',
    );
    assert.ok(
      listRiders(w.ctx).every((x) => /^2547\*{4}\d{3}$/.test(x.phoneMasked)),
      'only masked numbers leave the server',
    );

    assert.equal(
      code(() => createBike(w.ctx, { modelId: w.modelId, plate: 'BAD' })),
      'unprocessable',
    );
    assert.equal(
      code(() => createBike(w.ctx, { modelId: w.modelId, plate: 'KMTA 100A' })),
      'duplicate_plate',
    );
    assert.equal(
      code(() => createBike(w.ctx, { modelId: 999, plate: '' })),
      'not_found',
    );
    createBike(w.ctx, { modelId: w.modelId, plate: '' });
    assert.equal(listBikes(w.ctx).filter((b) => b.plate === null).length, 1);
    assert.equal(listBikes(w.ctx).find((b) => b.plate === 'KMTA 100A')?.onContract, 'C0001');
  });

  it('keeps message wording to known fields and sensible lengths', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    assert.equal(validateReminder('short'), 'Write at least a sentence.');
    assert.match(validateReminder('x'.repeat(400)) ?? '', /under 320/);
    assert.match(
      validateReminder('Hello {nme}, your payment of {amount} is due.') ?? '',
      /not a field/,
    );
    assert.equal(
      validateReminder('Hello {name}, your payment of KES {amount} is due on {due}.'),
      null,
    );
    setReminderWording(
      w.ctx,
      'overdue',
      'Hello {name}, KES {amount} is overdue on {contract}. Please pay.',
    );
    assert.equal(
      code(() => setReminderWording(w.ctx, 'overdue', 'x')),
      'unprocessable',
    );
  });
});

describe('accounts', () => {
  it('creates, switches off and resets users with a valid PIN, and refuses a bad username, role or PIN', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const ctx = ctxFor(db, w.ctx.clock);
    assert.equal(isValidPin('123456'), true);
    assert.equal(isValidPin('12345'), false);
    assert.equal(isValidPin('abcdef'), false);
    const mk = (over: object) =>
      createUser(ctx, fast, {
        username: 'agent.one',
        name: 'Agent One',
        role: 'agent',
        pin: '123456',
        riderId: null,
        ...over,
      });
    await mk({ username: 'first.user' });
    const id = await mk({});
    assert.ok(id > 0);
    await assert.rejects(mk({}), { code: 'duplicate_username' });
    await assert.rejects(mk({ username: 'x' }), { code: 'unprocessable' });
    await assert.rejects(mk({ username: 'two', pin: '1' }), { code: 'unprocessable' });
    await assert.rejects(mk({ username: 'three', role: 'boss' }), { code: 'unprocessable' });
    await assert.rejects(mk({ username: 'four', role: 'rider' }), { code: 'unprocessable' });
    setUserActive(ctx, id, false);
    assert.equal(get<{ a: number }>(db, 'SELECT active a FROM users WHERE id = ?', id)?.a, 0);
    assert.equal(
      code(() => setUserActive({ ...ctx, actor: { ...ctx.actor, id } }, id, false)),
      'self_deactivate',
    );
    assert.equal(
      code(() => setUserActive(ctx, 999, true)),
      'not_found',
    );
    await resetPin(ctx, fast, id, '654321');
    await assert.rejects(resetPin(ctx, fast, id, '1'), { code: 'unprocessable' });
    await assert.rejects(resetPin(ctx, fast, 999, '654321'), { code: 'not_found' });
  });
});

describe('spreading what is owed over more payments (property tests)', () => {
  it('keeps the total to the shilling and every new payment positive', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            principalKes: fc.integer({ min: 0, max: 900 }),
            chargeKes: fc.integer({ min: 1, max: 200 }),
          }),
          { minLength: 1, maxLength: 60 },
        ),
        fc.integer({ min: 1, max: 120 }),
        (open, n) => {
          const plan = planReschedule(open, n, 730);
          if (typeof plan === 'string') return;
          assert.equal(plan.lines.length, n);
          assert.equal(
            plan.lines.reduce((s, l) => s + l.amountKes, 0),
            open.reduce((s, o) => s + o.principalKes + o.chargeKes, 0),
          );
          assert.equal(
            plan.movedPrincipalKes,
            open.reduce((s, o) => s + o.principalKes, 0),
          );
          for (const l of plan.lines)
            assert.ok(l.amountKes > 0 && l.amountKes === l.principalKes + l.chargeKes);
        },
      ),
    );
  });
  it('refuses nothing to spread, fewer payments than are left, and more than double', () => {
    assert.match(planReschedule([], 5, 730) as string, /nothing to spread/);
    const two = [
      { principalKes: 100, chargeKes: 10 },
      { principalKes: 100, chargeKes: 10 },
    ];
    assert.match(planReschedule(two, 1, 730) as string, /at least 2/);
    assert.match(planReschedule(two, 5, 730) as string, /at most 4/);
    assert.match(planReschedule(two, 0.5, 730) as string, /how many/);
    assert.match(
      planReschedule(
        [
          { principalKes: 0, chargeKes: 1 },
          { principalKes: 0, chargeKes: 1 },
        ],
        4,
        730,
      ) as string,
      /too many/,
    );
  });
});
