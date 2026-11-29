import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all, get } from '../server/db/core.ts';
import { PIN, rig, type Rig } from './httpHelpers.ts';

const ids = (r: Rig) => ({
  riderId: r.world.riderId,
  bikeId: r.world.bikeId,
  templateId: r.world.templateId,
});

/** The counter: an agent quotes and creates the contract, and records the deposit at the desk. */
async function agree(r: Rig) {
  const agent = await r.client('agent');
  const q = await agent.post('/api/contracts/quote', ids(r));
  assert.equal(q.status, 200);
  const made = await agent.post('/api/contracts', {
    ...ids(r),
    summaryHash: q.body.data.summaryHash,
    confirmPhone: '0700000101',
  });
  assert.equal(made.status, 201);
  const id = made.body.data.contractId as number;
  const dep = await agent.post(`/api/contracts/${id}/desk-payment`, {
    amountKes: q.body.data.depositKes,
    deskRef: 'BK-0001',
  });
  assert.equal(dep.status, 201);
  return { agent, id, quote: q.body.data };
}

describe('headers and the front door', () => {
  it('every response carries the security headers; API responses are never cached', async () => {
    const r = await rig();
    const res = await (await r.client()).get('/api/health');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.doesNotMatch(
      res.headers.get('content-security-policy') ?? '',
      /unsafe-inline|unsafe-eval(?!')/,
    );
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('strict-transport-security') ?? '', /max-age/);
    assert.match(res.headers.get('permissions-policy') ?? '', /geolocation=\(\)/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('x-request-id'));
  });

  it('refuses every protected route without a session', async () => {
    const r = await rig();
    const c = await r.client();
    for (const path of [
      '/api/overview',
      '/api/contracts',
      '/api/contracts/1',
      '/api/audit',
      '/api/exceptions',
      '/api/calls',
      '/api/papers',
      '/api/pay/options',
      '/api/cases',
    ])
      assert.equal((await c.get(path)).status, 401, path);
  });

  it('the session cookie is HttpOnly, Secure and SameSite=Strict', async () => {
    const r = await rig();
    const res = await (await r.client()).post('/api/auth/login', { username: 'manager', pin: PIN });
    const cookie = res.headers.get('set-cookie') ?? '';
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /Secure/i);
    assert.match(cookie, /SameSite=Strict/i);
  });
});

describe('sign-in', () => {
  it('a wrong PIN and an unknown user give the same answer', async () => {
    const r = await rig();
    const a = await (await r.client()).signIn('manager', '000000');
    const b = await (await r.client()).signIn('nobody', '000000');
    assert.equal(a.status, 401);
    assert.deepEqual(a.body, b.body);
  });

  it('locks after five wrong tries, with a plain message and Retry-After, even for the right PIN', async () => {
    const r = await rig();
    const c = await r.client();
    for (let i = 0; i < 5; i += 1) await c.signIn('agent', '111111');
    const locked = await c.signIn('agent', PIN);
    assert.equal(locked.status, 429);
    assert.match(locked.body.error.message, /Wait \d+ seconds/);
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
    r.clock.advance(31_000);
    assert.equal((await c.signIn('agent', PIN)).status, 200);
  });

  it('a session ends after inactivity, with a message that says why, and after logout', async () => {
    const r = await rig();
    const c = await r.client('manager');
    assert.equal((await c.get('/api/auth/me')).status, 200);
    r.clock.advance(21 * 60_000);
    const gone = await c.get('/api/auth/me');
    assert.equal(gone.status, 401);
    assert.equal(gone.body.error.code, 'session_locked');
    const c2 = await r.client('manager');
    await c2.post('/api/auth/logout', {});
    assert.equal((await c2.get('/api/auth/me')).status, 401);
  });

  it('moving the demo clock forward does not sign anyone out (sessions use real time), and is refused outside demo mode', async () => {
    const r = await rig({ demo: true });
    const c = await r.client('manager');
    assert.equal((await c.post('/api/demo/clock', { days: 30 })).status, 200);
    assert.equal((await c.get('/api/auth/me')).status, 200);
    const plain = await rig();
    assert.equal(
      (await (await plain.client('manager')).post('/api/demo/clock', { days: 1 })).status,
      404,
    );
  });
});

describe('CSRF, origin, size and idempotency', () => {
  it('refuses a write without the CSRF token, and one from another origin', async () => {
    const r = await rig();
    const c = await r.client('agent');
    const body = { name: 'Abc Def', phone: '0700000300' };
    assert.equal(
      (await c.call('POST', '/api/riders', body, { 'x-csrf-token': 'wrong-token' })).status,
      403,
    );
    const cross = await c.call('POST', '/api/riders', body, { origin: 'https://evil.example' });
    assert.equal(cross.status, 403);
    assert.match(cross.body.error.message, /another site/);
  });

  it('refuses a body over 1 MB, unknown fields and bad JSON', async () => {
    const r = await rig();
    const c = await r.client('agent');
    assert.equal((await c.call('POST', '/api/riders', 'x'.repeat(1_100_000))).status, 413);
    const unknown = await c.post('/api/riders', {
      name: 'Abc Def',
      phone: '0700000301',
      role: 'manager',
    });
    assert.equal(unknown.status, 400);
    assert.match(unknown.body.error.message, /Unexpected field/);
    assert.equal((await c.call('POST', '/api/riders', '{not json')).status, 400);
  });

  it('a create without an Idempotency-Key is refused; the same key and body returns the first answer once; the same key with another body is refused', async () => {
    const r = await rig();
    const c = await r.client('agent');
    const body = { name: 'Abc Def', phone: '0700000302' };
    const missing = await c.call('POST', '/api/riders', body, { 'idempotency-key': 'short' });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, 'idempotency_key_required');
    const a = await c.call('POST', '/api/riders', body, { 'Idempotency-Key': 'rider-key-0001' });
    const b = await c.call('POST', '/api/riders', body, { 'Idempotency-Key': 'rider-key-0001' });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.equal(b.headers.get('idempotent-replayed'), 'true');
    assert.deepEqual(a.body, b.body);
    assert.equal(all(r.db, "SELECT id FROM riders WHERE name = 'Abc Def'").length, 1);
    const other = await c.call(
      'POST',
      '/api/riders',
      { ...body, name: 'Different Name' },
      { 'Idempotency-Key': 'rider-key-0001' },
    );
    assert.equal(other.status, 409);
  });

  it('five concurrent identical creates make exactly one contract', async () => {
    const r = await rig();
    const agent = await r.client('agent');
    const q = await agent.post('/api/contracts/quote', ids(r));
    const body = { ...ids(r), summaryHash: q.body.data.summaryHash, confirmPhone: '0700000101' };
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        agent.call('POST', '/api/contracts', body, { 'Idempotency-Key': 'same-contract-key' }),
      ),
    );
    assert.deepEqual(new Set(results.map((x) => x.status)), new Set([201]));
    assert.equal(all(r.db, 'SELECT id FROM contracts').length, 1);
  });
});

describe('roles are enforced on the server, not only in the page', () => {
  it('a rider can reach only their own contract and only the rider routes', async () => {
    const r = await rig();
    const { id } = await agree(r);
    const rider = await r.client('rider');
    assert.equal((await rider.get(`/api/contracts/${id}`)).status, 200);
    assert.equal((await rider.get('/api/me/contracts')).body.data.length, 1);
    for (const path of [
      '/api/overview',
      '/api/contracts',
      '/api/audit',
      '/api/riders',
      '/api/exceptions',
      '/api/calls',
      '/api/papers',
      '/api/books',
    ])
      assert.equal((await rider.get(path)).status, 403, path);
    for (const [path, body] of [
      ['/api/contracts/quote', ids(r)],
      [`/api/contracts/${id}/desk-payment`, { amountKes: 100, deskRef: 'BK-X1' }],
      [`/api/contracts/${id}/contacts`, { channel: 'call', outcome: 'reached' }],
      [`/api/contracts/${id}/cases`, { note: 'try it' }],
      [`/api/fees/1/waive`, { reason: 'because' }],
      ['/api/day/run', {}],
    ] as const)
      assert.equal((await rider.post(path, body)).status, 403, path);
  });

  it('a stranger gets the same “not found” for another rider’s contract as for one that does not exist', async () => {
    const r = await rig();
    const { id } = await agree(r);
    const { createRider } = await import('../server/domain/setup.ts');
    const { createUser } = await import('../server/auth.ts');
    const { ctxFor } = await import('./helpers.ts');
    const ctx = ctxFor(r.db, r.clock);
    const other = await createRider(ctx, r.config.phoneHashKey, {
      name: 'Other Rider',
      phone: '0700000444',
    });
    await createUser(ctx, r.config, {
      username: 'other',
      name: 'Other Rider',
      role: 'rider',
      pin: PIN,
      riderId: other,
    });
    const c = await r.client('other');
    const a = await c.get(`/api/contracts/${id}`);
    const b = await c.get('/api/contracts/9999');
    assert.equal(a.status, 404);
    assert.deepEqual(a.body, b.body);
    assert.equal((await c.get(`/api/payments/1/receipt`)).status, 404);
    assert.equal(
      (
        await c.post(`/api/contracts/${id}/off-days`, {
          from: '2026-12-02',
          to: '2026-12-02',
          reason: 'sick',
        })
      ).status,
      404,
    );
  });

  it('an auditor reads everything and changes nothing', async () => {
    const r = await rig();
    const { id } = await agree(r);
    const auditor = await r.client('auditor');
    for (const path of [
      '/api/overview',
      '/api/contracts',
      `/api/contracts/${id}`,
      '/api/audit',
      '/api/exceptions',
      '/api/books',
      '/api/papers',
      '/api/cases',
    ])
      assert.equal((await auditor.get(path)).status, 200, path);
    for (const [path, body] of [
      ['/api/contracts/quote', ids(r)],
      [`/api/contracts/${id}/desk-payment`, { amountKes: 100, deskRef: 'BK-X2' }],
      [`/api/contracts/${id}/off-days`, { from: '2026-12-02', to: '2026-12-02', reason: 'sick' }],
      [`/api/contracts/${id}/papers`, { kind: 'insurance', expiresOn: '2027-01-01' }],
      [
        '/api/pay/requests',
        { contractId: id, amountKes: 100, phone: '0712000111', provider: 'simulator' },
      ],
      ['/api/models', { name: 'Model X', cashPriceKes: 1000 }],
    ] as const)
      assert.equal((await auditor.post(path, body)).status, 403, path);
  });

  it('an agent cannot do what only a manager can: set-up, waive a fee, swap a bike, cancel, resolve exceptions, approve a default step or a reschedule', async () => {
    const r = await rig();
    const { id, agent } = await agree(r);
    for (const [method, path, body] of [
      ['POST', '/api/models', { name: 'Model X', cashPriceKes: 1000 }],
      ['PUT', '/api/financier', { name: 'Changed Name', place: '' }],
      ['POST', '/api/fees/1/waive', { reason: 'because' }],
      ['POST', `/api/contracts/${id}/swap-bike`, { bikeId: 1, reason: 'a good reason' }],
      ['POST', `/api/contracts/${id}/cancel`, { reason: 'mistake' }],
      ['POST', '/api/exceptions/1/resolve', { action: 'dismiss', note: 'no' }],
      ['POST', '/api/cases/1/decide', { approve: true, note: 'yes' }],
      ['POST', '/api/day/run', {}],
    ] as const)
      assert.equal((await agent.call(method, path, body)).status, 403, path);
    const rider = await r.client('rider');
    const ask = await rider.post(`/api/contracts/${id}/reschedule`, {
      newPayments: 400,
      note: 'Slow business',
    });
    assert.equal(ask.status, 201);
    const refuse = await agent.post(`/api/requests/${ask.body.data.id}/decide`, {
      approve: true,
      note: 'ok',
    });
    assert.equal(refuse.status, 403);
    const manager = await r.client('manager');
    assert.equal(
      (
        await manager.post(`/api/requests/${ask.body.data.id}/decide`, {
          approve: true,
          note: 'ok',
        })
      ).status,
      200,
    );
  });
});

describe('the counter and the rider, end to end over HTTP', () => {
  it('an agent agrees a contract, the rider reports a garage week, an agent approves it, the rider pays by prompt, and the receipt shows where the money went', async () => {
    const r = await rig();
    const { id, agent } = await agree(r);
    const rider = await r.client('rider');
    const before = (await rider.get(`/api/contracts/${id}`)).body.data;
    assert.equal(before.contract.totalToPayKes, 175_500);
    assert.equal(before.contract.agreementLines.length > 8, true);

    const ask = await rider.post(`/api/contracts/${id}/off-days`, {
      from: '2026-12-07',
      to: '2026-12-13',
      reason: 'garage',
      note: 'New clutch',
    });
    assert.equal(ask.status, 201);
    assert.equal(
      (
        await rider.post(`/api/requests/${ask.body.data.id}/decide`, {
          approve: true,
          note: 'self',
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await agent.post(`/api/requests/${ask.body.data.id}/decide`, {
          approve: true,
          note: 'Receipt seen',
        })
      ).status,
      200,
    );
    const afterOff = (await rider.get(`/api/contracts/${id}`)).body.data;
    assert.ok(afterOff.progress.scheduledEnd > before.progress.scheduledEnd);

    const started = await rider.post('/api/pay/requests', {
      contractId: id,
      amountKes: 510,
      phone: '0712 000 111',
      provider: 'simulator',
    });
    assert.equal(started.status, 202);
    assert.equal(started.body.data.status, 'pending');
    r.clock.advance(6_000);
    const done = await rider.get(`/api/pay/requests/${started.body.data.id}`);
    assert.equal(done.body.data.status, 'succeeded');
    const receipt = await rider.get(`/api/payments/${done.body.data.paymentId}/receipt`);
    assert.equal(receipt.body.data.amountKes, 510);
    assert.equal(
      receipt.body.data.toBikeKes + receipt.body.data.toChargeKes + receipt.body.data.toLateFeesKes,
      510,
    );
    const after = (await rider.get(`/api/contracts/${id}`)).body.data;
    assert.equal(after.progress.unpaidPayments, before.progress.unpaidPayments - 1);
    assert.ok(after.progress.daysToOwn <= before.progress.daysToOwn + 6);
  });

  it('a desk payment is idempotent by its receipt-book number over HTTP', async () => {
    const r = await rig();
    const { id, agent } = await agree(r);
    const a = await agent.post(`/api/contracts/${id}/desk-payment`, {
      amountKes: 500,
      deskRef: 'BK-0777',
    });
    const b = await agent.post(`/api/contracts/${id}/desk-payment`, {
      amountKes: 500,
      deskRef: 'BK-0777',
    });
    assert.equal(a.status, 201);
    assert.equal(b.status, 200);
    assert.equal(b.body.data.replayed, true);
    assert.equal(all(r.db, "SELECT id FROM payments WHERE desk_ref = 'BK-0777'").length, 1);
    assert.equal(
      (
        await agent.post(`/api/contracts/${id}/desk-payment`, {
          amountKes: 500,
          deskRef: 'bad ref!',
        })
      ).status,
      400,
    );
  });

  it('the audit log records who did what and holds no phone number or PIN', async () => {
    const r = await rig({ demo: true });
    await agree(r);
    const rider = await r.client('rider');
    await rider.post('/api/pay/requests', {
      contractId: 1,
      amountKes: 510,
      phone: '0712 000 111',
      provider: 'simulator',
    });
    const auditor = await r.client('auditor');
    const log = (await auditor.get('/api/audit')).body.data as { action: string; detail: string }[];
    assert.ok(log.some((l) => l.action === 'contract.create'));
    assert.ok(log.some((l) => l.action === 'payment.record'));
    const everything =
      JSON.stringify(log) + JSON.stringify(all(r.db, 'SELECT detail FROM audit_log'));
    assert.doesNotMatch(everything, /0712|0700000101|254712|246810/);
    assert.ok(
      (get<{ n: number }>(r.db, "SELECT COUNT(*) n FROM audit_log WHERE action = 'auth.login'")
        ?.n ?? 0) >= 3,
    );
  });

  it('the books check passes after a full flow', async () => {
    const r = await rig();
    await agree(r);
    const auditor = await r.client('auditor');
    const books = (await auditor.get('/api/books')).body.data;
    assert.equal(books.report.ok, true);
    assert.ok(books.report.checks > 5);
  });
});
