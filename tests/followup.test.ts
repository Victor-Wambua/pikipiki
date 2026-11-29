import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { recordPaper, papersOverview } from '../server/domain/compliance.ts';
import { currentBike } from '../server/domain/contracts.ts';
import { runDay } from '../server/domain/day.ts';
import { callList, recordContact, recordPromise, promisesOf } from '../server/domain/followup.ts';
import { recordPayment } from '../server/domain/ledger.ts';
import { listExceptions, listReminders } from '../server/domain/reports.ts';
import { HttpError } from '../server/lib/errors.ts';
import { AGENT, as, makeContract, openTestDb, ref, seedWorld } from './helpers.ts';

async function setup() {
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
  return { db, w, contractId, bikeId: currentBike(db, contractId).bikeId };
}

describe('the call list, contacts and promises', () => {
  it('lists only contracts that are behind, worst first, with the last contact and the latest promise', async () => {
    const { w, contractId } = await setup();
    assert.equal(callList(w.ctx).length, 0, 'nobody is behind on the agreement day');
    w.ctx.clock.set('2026-12-10');
    recordContact(as(w.ctx, AGENT), {
      contractId,
      channel: 'call',
      outcome: 'no_answer',
      note: 'Left a message',
    });
    recordContact(as(w.ctx, AGENT), {
      contractId,
      channel: 'visit',
      outcome: 'reached',
      note: 'At the stage',
    });
    const list = callList(w.ctx);
    assert.equal(list.length, 1);
    assert.equal(list[0]?.daysLate, 9);
    assert.equal(list[0]?.lastContact?.channel, 'visit');
    assert.equal(list[0]?.lastContact?.outcome, 'reached');
  });

  it('a promise is a record, never money: it changes no balance, and is kept, open or broken by what is paid', async () => {
    const { db, w, contractId } = await setup();
    w.ctx.clock.set('2026-12-10');
    const before = callList(w.ctx)[0]?.outstandingKes;
    recordPromise(as(w.ctx, AGENT), {
      contractId,
      promisedOn: '2026-12-12',
      amountKes: 1_020,
      note: 'Two days',
    });
    assert.equal(callList(w.ctx)[0]?.outstandingKes, before, 'the balance is untouched');
    assert.equal(promisesOf(db, contractId, '2026-12-10')[0]?.status, 'open');
    w.ctx.clock.set('2026-12-11');
    recordPayment(w.ctx, {
      contractId,
      amountKes: 1_020,
      method: 'desk',
      sourceRef: ref(),
      deskRef: 'BK-2',
    });
    assert.equal(promisesOf(db, contractId, '2026-12-11')[0]?.status, 'kept');
    recordPromise(as(w.ctx, AGENT), {
      contractId,
      promisedOn: '2026-12-13',
      amountKes: 5_000,
      note: 'More',
    });
    assert.equal(promisesOf(db, contractId, '2026-12-14')[0]?.status, 'broken');
    assert.throws(
      () =>
        recordPromise(as(w.ctx, AGENT), {
          contractId,
          promisedOn: '2026-12-01',
          amountKes: 1,
          note: '',
        }),
      (e: unknown) => e instanceof HttpError,
    );
  });
});

describe('papers and the lapsed-insurance flag', () => {
  it('lists papers by urgency, drafts reminders at the thresholds, and flags a lapsed insurance once until a new date is recorded', async () => {
    const { w, contractId, bikeId } = await setup();
    const agent = as(w.ctx, AGENT);
    recordPaper(agent, { bikeId, kind: 'insurance', expiresOn: '2026-12-20' });
    recordPaper(agent, { bikeId, kind: 'inspection', expiresOn: '2027-06-01' });
    assert.equal(papersOverview(w.ctx)[0]?.worst, 'expiring');
    w.ctx.clock.set('2026-12-06');
    runDay(w.ctx);
    assert.ok(
      listReminders(w.ctx).some((r) => r.kind === 'papers_expiring' && /insurance/.test(r.body)),
      '14 days before the date a draft is made',
    );
    w.ctx.clock.set('2026-12-21');
    const day = runDay(w.ctx);
    assert.equal(day.flagsRaised, 1);
    assert.equal(
      listExceptions(w.ctx, 'open').filter((e) => e.kind === 'insurance_lapsed').length,
      1,
    );
    assert.ok(listReminders(w.ctx).some((r) => r.kind === 'papers_lapsed'));
    w.ctx.clock.set('2026-12-22');
    runDay(w.ctx);
    assert.equal(
      listExceptions(w.ctx, 'open').filter((e) => e.kind === 'insurance_lapsed').length,
      1,
      'not raised twice for the same date',
    );
    recordPaper(agent, { bikeId, kind: 'insurance', expiresOn: '2027-12-20' });
    assert.equal(
      listExceptions(w.ctx, 'open').filter((e) => e.kind === 'insurance_lapsed').length,
      0,
      'closes itself when the new date is recorded',
    );
    assert.equal(listExceptions(w.ctx, 'resolved').length, 1);
    void contractId;
  });

  it('refuses a date that cannot be right, or an unknown kind', async () => {
    const { w, bikeId } = await setup();
    const agent = as(w.ctx, AGENT);
    assert.throws(
      () => recordPaper(agent, { bikeId, kind: 'insurance', expiresOn: '2035-01-01' }),
      /too far/,
    );
    assert.throws(
      () => recordPaper(agent, { bikeId, kind: 'insurance', expiresOn: '2020-01-01' }),
      /too far/,
    );
    assert.throws(
      () => recordPaper(agent, { bikeId, kind: 'insurance', expiresOn: 'soon' }),
      /date like/,
    );
    assert.throws(
      () => recordPaper(agent, { bikeId, kind: 'tyres' as never, expiresOn: '2027-01-01' }),
      /insurance, inspection or licence/,
    );
    assert.throws(
      () => recordPaper(agent, { bikeId: 999, kind: 'insurance', expiresOn: '2027-01-01' }),
      /could not find/,
    );
  });
});
