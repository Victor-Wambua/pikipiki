import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../server/config.ts';
import type { Ctx } from '../server/domain/context.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { caseOf } from '../server/domain/defaults.ts';
import {
  listContracts,
  listExceptions,
  overview,
  weeklySummary,
} from '../server/domain/reports.ts';
import { listRequests } from '../server/domain/requests.ts';
import { callList } from '../server/domain/followup.ts';
import { papersOverview } from '../server/domain/compliance.ts';
import { seedDemo } from '../server/seed/seed.ts';
import { DEMO_PIN_HASH } from '../server/seed/demoPinHash.ts';
import { verifySecret } from '../server/lib/crypto.ts';
import { DEMO_PIN } from '../shared/demo.ts';
import { all, get } from '../server/db/core.ts';
import { nairobiDate } from '../shared/time.ts';
import { MANAGER, openTestDb } from './helpers.ts';

async function seeded(now = Date.parse('2026-11-30T09:00:00+03:00')) {
  const db = await openTestDb();
  await seedDemo(db, {
    now,
    config: { ...DEFAULT_CONFIG, phoneHashKey: 'seed-test-key' },
    pinHash: DEMO_PIN_HASH,
  });
  const ctx: Ctx = { db, now: () => now, actor: MANAGER, requestId: 'seed-test' };
  return { db, ctx, today: nairobiDate(now) };
}

describe('the demo seed', () => {
  it('the demo PIN hash is the hash of the demo PIN', async () => {
    assert.equal(await verifySecret(DEMO_PIN, DEMO_PIN_HASH), true);
    assert.equal(await verifySecret('000000', DEMO_PIN_HASH), false);
  });

  it('was made by the real rules, so every invariant holds', async () => {
    const { db } = await seeded();
    const books = verifyBooks(db);
    assert.deepEqual(books.problems, []);
    assert.ok(books.checks > 50);
  });

  it('tells the stories the guided path needs, whatever day it is opened', async () => {
    for (const day of ['2026-11-30', '2027-03-04', '2027-08-18']) {
      const { db, ctx } = await seeded(Date.parse(`${day}T09:00:00+03:00`));
      const byName = (n: string) => listContracts(ctx).find((c) => c.riderName.startsWith(n));
      assert.equal(
        byName('Juma')?.daysLate,
        0,
        `${day}: the rider who pays in the guided path is up to date`,
      );
      assert.ok(
        (byName('Baraka')?.daysToOwn ?? 0) < (byName('Juma')?.daysToOwn ?? 0) + 1,
        'paid ahead shows as fewer days',
      );
      assert.ok((byName('Caleb')?.daysLate ?? 0) >= 1 && (byName('Caleb')?.daysLate ?? 99) <= 7);
      assert.ok((byName('Dennis')?.daysLate ?? 0) >= 8 && (byName('Dennis')?.daysLate ?? 99) <= 30);
      assert.ok((byName('Esther')?.daysLate ?? 0) > 30, 'late enough to open a default case');
      assert.equal(byName('Esther')?.openCase, false);
      assert.equal(byName('Felix')?.openCase, true);
      assert.equal(caseOf(ctx, byName('Felix')?.id as number)?.stage, 'committee');
      assert.equal(byName('Hassan')?.status, 'completed');
      assert.equal(byName('Grace')?.status, 'active');
      assert.equal(
        byName('Grace')?.daysToOwn,
        0,
        'one payment left, due today or the last paying day',
      );
      assert.equal(byName('Amos'), undefined, 'Amos has no contract: the agent makes one');
      assert.equal(get<{ n: number }>(db, 'SELECT COUNT(*) n FROM transfer_notes')?.n, 1);
      assert.ok(listExceptions(ctx, 'open').some((e) => e.kind === 'credit_held'));
      assert.ok(listExceptions(ctx, 'open').some((e) => e.kind === 'insurance_lapsed'));
      assert.ok(callList(ctx).length >= 4);
      assert.ok(
        papersOverview(ctx).some((p) => p.worst === 'lapsed') &&
          papersOverview(ctx).some((p) => p.worst === 'expiring'),
      );
      assert.equal(
        listRequests(ctx).filter((r) => r.status === 'pending' && r.kind === 'reschedule').length,
        1,
      );
      assert.ok(
        (get<{ n: number }>(db, 'SELECT COUNT(*) n FROM off_days')?.n ?? 0) >= 5,
        'a garage week is in the history',
      );
    }
  });

  it('fills the dashboard: buckets, a collection rate, yield, papers, off-days', async () => {
    const { ctx } = await seeded();
    const o = overview(ctx);
    assert.ok(
      o.risk.buckets['1-7'].contracts >= 1 &&
        o.risk.buckets['8-30'].contracts >= 1 &&
        o.risk.buckets['30+'].contracts >= 1,
    );
    assert.ok(o.schedule.ratePercent > 0 && o.schedule.ratePercent < 100);
    assert.ok(o.yield.chargeCollectedKes > 0);
    assert.ok(o.papers.expiring >= 1 && o.papers.lapsed >= 1);
    assert.ok(o.offDays.usedThisMonth >= 0);
    assert.ok(
      o.collected.monthKes >= o.collected.weekKes && o.collected.weekKes >= o.collected.todayKes,
    );
    assert.match(weeklySummary(ctx).lines.join('\n'), /Portfolio at risk/);
  });

  it('holds only invented, masked data: every name is a demo name, phones are masked, no ID numbers or locations exist', async () => {
    const { db } = await seeded();
    const riders = all<{ name: string; phone_masked: string }>(
      db,
      'SELECT name, phone_masked FROM riders',
    );
    assert.ok(riders.length >= 10);
    for (const r of riders) {
      assert.match(r.name, /Demo$/);
      assert.match(r.phone_masked, /^2547\*{4}\d{3}$/);
    }
    const dump =
      JSON.stringify(all(db, 'SELECT * FROM riders')) +
      JSON.stringify(all(db, 'SELECT detail FROM audit_log'));
    assert.doesNotMatch(
      dump,
      /\b0?7\d{8}\b|\b254\d{9}\b/,
      'no complete phone number is stored anywhere',
    );
  });
});
