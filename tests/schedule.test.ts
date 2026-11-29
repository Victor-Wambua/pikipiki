import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import {
  buildSchedule,
  daysToOwn,
  depositFor,
  dueDates,
  effectiveOffDays,
  expectedFinish,
  isCandidate,
  positionsThrough,
  totalToPayKes,
  validateTerms,
  type ContractTerms,
  type DateRule,
} from '../shared/schedule.ts';
import { addDays, weekdayIndex } from '../shared/time.ts';

const termsArb: fc.Arbitrary<ContractTerms> = fc
  .record({
    cashPriceKes: fc.integer({ min: 20_000, max: 600_000 }),
    depositPercent: fc.integer({ min: 5, max: 60 }),
    financeChargeKes: fc.integer({ min: 0, max: 200_000 }),
    payments: fc.integer({ min: 4, max: 400 }),
    cadence: fc.constantFrom('daily', 'weekly' as const),
    rest: fc.option(fc.integer({ min: 0, max: 6 }), { nil: null }),
    day: fc.integer({ min: 0, max: 365 * 4 }),
  })
  .map(({ day, rest, ...t }) => ({
    ...t,
    restWeekday: t.cadence === 'daily' ? rest : null,
    agreementDate: addDays('2024-01-01', day),
  }))
  .filter((t) => validateTerms(t) === null);

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const ruleOf = (t: ContractTerms): DateRule => ({
  cadence: t.cadence,
  restWeekday: t.restWeekday,
  startDate: t.agreementDate,
});

describe('schedule amounts (property tests)', () => {
  it('deposit plus the payments equal the cash price plus the finance charge, exactly', () => {
    fc.assert(
      fc.property(termsArb, (t) => {
        const lines = buildSchedule(t);
        assert.equal(sum(lines.map((l) => l.amountKes)), totalToPayKes(t));
        assert.equal(sum(lines.map((l) => l.principalKes)), t.cashPriceKes);
        assert.equal(sum(lines.map((l) => l.chargeKes)), t.financeChargeKes);
        assert.equal(lines[0]?.amountKes, depositFor(t.cashPriceKes, t.depositPercent));
      }),
      { numRuns: 1000 },
    );
  });

  it('total owed after the deposit is cash price minus deposit plus the finance charge', () => {
    fc.assert(
      fc.property(termsArb, (t) => {
        const rest = buildSchedule(t).filter((l) => l.kind === 'instalment');
        assert.equal(
          sum(rest.map((l) => l.amountKes)),
          t.cashPriceKes - depositFor(t.cashPriceKes, t.depositPercent) + t.financeChargeKes,
        );
      }),
    );
  });

  it('every line is a positive whole number of shillings made of its parts', () => {
    fc.assert(
      fc.property(termsArb, (t) => {
        for (const l of buildSchedule(t)) {
          assert.ok(Number.isSafeInteger(l.amountKes) && l.amountKes > 0);
          assert.equal(l.amountKes, l.principalKes + l.chargeKes);
        }
      }),
    );
  });

  it('the rounding remainder goes to the final payment once and nowhere else', () => {
    fc.assert(
      fc.property(termsArb, (t) => {
        const pay = buildSchedule(t).filter((l) => l.kind === 'instalment');
        const first = pay[0];
        const last = pay[pay.length - 1];
        assert.ok(first && last);
        for (const l of pay.slice(0, -1)) {
          assert.equal(l.principalKes, first.principalKes);
          assert.equal(l.chargeKes, first.chargeKes);
        }
        assert.ok(last.principalKes >= first.principalKes);
        assert.ok(last.principalKes - first.principalKes < t.payments);
        assert.ok(last.chargeKes - first.chargeKes < t.payments);
      }),
    );
  });

  it('the brief example adds up: KES 150,000 bike, 15 percent deposit, KES 25,500 charge, 300 days', () => {
    const t: ContractTerms = {
      cashPriceKes: 150_000,
      depositPercent: 15,
      financeChargeKes: 25_500,
      payments: 300,
      cadence: 'daily',
      restWeekday: 6,
      agreementDate: '2026-11-30',
    };
    const lines = buildSchedule(t);
    assert.equal(lines[0]?.amountKes, 22_500);
    assert.equal(lines[1]?.amountKes, 510);
    assert.equal(lines.length, 301);
    assert.equal(sum(lines.map((l) => l.amountKes)), 175_500);
  });

  it('refuses terms that cannot be scheduled, with a sentence', () => {
    const ok: ContractTerms = {
      cashPriceKes: 100_000,
      depositPercent: 10,
      financeChargeKes: 5_000,
      payments: 100,
      cadence: 'daily',
      restWeekday: 6,
      agreementDate: '2026-11-30',
    };
    assert.equal(validateTerms(ok), null);
    assert.match(validateTerms({ ...ok, cashPriceKes: 0 }) ?? '', /cash price/);
    assert.match(validateTerms({ ...ok, cashPriceKes: 1.5 }) ?? '', /cash price/);
    assert.match(validateTerms({ ...ok, depositPercent: 2 }) ?? '', /deposit/);
    assert.match(validateTerms({ ...ok, financeChargeKes: -1 }) ?? '', /finance charge/);
    assert.match(validateTerms({ ...ok, payments: 3 }) ?? '', /payments/);
    assert.match(validateTerms({ ...ok, cadence: 'monthly' as never }) ?? '', /daily or weekly/);
    assert.match(validateTerms({ ...ok, cadence: 'weekly' }) ?? '', /rest day/);
    assert.match(validateTerms({ ...ok, restWeekday: 9 }) ?? '', /weekday/);
    assert.match(validateTerms({ ...ok, agreementDate: '2026-02-30' }) ?? '', /date/);
    assert.match(
      validateTerms({ ...ok, cashPriceKes: 9_999_999, financeChargeKes: 5 }) ?? '',
      /largest/,
    );
    assert.match(validateTerms({ ...ok, cashPriceKes: 20, payments: 100 }) ?? '', /too small/);
    assert.throws(() => buildSchedule({ ...ok, payments: 3 }), RangeError);
  });
});

describe('due dates and off-days (property tests)', () => {
  const offArb = (t: ContractTerms) =>
    fc
      .uniqueArray(fc.integer({ min: 1, max: t.payments + 40 }), { maxLength: 30 })
      .map((ns) => new Set(ns.map((n) => addDays(t.agreementDate, n))));

  it('due dates strictly increase, skip the rest day and never land on an off-day', () => {
    fc.assert(
      fc.property(
        termsArb.chain((t) => fc.tuple(fc.constant(t), offArb(t))),
        ([t, off]) => {
          const rule = ruleOf(t);
          const dates = dueDates(rule, off, t.payments);
          assert.equal(dates.length, t.payments);
          for (let i = 0; i < dates.length; i += 1) {
            const d = dates[i] as string;
            assert.ok(d > t.agreementDate);
            assert.ok(!off.has(d));
            assert.ok(isCandidate(rule, d));
            if (t.restWeekday !== null) assert.notEqual(weekdayIndex(d), t.restWeekday);
            if (i > 0) assert.ok(d > (dates[i - 1] as string));
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('off-days only shift dates: the final date moves by exactly the number of off-days that were candidates', () => {
    fc.assert(
      fc.property(
        termsArb.chain((t) => fc.tuple(fc.constant(t), offArb(t))),
        ([t, off]) => {
          const rule = ruleOf(t);
          const none = dueDates(rule, new Set(), t.payments);
          const with_ = dueDates(rule, off, t.payments);
          const end = with_[with_.length - 1] as string;
          // Positions 1..n always hold the first n candidates that are not off-days: count them.
          const effective = effectiveOffDays(rule, off).filter((d) => d <= end);
          assert.equal(positionsThrough(rule, off, end), t.payments);
          assert.equal(positionsThrough(rule, new Set(), end), t.payments + effective.length);
          // No due date moves earlier, and a date before the first off-day does not move at all.
          const firstOff = effectiveOffDays(rule, off)[0];
          for (let i = 0; i < none.length; i += 1) {
            assert.ok((with_[i] as string) >= (none[i] as string));
            if (firstOff && (none[i] as string) < firstOff) assert.equal(with_[i], none[i]);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('a garage week on a daily contract with a Sunday rest day moves the end by six paying days', () => {
    const rule: DateRule = { cadence: 'daily', restWeekday: 6, startDate: '2026-11-30' };
    const week = new Set([
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
    ]);
    const before = dueDates(rule, new Set(), 300).at(-1) as string;
    const after = dueDates(rule, week, 300).at(-1) as string;
    assert.equal(effectiveOffDays(rule, week).length, 6, 'the Sunday is not a paying day');
    assert.equal(
      positionsThrough(rule, new Set(), after) - positionsThrough(rule, new Set(), before),
      6,
    );
    assert.ok(after > before);
  });

  it('a weekly contract moves by a whole week for an off-day that falls on a due date', () => {
    const rule: DateRule = { cadence: 'weekly', restWeekday: null, startDate: '2026-11-30' };
    const base = dueDates(rule, new Set(), 10);
    assert.equal(base[0], '2026-12-07');
    const shifted = dueDates(rule, new Set(['2026-12-14']), 10);
    assert.equal(shifted[1], '2026-12-21');
    assert.equal(shifted.at(-1), '2027-02-15');
    const notADueDay = dueDates(rule, new Set(['2026-12-15']), 10);
    assert.deepEqual(notADueDay, base);
  });

  it('days to own never rises when the rider pays ahead, and never falls when an off-day is added', () => {
    fc.assert(
      fc.property(
        termsArb,
        fc.integer({ min: 1, max: 399 }),
        fc.integer({ min: 0, max: 40 }),
        fc.boolean(),
        (t, unpaid, extra, due) => {
          const rule = ruleOf(t);
          const today = addDays(t.agreementDate, 10);
          const u = Math.min(unpaid, t.payments);
          const a = daysToOwn(expectedFinish(u, today, due, rule, new Set()), today);
          const fewer = daysToOwn(expectedFinish(u - 1, today, due, rule, new Set()), today);
          assert.ok(fewer <= a);
          const off = new Set([addDays(today, 1 + (extra % 20))]);
          const withOff = daysToOwn(expectedFinish(u, today, due, rule, off), today);
          assert.ok(withOff >= a);
        },
      ),
    );
  });

  it('days to own is zero when nothing is owed, and counts the first payment today when something is due', () => {
    const rule: DateRule = { cadence: 'daily', restWeekday: 6, startDate: '2026-11-30' };
    assert.equal(expectedFinish(0, '2026-12-05', false, rule, new Set()), null);
    assert.equal(daysToOwn(null, '2026-12-05'), 0);
    assert.equal(expectedFinish(1, '2026-12-05', true, rule, new Set()), '2026-12-05');
    // Sunday 6 December is the rest day: the second payment falls on Monday the 7th.
    assert.equal(expectedFinish(2, '2026-12-05', true, rule, new Set()), '2026-12-07');
    assert.equal(expectedFinish(2, '2026-12-05', false, rule, new Set()), '2026-12-08');
  });
});
