import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { verifyBooks } from '../server/domain/books.ts';
import {
  creditBalance,
  feePositions,
  loadContract,
  slotPositions,
} from '../server/domain/contracts.ts';
import { runDay } from '../server/domain/day.ts';
import { recordPayment, refundCredit, waiveLateFee } from '../server/domain/ledger.ts';
import { listExceptions, receiptView, resolveException } from '../server/domain/reports.ts';
import { all, get } from '../server/db/core.ts';
import { makeContract, openTestDb, ref, seedWorld } from './helpers.ts';

const money = (db: Awaited<ReturnType<typeof openTestDb>>, sql: string, ...p: number[]) =>
  (get<{ n: number }>(db, sql, ...p) as { n: number }).n;

describe('recording a payment', () => {
  it('is idempotent by source reference, M-Pesa receipt and desk number: the second call changes nothing', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const { contractId } = await makeContract(w);
    const first = recordPayment(w.ctx, {
      contractId,
      amountKes: 22_500,
      method: 'mpesa_prompt',
      sourceRef: 'gw:1',
      mpesaReceipt: 'ABC123',
    });
    assert.equal(first.replayed, false);
    const again = recordPayment(w.ctx, {
      contractId,
      amountKes: 22_500,
      method: 'mpesa_prompt',
      sourceRef: 'gw:1',
    });
    const sameReceipt = recordPayment(w.ctx, {
      contractId,
      amountKes: 22_500,
      method: 'mpesa_prompt',
      sourceRef: 'gw:2',
      mpesaReceipt: 'ABC123',
    });
    assert.equal(again.replayed, true);
    assert.equal(sameReceipt.replayed, true);
    assert.equal(again.receiptNo, first.receiptNo);
    const desk = recordPayment(w.ctx, {
      contractId,
      amountKes: 510,
      method: 'desk',
      sourceRef: 'desk:BK-9',
      deskRef: 'BK-9',
    });
    const deskAgain = recordPayment(w.ctx, {
      contractId,
      amountKes: 510,
      method: 'desk',
      sourceRef: 'desk:other',
      deskRef: 'BK-9',
    });
    assert.equal(deskAgain.paymentId, desk.paymentId);
    assert.equal(money(db, 'SELECT COUNT(*) n FROM payments'), 2);
    assert.equal(verifyBooks(db).ok, true);
  });

  it('applies late fees first, then the oldest day owed, then days ahead, and reports where the money went', async () => {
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
    w.ctx.clock.set('2026-12-05');
    const day = runDay(w.ctx);
    assert.equal(day.feesAssessed, 3, 'Dec 1, 2 and 3 are past their grace day; Dec 4 is not yet');
    assert.equal(day.feesTotalKes, 60);
    const r = recordPayment(w.ctx, {
      contractId,
      amountKes: 600,
      method: 'mpesa_prompt',
      sourceRef: ref(),
      mpesaReceipt: 'R1',
    });
    assert.equal(r.toLateFeesKes, 60);
    assert.equal(r.toBikeKes, 425 + 30, 'price first: all of the first day and 30 of the second');
    assert.equal(r.toChargeKes, 85);
    assert.equal(r.creditKes, 0);
    const c = loadContract(db, contractId);
    const slots = slotPositions(db, c);
    assert.equal(slots[1]?.outstandingKes, 0);
    assert.equal(slots[2]?.paidKes, 30);
    assert.equal(feePositions(db, contractId).filter((f) => f.outstandingKes === 0).length, 3);
    const big = recordPayment(w.ctx, {
      contractId,
      amountKes: 2_040,
      method: 'mpesa_prompt',
      sourceRef: ref(),
      mpesaReceipt: 'R2',
    });
    const ahead = slotPositions(db, c).filter(
      (s) => s.paidKes > 0 && s.dueDate > '2026-12-05',
    ).length;
    assert.ok(big.allocations.length >= 4);
    assert.ok(
      ahead >= 1,
      'once the late days are paid, the rest goes to days ahead, earliest first',
    );
    assert.equal(verifyBooks(db).ok, true);
  });

  it('a payment on the Nairobi day boundary: before 00:00 it is on time, after it it is the next day', async () => {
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
    // Slot 1 is due Tue 1 Dec with a grace day: on time through Wed 2 Dec, fee on Thu 3 Dec at 00:00 Nairobi.
    w.ctx.clock.set('2026-12-02', 23, 59);
    recordPayment(w.ctx, {
      contractId,
      amountKes: 510,
      method: 'mpesa_prompt',
      sourceRef: ref(),
      mpesaReceipt: 'B1',
    });
    w.ctx.clock.set('2026-12-03', 0, 1);
    runDay(w.ctx);
    assert.equal(feePositions(db, contractId).length, 0, 'paid at 23:59, so no fee for slot 1');
    w.ctx.clock.set('2026-12-04', 0, 1);
    runDay(w.ctx);
    assert.equal(
      feePositions(db, contractId).length,
      1,
      'slot 2 (due Wed) is unpaid at the cut-off on Fri 00:00',
    );
  });

  it('an overpayment at the end of the contract is held, queued for a manager, and can be handed back', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db, { price: 5_000, template: { payments: 4 } });
    const { contractId } = await makeContract(w);
    const all1 = recordPayment(w.ctx, {
      contractId,
      amountKes: 5_850,
      method: 'desk',
      sourceRef: ref(),
      deskRef: 'BK-1',
    });
    assert.equal(all1.completed, true);
    assert.equal(loadContract(db, contractId).status, 'completed');
    assert.equal(money(db, 'SELECT COUNT(*) n FROM transfer_notes'), 1);
    const extra = recordPayment(w.ctx, {
      contractId,
      amountKes: 500,
      method: 'mpesa_prompt',
      sourceRef: ref(),
      mpesaReceipt: 'LATE1',
    });
    assert.equal(extra.creditKes, 500);
    assert.equal(creditBalance(db, contractId), 500);
    const open = listExceptions(w.ctx, 'open');
    assert.equal(open.length, 1);
    assert.equal(open[0]?.kind, 'credit_held');
    resolveException(w.ctx, open[0]?.id as number, 'refund', 'Handed back in cash at the office');
    assert.equal(creditBalance(db, contractId), 0);
    assert.equal(listExceptions(w.ctx, 'open').length, 0);
    assert.throws(() => refundCredit(w.ctx, contractId, 'again'), /no credit/);
    assert.equal(verifyBooks(db).ok, true);
    assert.equal(
      money(db, 'SELECT COUNT(*) n FROM transfer_notes'),
      1,
      'one note, however many payments follow',
    );
  });

  it('a sandbox test payment gets its own receipt series and never touches a balance or the journal', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const { contractId } = await makeContract(w);
    const before = money(db, 'SELECT COUNT(*) n FROM journal_entries');
    const t = recordPayment(w.ctx, {
      contractId,
      amountKes: 1,
      method: 'sandbox_test',
      sourceRef: 'gw:sbx:1',
    });
    assert.match(t.receiptNo, /^T-000001$/);
    assert.equal(t.isTest, true);
    assert.equal(money(db, 'SELECT COUNT(*) n FROM allocations'), 0);
    assert.equal(money(db, 'SELECT COUNT(*) n FROM journal_entries'), before);
    const real = recordPayment(w.ctx, {
      contractId,
      amountKes: 510,
      method: 'desk',
      sourceRef: ref(),
      deskRef: 'BK-1',
    });
    assert.match(real.receiptNo, /^R-000001$/);
    assert.throws(
      () =>
        db
          .prepare(
            'INSERT INTO allocations (payment_id, slot_id, amount_kes, principal_kes, charge_kes, created_at) VALUES (?,?,?,?,?,?)',
          )
          .run(t.paymentId, 1, 1, 1, 0, 0),
      /test payment never touches a balance/,
    );
    assert.equal(verifyBooks(db).ok, true);
  });

  it('numbers receipts without gaps and refuses a skipped number', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const { contractId } = await makeContract(w);
    for (let i = 1; i <= 3; i += 1)
      recordPayment(w.ctx, {
        contractId,
        amountKes: 100,
        method: 'desk',
        sourceRef: ref(),
        deskRef: `BK-${i}`,
      });
    assert.deepEqual(
      all<{ no: number }>(db, "SELECT no FROM receipts WHERE series = 'R' ORDER BY no").map(
        (r) => r.no,
      ),
      [1, 2, 3],
    );
    assert.throws(
      () =>
        db
          .prepare(
            "INSERT INTO receipts (series, no, contract_id, payment_id, amount_kes, issued_at) VALUES ('R', 9, 1, 1, 1, 0)",
          )
          .run(),
      /gapless/,
    );
  });

  it('a manager can waive a late fee with a reason, and it leaves the balance and the journal in step', async () => {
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
    w.ctx.clock.set('2026-12-04');
    runDay(w.ctx);
    const fee = feePositions(db, contractId)[0];
    assert.ok(fee);
    assert.equal(waiveLateFee(w.ctx, fee.id, 'Garage week the rider could not report'), 20);
    assert.throws(() => waiveLateFee(w.ctx, fee.id, 'twice'), /already paid or waived/);
    assert.equal(feePositions(db, contractId)[0]?.waivedKes, 20);
    assert.equal(verifyBooks(db).ok, true);
  });

  it('shows the receipt with its breakdown and the balance and days to own now', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const { contractId } = await makeContract(w);
    const r = recordPayment(w.ctx, {
      contractId,
      amountKes: 22_500,
      method: 'desk',
      sourceRef: ref(),
      deskRef: 'BK-1',
    });
    const view = receiptView(w.ctx, r.paymentId);
    assert.equal(view.receiptNo, 'R-000001');
    assert.equal(view.toBikeKes, 22_500);
    assert.equal(view.balanceNowKes, 175_500 - 22_500);
    assert.ok(view.daysToOwnNow > 300);
    assert.equal(view.deskRef, 'BK-1');
  });
});

describe('the database refuses what the service would never do', () => {
  it('refuses UPDATE and DELETE on every append-only table that has rows', async () => {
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
    w.ctx.clock.set('2026-12-04');
    runDay(w.ctx);
    const tables = [
      'contract_versions',
      'contract_bikes',
      'schedule_days',
      'payments',
      'receipts',
      'allocations',
      'fees',
      'journal_entries',
      'journal_lines',
      'audit_log',
      'days',
    ];
    for (const t of tables) {
      assert.ok(money(db, `SELECT COUNT(*) n FROM ${t}`) > 0, `${t} has rows to test`);
      assert.throws(
        () => db.prepare(`UPDATE ${t} SET rowid = rowid`).run(),
        /append-only/,
        `${t} update`,
      );
      assert.throws(() => db.prepare(`DELETE FROM ${t}`).run(), /append-only/, `${t} delete`);
    }
  });

  it('refuses a late fee above the flat amount, the monthly cap or the total cap, on the deposit, or twice on one slot', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const { contractId } = await makeContract(w);
    const slotIds = all<{ id: number }>(
      db,
      'SELECT id FROM schedule_days WHERE contract_id = ? ORDER BY seq',
      contractId,
    ).map((s) => s.id);
    const ins = (slot: number, amount: number, on: string) =>
      db
        .prepare(
          'INSERT INTO fees (contract_id, slot_id, amount_kes, assessed_on, created_at) VALUES (?,?,?,?,?)',
        )
        .run(contractId, slot, amount, on, 0);
    assert.throws(() => ins(slotIds[1] as number, 21, '2026-12-03'), /above the flat amount/);
    assert.throws(
      () => ins(slotIds[0] as number, 20, '2026-12-03'),
      /only be charged on a payment/,
    );
    for (let i = 1; i <= 10; i += 1) ins(slotIds[i] as number, 20, '2026-12-03');
    assert.throws(() => ins(slotIds[11] as number, 20, '2026-12-04'), /monthly cap/);
    assert.throws(() => ins(slotIds[1] as number, 20, '2027-01-04'), /UNIQUE/);
  });

  it('refuses a late fee that would pass the total cap even when each month is within its own cap', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db, { template: { lateFeeCapMonthKes: 20, lateFeeCapTotalKes: 40 } });
    const { contractId } = await makeContract(w);
    const slotIds = all<{ id: number }>(
      db,
      'SELECT id FROM schedule_days WHERE contract_id = ? ORDER BY seq',
      contractId,
    ).map((s) => s.id);
    const ins = (slot: number, on: string) =>
      db
        .prepare(
          'INSERT INTO fees (contract_id, slot_id, amount_kes, assessed_on, created_at) VALUES (?,?,?,?,?)',
        )
        .run(contractId, slot, 20, on, 0);
    ins(slotIds[1] as number, '2026-12-03');
    ins(slotIds[2] as number, '2027-01-03');
    assert.throws(() => ins(slotIds[3] as number, '2027-02-03'), /total cap/);
  });

  it('refuses an allocation beyond its payment or beyond what a payment slot owes', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const { contractId } = await makeContract(w);
    const p = recordPayment(w.ctx, {
      contractId,
      amountKes: 100,
      method: 'desk',
      sourceRef: ref(),
      deskRef: 'BK-1',
    });
    const slot = get<{ id: number }>(
      db,
      'SELECT id FROM schedule_days WHERE contract_id = ? AND seq = 2',
      contractId,
    ) as { id: number };
    assert.throws(
      () =>
        db
          .prepare(
            'INSERT INTO allocations (payment_id, slot_id, amount_kes, principal_kes, charge_kes, created_at) VALUES (?,?,?,?,?,?)',
          )
          .run(p.paymentId, slot.id, 500, 500, 0, 0),
      /allocations exceed the payment/,
    );
    const big = recordPayment(w.ctx, {
      contractId,
      amountKes: 5_000,
      method: 'desk',
      sourceRef: ref(),
      deskRef: 'BK-2',
    });
    assert.throws(
      () =>
        db
          .prepare(
            'INSERT INTO allocations (payment_id, slot_id, amount_kes, principal_kes, charge_kes, created_at) VALUES (?,?,?,?,?,?)',
          )
          .run(big.paymentId, 1, 4_000, 4_000, 0, 0),
      /exceed/,
    );
  });
});
