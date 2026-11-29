import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { buildAgreement } from '../shared/agreement.ts';
import { buildSchedule } from '../shared/schedule.ts';
import { paperStatus, EXPIRING_DAYS } from '../shared/compliance.ts';
import { approverAllowed, nextStage, noticeText, STAGES } from '../shared/defaults.ts';
import { formatKes, parseKes, roundDiv } from '../shared/money.ts';
import { can, PERMISSIONS, ROLES } from '../shared/permissions.ts';
import { maskPhone, normalisePhone } from '../shared/phone.ts';
import { renderReminder, DEFAULT_REMINDER } from '../shared/reminders.ts';
import {
  bucketOf,
  collectionRate,
  daysLate,
  percentOf,
  summariseRisk,
  type ContractRisk,
} from '../shared/risk.ts';
import {
  addDays,
  nairobiDate,
  startOfNairobiDay,
  formatDate,
  weekdayIndex,
} from '../shared/time.ts';

describe('risk arithmetic', () => {
  it('puts a contract in the bucket of its oldest overdue payment, and totals match', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            outstandingKes: fc.integer({ min: 0, max: 100_000 }),
            oldestDaysLate: fc.integer({ min: 0, max: 200 }),
          }),
          {
            maxLength: 40,
          },
        ),
        (cs: ContractRisk[]) => {
          const r = summariseRisk(cs);
          const total = cs.reduce((s, c) => s + c.outstandingKes, 0);
          assert.equal(r.totalOutstandingKes, total);
          const bucketed =
            r.buckets['1-7'].outstandingKes +
            r.buckets['8-30'].outstandingKes +
            r.buckets['30+'].outstandingKes;
          assert.equal(bucketed, r.atRiskKes);
          assert.equal(
            bucketed,
            cs.filter((c) => c.oldestDaysLate > 0).reduce((s, c) => s + c.outstandingKes, 0),
          );
          assert.ok(r.atRiskPercent >= 0 && r.atRiskPercent <= 100);
        },
      ),
    );
  });

  it('bucket edges', () => {
    assert.equal(bucketOf(0), null);
    assert.equal(bucketOf(1), '1-7');
    assert.equal(bucketOf(7), '1-7');
    assert.equal(bucketOf(8), '8-30');
    assert.equal(bucketOf(30), '8-30');
    assert.equal(bucketOf(31), '30+');
    assert.equal(daysLate('2026-12-10', '2026-12-09'), 0);
    assert.equal(daysLate('2026-12-10', '2026-12-13'), 3);
    assert.equal(percentOf(1, 0), 0);
    assert.equal(percentOf(1, 3), 33.3);
    assert.equal(collectionRate(0, 0), 100);
    assert.equal(collectionRate(1_000, 1_500), 100);
    assert.equal(collectionRate(1_000, 250), 25);
  });
});

describe('compliance dates', () => {
  it('valid, expiring and lapsed, with the last valid day counted as valid', () => {
    assert.deepEqual(paperStatus('2026-12-10', '2026-12-10'), { state: 'expiring', daysLeft: 0 });
    assert.deepEqual(paperStatus('2026-12-10', '2026-12-11'), { state: 'lapsed', daysLeft: -1 });
    assert.equal(paperStatus(addDays('2026-12-10', EXPIRING_DAYS), '2026-12-10').state, 'expiring');
    assert.equal(
      paperStatus(addDays('2026-12-10', EXPIRING_DAYS + 1), '2026-12-10').state,
      'valid',
    );
  });
});

describe('default stages', () => {
  it('walk in order and end at the decision', () => {
    assert.deepEqual(
      STAGES.map((s) => nextStage(s)),
      ['notice', 'committee', 'decision', null],
    );
  });
  it('an approver is never the proposer, and both must be known people', () => {
    assert.equal(approverAllowed(1, 2), true);
    assert.equal(approverAllowed(1, 1), false);
    assert.equal(approverAllowed(null, 2), false);
    assert.equal(approverAllowed(1, null), false);
  });
  it('every notice states the amount and says nothing is taken or tracked where it matters', () => {
    const facts = {
      riderName: 'Juma Demo',
      contractCode: 'K0001',
      bikeLabel: 'Roadster 150',
      outstandingKes: 'KES 4,000',
      daysLate: 35,
      financier: 'Eastlands Boda Finance (demo)',
      date: '1 Dec 2026',
    };
    for (const s of STAGES) {
      const text = noticeText(s, facts).join(' ');
      assert.match(text, /KES 4,000/);
      assert.doesNotMatch(text, /repossess|seize|immobilis/i);
    }
    assert.match(noticeText('notice', facts).join(' '), /does not track or lock/);
  });
});

describe('money, phone and time helpers', () => {
  it('parses whole shillings only', () => {
    assert.equal(parseKes('8,000'), 8000);
    assert.equal(parseKes('KES 8000'), 8000);
    assert.equal(parseKes('8000.50'), null);
    assert.equal(parseKes('-5'), null);
    assert.equal(formatKes(1250), 'KES 1,250');
    assert.equal(roundDiv(5, 2), 3);
    assert.throws(() => roundDiv(-1, 2), RangeError);
  });
  it('normalises and masks phones', () => {
    assert.equal(normalisePhone('0700 000 101'), '254700000101');
    assert.equal(normalisePhone('+254700000101'), '254700000101');
    assert.equal(normalisePhone('12345'), null);
    assert.equal(maskPhone('254700000101'), '2547****101');
  });
  it('Nairobi day boundary is at 21:00 UTC', () => {
    const justBefore = Date.parse('2026-12-09T20:59:59Z');
    const justAfter = Date.parse('2026-12-09T21:00:00Z');
    assert.equal(nairobiDate(justBefore), '2026-12-09');
    assert.equal(nairobiDate(justAfter), '2026-12-10');
    assert.equal(startOfNairobiDay('2026-12-10'), justAfter);
    assert.equal(formatDate('2026-12-10'), '10 Dec 2026');
    assert.equal(weekdayIndex('2026-12-10'), 3);
  });
  it('reminder templates fill their fields', () => {
    assert.equal(renderReminder('Hi {name} {x}', { name: 'A' }), 'Hi A {x}');
    assert.match(DEFAULT_REMINDER.overdue, /\{amount\}/);
  });
});

describe('permissions', () => {
  it('every permission lists only known roles, and an auditor can change nothing', () => {
    for (const [p, roles] of Object.entries(PERMISSIONS)) {
      for (const r of roles) assert.ok((ROLES as readonly string[]).includes(r), `${p}: ${r}`);
    }
    const reads = new Set([
      'dashboard.view',
      'contract.view',
      'exception.view',
      'reminder.view',
      'audit.view',
    ]);
    for (const p of Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[])
      if (!reads.has(p)) assert.equal(can('auditor', p), false, `auditor must not have ${p}`);
  });
  it('a rider can pay and ask, and nothing else', () => {
    const allowed = (Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[]).filter((p) =>
      can('rider', p),
    );
    assert.deepEqual(allowed.sort(), [
      'offday.request',
      'pay.start',
      'reschedule.request',
      'rider.self',
    ]);
  });
});

describe('the agreement text', () => {
  const terms = {
    cashPriceKes: 50_000,
    depositPercent: 10,
    financeChargeKes: 1_000,
    payments: 7,
    cadence: 'weekly' as const,
    restWeekday: null,
    agreementDate: '2026-11-30',
  };
  it('says what a weekly contract with no rest day, no off-days and no late fee says, and names a different last payment', () => {
    const schedule = buildSchedule(terms);
    const text = buildAgreement({
      financier: 'F',
      riderName: 'R',
      riderPhoneMasked: '2547****000',
      bikeModel: 'M',
      terms,
      schedule,
      rule: { flatKes: 0, capMonthKes: 0, capTotalKes: 0, graceDays: 0 },
      offDaysPerMonth: 0,
      finalDate: '2027-01-18',
    }).text;
    assert.match(text, /one for each week/);
    assert.match(text, /The last payment is KES/);
    assert.match(text, /Off-days: none are allowed/);
    assert.match(text, /There is no late fee/);
    assert.doesNotMatch(text, /rest day/);
  });
  it('words a daily contract with no rest day and a one-day grace period', () => {
    const t = { ...terms, cadence: 'daily' as const, payments: 10 };
    const text = buildAgreement({
      financier: 'F',
      riderName: 'R',
      riderPhoneMasked: '2547****000',
      bikeModel: 'M',
      terms: t,
      schedule: buildSchedule(t),
      rule: { flatKes: 20, capMonthKes: 200, capTotalKes: 500, graceDays: 1 },
      offDaysPerMonth: 4,
      finalDate: '2026-12-12',
    }).text;
    assert.match(text, /no rest day: a payment falls on every day/);
    assert.match(text, /within 1 day after/);
  });
});
