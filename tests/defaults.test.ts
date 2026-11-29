import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { verifyBooks } from '../server/domain/books.ts';
import { loadContract, feePositions, slotPositions, totalsOf } from '../server/domain/contracts.ts';
import { caseOf, decide, openCase, propose } from '../server/domain/defaults.ts';
import { recordPayment } from '../server/domain/ledger.ts';
import { HttpError } from '../server/lib/errors.ts';
import { all, get } from '../server/db/core.ts';
import {
  AGENT,
  MANAGER,
  MANAGER2,
  as,
  makeContract,
  openTestDb,
  ref,
  seedWorld,
} from './helpers.ts';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof HttpError ? e.code : `other:${(e as Error).message}`;
  }
  return 'none';
};

async function late(days: number) {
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
  w.ctx.clock.set(addDaysTo('2026-11-30', days));
  return { db, w, contractId };
}
const addDaysTo = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe('the default process', () => {
  it('opens only when the oldest payment is 30 or more days late, and only once', async () => {
    const early = await late(10);
    assert.equal(
      code(() => openCase(as(early.w.ctx, AGENT), early.contractId, 'Too soon')),
      'not_late_enough',
    );
    const { w, contractId } = await late(40);
    const id = openCase(as(w.ctx, AGENT), contractId, 'Forty days behind');
    assert.ok(id > 0);
    assert.equal(
      code(() => openCase(as(w.ctx, AGENT), contractId, 'Again')),
      'case_open',
    );
  });

  it('every move needs a proposer and a different approver, and only the approval moves the case', async () => {
    const { db, w, contractId } = await late(40);
    const agent = as(w.ctx, AGENT);
    const id = openCase(agent, contractId, 'Forty days behind');
    assert.equal(caseOf(w.ctx, contractId)?.stage, 'reminder');
    propose(agent, id, { note: 'Reminder sent, formal notice next' });
    assert.equal(caseOf(w.ctx, contractId)?.stage, 'reminder', 'a proposal alone moves nothing');
    assert.equal(
      code(() => propose(agent, id, { note: 'again' })),
      'already_pending',
    );
    assert.equal(
      code(() => decide(agent, id, true, 'self')),
      'forbidden',
      'an agent cannot approve',
    );
    decide(as(w.ctx, MANAGER), id, true, 'Agreed');
    assert.equal(caseOf(w.ctx, contractId)?.stage, 'notice');
    assert.match(caseOf(w.ctx, contractId)?.events.at(-1)?.notice.join(' ') ?? '', /Formal notice/);
    propose(agent, id, { note: 'No answer in two weeks' });
    decide(as(w.ctx, MANAGER), id, true, 'To the committee');
    assert.equal(caseOf(w.ctx, contractId)?.stage, 'committee');
    assert.equal(
      get<{ n: number }>(db, "SELECT COUNT(*) n FROM approvals WHERE subject_type = 'default_case'")
        ?.n,
      2,
    );
  });

  it('the decision waits for a second manager: the one who proposed cannot approve it', async () => {
    const { db, w, contractId } = await late(40);
    const agent = as(w.ctx, AGENT);
    const id = openCase(agent, contractId, 'Forty days behind');
    for (const note of ['one', 'two', 'three']) {
      propose(agent, id, { note });
      decide(as(w.ctx, MANAGER), id, true, 'ok');
    }
    assert.equal(caseOf(w.ctx, contractId)?.stage, 'decision');
    assert.equal(
      code(() =>
        propose(agent, id, { outcome: 'treat_as_defaulted', note: 'Long enough reason here' }),
      ),
      'forbidden',
      'an agent cannot propose the decision',
    );
    assert.equal(
      code(() => propose(as(w.ctx, MANAGER), id, { outcome: 'withdraw', note: 'short' })),
      'unprocessable',
    );
    propose(as(w.ctx, MANAGER), id, {
      outcome: 'treat_as_defaulted',
      note: 'No contact, no payment, committee agreed.',
    });
    const view = caseOf(w.ctx, contractId);
    assert.equal(view?.pending?.outcome, 'treat_as_defaulted');
    assert.equal(view?.status, 'open');
    assert.equal(
      code(() => decide(as(w.ctx, MANAGER), id, true, 'self approval')),
      'forbidden',
    );
    assert.equal(loadContract(db, contractId).status, 'active', 'nothing changed while it waits');
    // The database refuses a self-approval even if the service were bypassed.
    assert.throws(
      () =>
        db
          .prepare(
            "INSERT INTO approvals (subject_type, subject_id, action, proposed_by, decided_by, decision, at) VALUES ('default_case',1,'x',1,1,'approve',0)",
          )
          .run(),
      /CHECK/,
    );
    decide(as(w.ctx, MANAGER2), id, true, 'Second manager agrees');
    assert.equal(loadContract(db, contractId).status, 'defaulted');
    assert.equal(caseOf(w.ctx, contractId)?.status, 'closed');
    assert.equal(caseOf(w.ctx, contractId)?.outcome, 'treat_as_defaulted');
    assert.equal(
      verifyBooks(db).ok,
      true,
      'the balance moved to the defaulted account and the books agree',
    );
    const t = totalsOf(
      loadContract(db, contractId),
      slotPositions(db, loadContract(db, contractId)),
      feePositions(db, contractId),
      0,
    );
    assert.ok(t.outstandingKes > 0, 'a defaulted balance is still owed');
  });

  it('a rejection clears the proposal and records who said no; withdraw and restructure close the case and keep the contract live', async () => {
    const { db, w, contractId } = await late(40);
    const agent = as(w.ctx, AGENT);
    const id = openCase(agent, contractId, 'Forty days behind');
    propose(agent, id, { note: 'Notice please' });
    decide(as(w.ctx, MANAGER), id, false, 'Try a visit first');
    assert.equal(caseOf(w.ctx, contractId)?.pending, null);
    assert.equal(caseOf(w.ctx, contractId)?.stage, 'reminder');
    for (const note of ['x', 'y', 'z']) {
      propose(agent, id, { note: `step ${note}` });
      decide(as(w.ctx, MANAGER), id, true, 'ok');
    }
    propose(as(w.ctx, MANAGER), id, {
      outcome: 'restructure',
      note: 'Agree a longer schedule with the rider.',
    });
    decide(as(w.ctx, MANAGER2), id, true, 'Agreed');
    assert.equal(loadContract(db, contractId).status, 'active');
    assert.equal(caseOf(w.ctx, contractId)?.outcome, 'restructure');
    assert.equal(all(db, 'SELECT id FROM default_events WHERE case_id = ?', id).length >= 7, true);
  });

  it('the process offers nothing that recovers, locks or tracks a bike: every notice says so or says nothing about it', async () => {
    const { w, contractId } = await late(40);
    const agent = as(w.ctx, AGENT);
    const id = openCase(agent, contractId, 'Forty days behind');
    for (const note of ['one', 'two']) {
      propose(agent, id, { note });
      decide(as(w.ctx, MANAGER), id, true, 'ok');
    }
    const text = (caseOf(w.ctx, contractId)?.events ?? []).map((e) => e.notice.join(' ')).join(' ');
    assert.doesNotMatch(text, /repossess|seize|immobilis|engine|GPS|track the bike down/i);
    assert.match(text, /does not track or lock/);
    const tables = all<{ name: string }>(
      w.ctx.db,
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    ).map((r) => r.name);
    const columns = tables.flatMap((t) =>
      all<{ name: string }>(w.ctx.db, `SELECT name FROM pragma_table_info('${t}')`).map(
        (c) => c.name,
      ),
    );
    assert.doesNotMatch(
      [...tables, ...columns].join(' '),
      /\b(locations?|latitude|longitude|gps|repossess\w*|immobili\w*|trackers?|geo\w*)\b/i,
      'no table or column could hold a position or a recovery',
    );
  });
});
