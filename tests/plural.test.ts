import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createOffDayRequest, decideRequest } from '../server/domain/requests.ts';
import { recordPayment } from '../server/domain/ledger.ts';
import { overview, weeklySummary } from '../server/domain/reports.ts';
import { plural } from '../shared/plural.ts';
import { S } from '../web/src/strings.ts';
import { AGENT, MANAGER, as, makeContract, openTestDb, ref, seedWorld } from './helpers.ts';

/** A count of one followed by a plural noun: "1 contracts", "1 receipts", "1 days". */
const WRONG =
  /\b1 (contracts|receipts|days|requests|exceptions|payments|off-days|default cases|riders)\b/;

describe('counts read correctly in the singular', () => {
  it('the helper gives the right form for 0, 1 and many', () => {
    assert.equal(plural(0, 'contract'), '0 contracts');
    assert.equal(plural(1, 'contract'), '1 contract');
    assert.equal(plural(2, 'contract'), '2 contracts');
    assert.equal(plural(1, 'default case'), '1 default case');
    assert.equal(plural(2, 'default case'), '2 default cases');
  });

  it('every count sentence in the interface strings says "1 day", "1 contract", "1 receipt" and so on', () => {
    const text = [
      S.contract.behind(1),
      S.actions.offPreview(1, 1, 1),
      S.pay.after(1, 'KES 510'),
      S.list.daysLate(1),
      S.calls.summary(1, 'KES 100'),
      S.papers.daysLeft(1),
      S.papers.daysLeft(-1),
      S.dashboard.scheduleRate(1),
      S.dashboard.offDaysHint(1),
      S.dashboard.deskCashHint(1),
      S.dashboard.exceptionsHint(1, 1, 1),
    ].join('\n');
    assert.doesNotMatch(text, WRONG);
    assert.match(text, /1 receipt\./);
    assert.match(text, /1 contract is behind/);
    assert.match(text, /On 1 contract\./);
    assert.match(text, /1 request, 1 default case/);
    assert.match(text, /Collection against schedule, last 1 day$/m);
    assert.match(text, /1 day to own/);
    assert.match(S.papers.daysLeft(5), /5 days/);
  });

  it('the weekly summary on a book with one of everything says "1 contract", "1 receipt", "1 off-day"', async () => {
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
    w.ctx.clock.set('2026-12-02');
    const id = createOffDayRequest(as(w.ctx, AGENT), {
      contractId,
      from: '2026-12-02',
      to: '2026-12-02',
      reason: 'sick',
      note: '',
    });
    decideRequest(as(w.ctx, MANAGER), { id, approve: true, note: '' });
    const o = overview(w.ctx);
    assert.equal(o.deskCash.count, 1);
    assert.equal(o.offDays.contracts, 1);
    const text = weeklySummary(w.ctx).lines.join('\n');
    assert.doesNotMatch(text, WRONG);
    assert.match(text, /in 1 receipt,/);
    assert.match(text, /1 off-day on 1 contract\./);
    assert.match(text, /1 to 7 days late: 1 contract\./);
  });
});
