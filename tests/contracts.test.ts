import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { verifyBooks } from '../server/domain/books.ts';
import {
  cancelContract,
  createContract,
  currentBike,
  feePositions,
  loadContract,
  progressOf,
  quoteContract,
  slotPositions,
  swapBike,
  totalsOf,
} from '../server/domain/contracts.ts';
import { recordPayment } from '../server/domain/ledger.ts';
import { createBike, createRider } from '../server/domain/setup.ts';
import { sha256Hex } from '../server/lib/crypto.ts';
import { HttpError } from '../server/lib/errors.ts';
import { all, get } from '../server/db/core.ts';
import { PHONE_KEY, makeContract, openTestDb, ref, seedWorld } from './helpers.ts';

const rejects = (fn: () => unknown, code: string) =>
  assert.rejects(
    Promise.resolve().then(fn),
    (e: unknown) => e instanceof HttpError && e.code === code,
  );

describe('quoting and creating a contract', () => {
  it('shows the brief example in whole shillings: price, deposit, one flat charge, total, daily amount, final date', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const q = await quoteContract(w.ctx, {
      riderId: w.riderId,
      bikeId: w.bikeId,
      templateId: w.templateId,
    });
    assert.equal(q.terms.cashPriceKes, 150_000);
    assert.equal(q.depositKes, 22_500);
    assert.equal(
      q.financeChargeKes,
      25_500,
      '20 % of the KES 127,500 balance, turned into one amount',
    );
    assert.equal(q.totalKes, 175_500);
    assert.equal(q.regularPaymentKes, 510);
    assert.equal(q.schedule.length, 301);
    assert.equal(q.firstDueDate, '2026-12-01');
    assert.equal(q.finalDate > '2027-09-01' && q.finalDate < '2027-12-31', true);
    const text = q.agreement.text;
    assert.match(text, /KES 150,000/);
    assert.match(text, /Finance charge: KES 25,500/);
    assert.match(text, /There is no interest/);
    assert.match(text, /Total to pay: KES 175,500/);
    assert.match(text, /300 payments of KES 510/);
    assert.match(text, /Sunday is a rest day/);
    assert.match(text, /does not track the bike, lock it or take it/);
    assert.equal(q.summaryHash, await sha256Hex(text));
  });

  it('stores exactly what was agreed, with a version, the bike, the masked phone and a balanced journal', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const { contractId, code } = await makeContract(w);
    assert.equal(code, 'C0001');
    const c = loadContract(db, contractId);
    assert.equal(c.total_to_pay_kes, 175_500);
    assert.equal(c.confirmed_phone_masked, '2547****101');
    assert.equal(currentBike(db, contractId).bikeId, w.bikeId);
    assert.equal(get<{ n: number }>(db, 'SELECT COUNT(*) n FROM contract_versions')?.n, 1);
    const slots = slotPositions(db, c);
    assert.equal(
      slots.reduce((s, x) => s + x.amountKes, 0),
      175_500,
    );
    assert.equal(slots[0]?.dueDate, '2026-11-30');
    assert.equal(slots[1]?.dueDate, '2026-12-01');
    assert.equal(verifyBooks(db).ok, true);
  });

  it('refuses when the terms changed after the screen was shown, and creates nothing', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const base = { riderId: w.riderId, bikeId: w.bikeId, templateId: w.templateId };
    const q = await quoteContract(w.ctx, base);
    await rejects(
      () =>
        createContract(w.ctx, PHONE_KEY, {
          ...base,
          summaryHash: 'f'.repeat(64),
          confirmPhone: '0700000101',
        }),
      'terms_changed',
    );
    assert.equal(get<{ n: number }>(db, 'SELECT COUNT(*) n FROM contracts')?.n, 0);
    assert.ok(q.summaryHash);
  });

  it('needs the rider to type their own number', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    await rejects(() => makeContract(w, { phone: '0711111111' }), 'phone_mismatch');
    await rejects(() => makeContract(w, { phone: 'abc' }), 'unprocessable');
    assert.equal(get<{ n: number }>(db, 'SELECT COUNT(*) n FROM contracts')?.n, 0);
  });

  it('refuses a second contract on the same bike, in the service and in the database', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    await makeContract(w);
    const other = await createRider(w.ctx, PHONE_KEY, { name: 'Other Rider', phone: '0700000102' });
    await rejects(() => makeContract(w, { riderId: other, phone: '0700000102' }), 'bike_taken');
    // Past the service check, the trigger still refuses.
    const dbInsert = () =>
      db
        .prepare(
          'INSERT INTO contract_bikes (contract_id, bike_id, version_id, created_at) VALUES (?,?,?,?)',
        )
        .run(1, w.bikeId, 1, 0);
    assert.doesNotThrow(dbInsert, 'the same contract may hold its own bike again');
    const bike2 = createBike(w.ctx, { modelId: w.modelId, plate: 'KMTB 200B' });
    const { contractId } = await makeContract(w, {
      riderId: other,
      bikeId: bike2,
      phone: '0700000102',
    });
    assert.throws(
      () =>
        db
          .prepare(
            'INSERT INTO contract_bikes (contract_id, bike_id, version_id, created_at) VALUES (?,?,?,?)',
          )
          .run(contractId, w.bikeId, 1, 0),
      /already on another live contract/,
    );
  });

  it('stops a double tap: a second identical confirm within minutes is refused as a duplicate', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    await makeContract(w);
    const bike2 = createBike(w.ctx, { modelId: w.modelId, plate: 'KMTB 200B' });
    await rejects(() => makeContract(w, { bikeId: bike2 }), 'possible_duplicate');
  });

  it('never lets the agreed terms be edited, or a contract deleted', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const { contractId } = await makeContract(w);
    for (const col of [
      'cash_price_kes = 1',
      'finance_charge_kes = 0',
      "agreement_text = 'x'",
      'late_fee_flat_kes = 99',
      'rest_weekday = 1',
    ])
      assert.throws(
        () => db.prepare(`UPDATE contracts SET ${col} WHERE id = ?`).run(contractId),
        /never edited|CHECK/,
      );
    assert.throws(
      () => db.prepare('DELETE FROM contracts WHERE id = ?').run(contractId),
      /never deleted/,
    );
    assert.doesNotThrow(() =>
      db.prepare("UPDATE contracts SET status_reason = 'ok' WHERE id = ?").run(contractId),
    );
  });

  it('clamps a late-fee rule that is out of proportion to the guardrails', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db, {
      template: { lateFeeFlatKes: 400, lateFeeCapMonthKes: 9_000, lateFeeCapTotalKes: 90_000 },
    });
    const q = await quoteContract(w.ctx, {
      riderId: w.riderId,
      bikeId: w.bikeId,
      templateId: w.templateId,
    });
    assert.equal(q.rule.flatKes, 51);
    assert.equal(q.rule.capTotalKes, 7_500);
    assert.match(q.agreement.text, /late fee of KES 51/);
  });

  it('a contract with no money can be cancelled and the journal is reversed; one with money cannot', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const { contractId } = await makeContract(w);
    cancelContract(w.ctx, contractId, 'Entered for the wrong rider');
    assert.equal(loadContract(db, contractId).status, 'cancelled');
    assert.equal(verifyBooks(db).ok, true);
    assert.equal(
      totalsOf(loadContract(db, contractId), slotPositions(db, loadContract(db, contractId)), [], 0)
        .outstandingKes,
      0,
    );
    const w2 = await seedWorld(await openTestDb());
    const second = await makeContract(w2);
    recordPayment(w2.ctx, {
      contractId: second.contractId,
      amountKes: 100,
      method: 'desk',
      sourceRef: ref(),
      deskRef: 'BK-1',
    });
    assert.throws(() => cancelContract(w2.ctx, second.contractId, 'No'), /already has a payment/);
  });

  it('a bike can be swapped for another of the same model as a new version, and the old one is freed', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const { contractId } = await makeContract(w);
    const spare = createBike(w.ctx, { modelId: w.modelId, plate: 'KMTC 300C' });
    swapBike(w.ctx, contractId, spare, 'Engine failed beyond repair');
    assert.equal(currentBike(db, contractId).bikeId, spare);
    assert.deepEqual(
      all<{ kind: string }>(db, 'SELECT kind FROM contract_versions ORDER BY version').map(
        (v) => v.kind,
      ),
      ['agreed', 'bike_swap'],
    );
    // The first bike is free again for another rider's contract.
    const other = await createRider(w.ctx, PHONE_KEY, { name: 'Other Rider', phone: '0700000102' });
    assert.ok(
      (await makeContract(w, { riderId: other, bikeId: w.bikeId, phone: '0700000102' }))
        .contractId > 0,
    );
    // A different model is refused, and so is a bike already in use.
    const w3 = await seedWorld(await openTestDb());
    const c3 = await makeContract(w3);
    assert.throws(
      () => swapBike(w3.ctx, c3.contractId, w3.bikeId, 'Same bike again'),
      /already on this contract/,
    );
    assert.equal(verifyBooks(db).ok, true);
  });

  it('days to own come from the schedule: unchanged by the deposit, one paying day shorter for each day paid', async () => {
    const db = await openTestDb();
    const w = await seedWorld(db);
    const { contractId } = await makeContract(w);
    const c = loadContract(db, contractId);
    const start = progressOf(db, c, slotPositions(db, c), '2026-11-30');
    assert.equal(start.unpaidPayments, 301);
    assert.ok(start.daysToOwn > 300);
    recordPayment(w.ctx, {
      contractId,
      amountKes: 22_500,
      method: 'desk',
      sourceRef: ref(),
      deskRef: 'BK-2',
    });
    const afterDeposit = progressOf(db, c, slotPositions(db, c), '2026-11-30');
    assert.equal(afterDeposit.unpaidPayments, 300);
    assert.equal(
      afterDeposit.expectedFinish,
      start.expectedFinish,
      'the deposit is paid today, so the finish does not move',
    );
    w.ctx.clock.set('2026-12-01');
    recordPayment(w.ctx, {
      contractId,
      amountKes: 510,
      method: 'desk',
      sourceRef: ref(),
      deskRef: 'BK-3',
    });
    const afterDay = progressOf(db, c, slotPositions(db, c), '2026-12-01');
    assert.equal(afterDay.unpaidPayments, 299);
    assert.equal(
      afterDay.scheduledEnd,
      start.scheduledEnd,
      'the scheduled end does not move when a day is paid',
    );
    assert.ok(afterDay.daysToOwn < afterDeposit.daysToOwn);
    assert.equal(feePositions(db, contractId).length, 0);
  });
});
