import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import {
  allocate,
  splitSlotPayment,
  sumAllocated,
  type OpenFee,
  type OpenSlot,
} from '../shared/allocation.ts';
import { addDays } from '../shared/time.ts';

const TODAY = '2026-12-10';

const slotsArb = fc
  .array(
    fc.record({
      dayOffset: fc.integer({ min: -40, max: 40 }),
      principal: fc.integer({ min: 100, max: 800 }),
      charge: fc.integer({ min: 0, max: 200 }),
      paidShare: fc.integer({ min: 0, max: 100 }),
    }),
    { minLength: 0, maxLength: 30 },
  )
  .map((rows) =>
    rows.map((r, i): OpenSlot => {
      const amount = r.principal + r.charge;
      const paid = Math.floor((amount * r.paidShare) / 100);
      return {
        id: i + 1,
        seq: i + 1,
        dueDate: addDays(TODAY, r.dayOffset),
        outstandingKes: amount - paid,
        principalKes: r.principal,
        chargeKes: r.charge,
        paidKes: paid,
      };
    }),
  );
const feesArb = fc
  .array(
    fc.record({
      day: fc.integer({ min: -40, max: 0 }),
      outstanding: fc.integer({ min: 0, max: 100 }),
    }),
    {
      maxLength: 8,
    },
  )
  .map((rows): OpenFee[] =>
    rows.map((r, i) => ({
      id: i + 1,
      outstandingKes: r.outstanding,
      assessedOn: addDays(TODAY, r.day),
    })),
  );

describe('allocation (property tests)', () => {
  it('the allocations plus the credit equal the payment, to the shilling', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 40_000 }), slotsArb, feesArb, (pay, slots, fees) => {
        const r = allocate({ paymentKes: pay, today: TODAY, slots, fees });
        assert.equal(sumAllocated(r.allocations) + r.creditKes, pay);
      }),
      { numRuns: 1000 },
    );
  });

  it('nothing is allocated beyond what a fee or a payment owes, and each target is used once', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 40_000 }), slotsArb, feesArb, (pay, slots, fees) => {
        const r = allocate({ paymentKes: pay, today: TODAY, slots, fees });
        const seen = new Set<string>();
        for (const a of r.allocations) {
          const key = `${a.target}:${a.id}`;
          assert.ok(!seen.has(key));
          seen.add(key);
          const owed =
            a.target === 'fee'
              ? (fees.find((f) => f.id === a.id)?.outstandingKes ?? 0)
              : (slots.find((s) => s.id === a.id)?.outstandingKes ?? 0);
          assert.ok(a.amountKes > 0 && a.amountKes <= owed);
        }
      }),
    );
  });

  it('credit appears only when everything owed is paid', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 80_000 }), slotsArb, feesArb, (pay, slots, fees) => {
        const r = allocate({ paymentKes: pay, today: TODAY, slots, fees });
        if (r.creditKes > 0) {
          const owed =
            slots.reduce((s, x) => s + x.outstandingKes, 0) +
            fees.reduce((s, x) => s + x.outstandingKes, 0);
          assert.equal(sumAllocated(r.allocations), owed);
        }
      }),
    );
  });

  it('follows the fixed order: fees, then the oldest day owed, then days ahead in date order', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20_000 }), slotsArb, feesArb, (pay, slots, fees) => {
        const r = allocate({ paymentKes: pay, today: TODAY, slots, fees });
        const rank = (a: (typeof r.allocations)[number]): [number, string, number] => {
          if (a.target === 'fee') {
            const f = fees.find((x) => x.id === a.id);
            return [0, f?.assessedOn ?? '', a.id];
          }
          const s = slots.find((x) => x.id === a.id) as OpenSlot;
          return [s.dueDate <= TODAY ? 1 : 2, s.dueDate, s.seq];
        };
        const ranks = r.allocations.map(rank);
        for (let i = 1; i < ranks.length; i += 1) {
          const [a, b] = [
            ranks[i - 1] as [number, string, number],
            ranks[i] as [number, string, number],
          ];
          assert.ok(
            a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] <= b[2]))),
          );
        }
        // Only the last allocation may be partial.
        for (const a of r.allocations.slice(0, -1)) {
          const owed =
            a.target === 'fee'
              ? (fees.find((f) => f.id === a.id)?.outstandingKes ?? 0)
              : (slots.find((s) => s.id === a.id)?.outstandingKes ?? 0);
          assert.equal(a.amountKes, owed);
        }
      }),
    );
  });

  it('a slot is covered price first, then finance charge, and the parts add up', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 800 }),
        fc.integer({ min: 0, max: 200 }),
        fc.integer({ min: 0, max: 1000 }),
        fc.integer({ min: 0, max: 1000 }),
        (principal, charge, paidRaw, addRaw) => {
          const amount = principal + charge;
          const paid = Math.min(paidRaw, amount);
          const add = Math.min(addRaw, amount - paid);
          const s = splitSlotPayment(principal, paid, add);
          assert.equal(s.principalKes + s.chargeKes, add);
          assert.ok(s.principalKes >= 0 && s.chargeKes >= 0);
          if (s.chargeKes > 0)
            assert.ok(paid + s.principalKes >= principal, 'price is covered before the charge');
        },
      ),
    );
    const open: OpenSlot = {
      id: 1,
      seq: 1,
      dueDate: TODAY,
      outstandingKes: 510,
      principalKes: 425,
      chargeKes: 85,
      paidKes: 0,
    };
    const r = allocate({ paymentKes: 510, today: TODAY, slots: [open], fees: [] });
    assert.deepEqual(r.allocations[0], {
      target: 'slot',
      id: 1,
      amountKes: 510,
      principalKes: 425,
      chargeKes: 85,
    });
  });

  it('rejects a payment that is not whole shillings', () => {
    assert.throws(
      () => allocate({ paymentKes: 1.5, today: TODAY, slots: [], fees: [] }),
      RangeError,
    );
    assert.throws(
      () => allocate({ paymentKes: -1, today: TODAY, slots: [], fees: [] }),
      RangeError,
    );
  });

  it('paying ahead pays the earliest future day first, so days to own falls one day at a time', () => {
    const slots: OpenSlot[] = [1, 2, 3].map((n) => ({
      id: n,
      seq: n,
      dueDate: addDays(TODAY, n),
      outstandingKes: 510,
      principalKes: 425,
      chargeKes: 85,
      paidKes: 0,
    }));
    const r = allocate({ paymentKes: 1_020, today: TODAY, slots: [...slots].reverse(), fees: [] });
    assert.deepEqual(
      r.allocations.map((a) => a.id),
      [1, 2],
    );
  });
});
