import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import {
  assessmentDate,
  effectiveRule,
  feeFor,
  isMissed,
  lastOnTimeDay,
  maxFlat,
  maxTotalCap,
  validateRule,
  type LateFeeRule,
} from '../shared/lateFee.ts';

const ruleArb: fc.Arbitrary<LateFeeRule> = fc
  .record({
    flatKes: fc.integer({ min: 0, max: 100 }),
    capMonthKes: fc.integer({ min: 1, max: 1_000 }),
    capTotalKes: fc.integer({ min: 1, max: 8_000 }),
    graceDays: fc.integer({ min: 0, max: 7 }),
  })
  .filter((r) => validateRule(r) === null);

describe('late fee caps (property tests)', () => {
  it('one fee never exceeds the flat amount, the room left this month or the room left in total', () => {
    fc.assert(
      fc.property(
        ruleArb,
        fc.integer({ min: 0, max: 1_200 }),
        fc.integer({ min: 0, max: 9_000 }),
        (r, m, t) => {
          const f = feeFor(r, m, t);
          assert.ok(f >= 0 && f <= r.flatKes);
          assert.ok(m + f <= Math.max(m, r.capMonthKes));
          assert.ok(t + f <= Math.max(t, r.capTotalKes));
        },
      ),
    );
  });

  it('however many payments are missed, fees together never exceed the monthly cap per month or the total cap', () => {
    fc.assert(
      fc.property(
        ruleArb,
        fc.array(fc.integer({ min: 0, max: 31 }), { maxLength: 400 }),
        (r, perMonth) => {
          // `perMonth` is how many payments are missed in each successive month.
          let total = 0;
          for (const n of perMonth) {
            let month = 0;
            for (let k = 0; k < n; k += 1) {
              const f = feeFor(r, month, total);
              month += f;
              total += f;
            }
            assert.ok(month <= r.capMonthKes);
          }
          assert.ok(total <= r.capTotalKes);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('fees are not lost to rounding: a month yields min(monthly cap, 31 fees) and the total reaches its cap', () => {
    fc.assert(
      fc.property(ruleArb, fc.integer({ min: 1, max: 120 }), (r, months) => {
        let total = 0;
        for (let m = 0; m < months; m += 1) {
          let month = 0;
          for (let k = 0; k < 31; k += 1) {
            const f = feeFor(r, month, total);
            month += f;
            total += f;
          }
        }
        const perMonth = Math.min(r.capMonthKes, 31 * r.flatKes);
        assert.equal(total, r.flatKes === 0 ? 0 : Math.min(r.capTotalKes, months * perMonth));
      }),
      { numRuns: 200 },
    );
  });

  it('no fee when the rule has no flat amount', () => {
    assert.equal(feeFor({ flatKes: 0, capMonthKes: 0, capTotalKes: 0, graceDays: 0 }, 0, 0), 0);
  });

  it('the guardrails clamp a rule that is out of proportion', () => {
    const r = effectiveRule(
      { flatKes: 400, capMonthKes: 9_000, capTotalKes: 90_000, graceDays: 2 },
      150_000,
      510,
    );
    assert.equal(r.capTotalKes, maxTotalCap(150_000));
    assert.equal(r.capTotalKes, 7_500);
    assert.equal(r.flatKes, maxFlat(510));
    assert.equal(r.flatKes, 51);
    assert.ok(r.capMonthKes <= r.capTotalKes);
  });

  it('refuses rules that make no sense', () => {
    assert.match(
      validateRule({ flatKes: -1, capMonthKes: 0, capTotalKes: 0, graceDays: 0 }) ?? '',
      /whole shillings/,
    );
    assert.match(
      validateRule({ flatKes: 20, capMonthKes: 200, capTotalKes: 500, graceDays: 9 }) ?? '',
      /Grace/,
    );
    assert.match(
      validateRule({ flatKes: 20, capMonthKes: 10, capTotalKes: 500, graceDays: 1 }) ?? '',
      /monthly cap/,
    );
    assert.match(
      validateRule({ flatKes: 20, capMonthKes: 200, capTotalKes: 100, graceDays: 1 }) ?? '',
      /total cap/,
    );
    assert.equal(
      validateRule({ flatKes: 20, capMonthKes: 200, capTotalKes: 500, graceDays: 1 }),
      null,
    );
  });
});

describe('grace and the cut-off', () => {
  it('a payment is on time through the last grace day and missed from the next day', () => {
    assert.equal(lastOnTimeDay('2026-12-10', 2), '2026-12-12');
    assert.equal(isMissed('2026-12-10', 2, '2026-12-12'), false);
    assert.equal(isMissed('2026-12-10', 2, '2026-12-13'), true);
    assert.equal(assessmentDate('2026-12-10', 2), '2026-12-13');
    assert.equal(isMissed('2026-12-10', 0, '2026-12-10'), false);
    assert.equal(isMissed('2026-12-10', 0, '2026-12-11'), true);
  });
});
