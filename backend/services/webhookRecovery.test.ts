import assert from 'node:assert/strict';
import test from 'node:test';
import { claimWebhookRecovery, createRecoveryIncidentStore, createWebhookRecovery, describeWebhookCheckFailure, requestCoolifyRedeploy, telegramWebhookRequest, WebhookRecoveryCheckError, type WebhookInfo } from './webhookRecovery';
import WebhookRecovery from '../models/WebhookRecovery';

const MINUTE = 60_000;
const URL = 'https://backend.example/api/telegram/webhook';

function fixture() {
  let time = 0;
  let info: WebhookInfo = { url: URL, pending_update_count: 0 };
  let registerFails = false;
  let infoFails = false;
  let emailFails = false;
  const actions: string[] = [];
  const emails: string[] = [];
  const cooldowns = new Map<string, number>();
  let incident: { startedAt: number; action: 'register' | 'redeploy' } | null = null;
  const make = () => createWebhookRecovery({
    webhookUrl: URL, now: () => time,
    getInfo: async () => {
      if (infoFails) throw new Error('Telegram unavailable');
      return { ...info };
    },
    register: async () => {
      actions.push('register');
      if (registerFails) throw new Error('Registration failed');
    },
    redeploy: async () => { actions.push('redeploy'); },
    incidents: {
      load: async () => incident && { ...incident },
      save: async (startedAt, action) => { incident = { startedAt: incident?.startedAt ?? startedAt, action }; },
      clear: async (startedAt) => { if (incident?.startedAt === startedAt) incident = null; },
    },
    claim: async (action, duration) => {
      if (time < (cooldowns.get(action) ?? 0)) return false;
      cooldowns.set(action, time + duration);
      return true;
    },
    notify: async (message) => {
      if (emailFails) throw new Error('Email unavailable');
      emails.push(message);
    },
  });
  return {
    recovery: make(), make, actions, emails,
    at: (minutes: number) => { time = minutes * MINUTE; },
    info: (value: Partial<WebhookInfo>) => { info = { ...info, ...value }; },
    failRegistration: () => { registerFails = true; },
    failInfo: () => { infoFails = true; },
    failEmail: () => { emailFails = true; },
    restoreEmail: () => { emailFails = false; },
  };
}

test('quiet channels and historical Telegram errors never cause recovery', async () => {
  const f = fixture();
  f.info({ last_error_date: 1, last_error_message: 'Old TLS failure' });
  for (const minute of [1, 60, 360]) { f.at(minute); await f.recovery.check(); }
  assert.deepEqual(f.actions, []);
  assert.deepEqual(f.emails, []);
});

test('missing webhook is repaired immediately; an empty backlog is not claimed as confirmed delivery', async () => {
  const f = fixture();
  f.info({ url: '' });
  await f.recovery.check();
  assert.deepEqual(f.actions, ['register']);
  f.info({ url: URL });
  f.at(1);
  await f.recovery.check();
  assert.deepEqual(f.emails, []);
  assert.deepEqual(f.actions, ['register']);
  f.at(2); f.recovery.recordMessage(); await f.recovery.check();
  assert.equal(f.emails.length, 1);
  assert.match(f.emails[0], /delivery recovered/);
  f.at(3); await f.recovery.check();
  assert.equal(f.emails.length, 1);
});

test('a stuck backlog triggers registration first, then redeploy after five minutes', async () => {
  const f = fixture();
  f.info({ pending_update_count: 10 });
  for (const minute of [1, 2, 3]) { f.at(minute); await f.recovery.check(); }
  assert.deepEqual(f.actions, []);
  f.at(4); await f.recovery.check();
  assert.deepEqual(f.actions, ['register']);
  f.at(8); await f.recovery.check();
  assert.deepEqual(f.actions, ['register']);
  f.at(9); await f.recovery.check();
  assert.deepEqual(f.actions, ['register', 'redeploy']);
  f.at(10); await f.recovery.check();
  assert.deepEqual(f.actions, ['register', 'redeploy']);
  assert.deepEqual(f.emails, []);
});

test('incoming messages and draining backlog prevent needless redeployment', async () => {
  const f = fixture();
  f.info({ pending_update_count: 10 });
  f.at(2); await f.recovery.check();
  f.at(4); await f.recovery.check();
  assert.deepEqual(f.actions, ['register']);
  f.at(5); f.recovery.recordMessage();
  f.info({ pending_update_count: 5 });
  await f.recovery.check();
  assert.equal(f.emails.length, 0);
  f.info({ pending_update_count: 0 });
  await f.recovery.check();
  assert.match(f.emails.at(-1), /delivery recovered/);
  f.at(10); await f.recovery.check();
  assert.deepEqual(f.actions, ['register']);
});

test('decreasing backlog and continuous receipts do not trigger registration', async () => {
  const f = fixture();
  for (let minute = 1; minute <= 10; minute++) {
    f.at(minute); f.info({ pending_update_count: 20 - minute });
    await f.recovery.check();
  }
  assert.deepEqual(f.actions, []);
  for (let minute = 11; minute <= 20; minute++) {
    f.at(minute); f.recovery.recordMessage();
    f.info({ pending_update_count: 20 });
    await f.recovery.check();
  }
  assert.deepEqual(f.actions, []);
});

test('shared cooldown prevents a second redeploy after constructing a new monitor', async () => {
  const f = fixture();
  f.info({ url: '' });
  await f.recovery.check();
  f.at(5); await f.recovery.check();
  assert.equal(f.actions.filter((a) => a === 'redeploy').length, 1);
  const restarted = f.make();
  f.at(6); await restarted.check();
  assert.equal(f.actions.filter((a) => a === 'register').length, 1);
  f.at(16); await restarted.check();
  f.at(22); await restarted.check();
  assert.equal(f.actions.filter((a) => a === 'redeploy').length, 1);
});

test('registration failures do not prevent fallback and action attempts never send emails', async () => {
  const f = fixture();
  f.failRegistration(); f.failEmail(); f.info({ url: '' });
  await f.recovery.check();
  f.at(5); await f.recovery.check();
  assert.deepEqual(f.actions, ['register', 'redeploy']);
  assert.deepEqual(f.emails, []);
});

test('recovery confirmation survives redeployment but startup and an empty backlog alone do not send it', async () => {
  const f = fixture();
  f.info({ url: '' });
  await f.recovery.check();
  f.at(5); await f.recovery.check();
  assert.deepEqual(f.actions, ['register', 'redeploy']);
  const restarted = f.make();
  f.info({ url: URL, pending_update_count: 0 });
  f.at(6); await restarted.check();
  assert.equal(f.emails.length, 0);
  f.at(7); restarted.recordMessage(); await restarted.check();
  assert.equal(f.emails.length, 1);
  assert.match(f.emails[0], /Coolify redeployment/);
  const anotherRestart = f.make();
  f.at(8); anotherRestart.recordMessage(); await anotherRestart.check();
  assert.equal(f.emails.length, 1);
});

test('healthy receipts without a recovery incident never send a confirmation', async () => {
  const f = fixture();
  f.at(60); f.recovery.recordMessage(); await f.recovery.check();
  assert.deepEqual(f.emails, []);
});

test('failed confirmation emails retry after five minutes and clear the incident only after success', async () => {
  const f = fixture();
  f.info({ url: '' }); await f.recovery.check();
  f.info({ url: URL }); f.at(1); f.recovery.recordMessage();
  f.failEmail(); await f.recovery.check();
  assert.equal(f.emails.length, 0);
  f.restoreEmail();
  const restarted = f.make();
  f.at(2); restarted.recordMessage(); await restarted.check();
  assert.equal(f.emails.length, 0);
  f.at(6); await restarted.check();
  assert.equal(f.emails.length, 1);
  f.at(12); await restarted.check();
  assert.equal(f.emails.length, 1);
});

test('incident store preserves the original incident time and clears only that incident', async (t) => {
  const writes: unknown[][] = [];
  const deletes: unknown[][] = [];
  t.mock.method(WebhookRecovery, 'updateOne', async (...args: unknown[]) => { writes.push(args); return {}; });
  t.mock.method(WebhookRecovery, 'deleteOne', async (...args: unknown[]) => { deletes.push(args); return {}; });
  t.mock.method(WebhookRecovery, 'findById', () => ({ lean: async () => ({ startedAt: new Date(1000), action: 'redeploy' }) }));
  const store = createRecoveryIncidentStore('telegram:123:incident');
  assert.deepEqual(await store.load(), { startedAt: 1000, action: 'redeploy' });
  await store.save(1000, 'redeploy');
  assert.deepEqual(writes[0], [
    { _id: 'telegram:123:incident' },
    { $setOnInsert: { startedAt: new Date(1000) }, $set: { action: 'redeploy' } },
    { upsert: true },
  ]);
  await store.clear(1000);
  assert.deepEqual(deletes[0], [{ _id: 'telegram:123:incident', startedAt: new Date(1000) }]);
});

test('Telegram diagnostic API failures never trigger blind redeployment', async () => {
  const f = fixture();
  f.failInfo();
  await assert.rejects(f.recovery.check(), /telegram.getWebhookInfo/);
  f.at(10);
  await assert.rejects(f.recovery.check());
  assert.deepEqual(f.actions, []);
});

test('Mongo cooldown claim uses an atomic expiry predicate and denies an already claimed action', async (t) => {
  const calls: unknown[][] = [];
  t.mock.method(WebhookRecovery, 'updateOne', async (...args: unknown[]) => {
    calls.push(args);
    return { modifiedCount: calls.length === 2 ? 1 : 0 };
  });
  assert.equal(await claimWebhookRecovery('telegram:123:redeploy', 360 * MINUTE), true);
  assert.equal(await claimWebhookRecovery('telegram:123:redeploy', 360 * MINUTE), false);
  assert.deepEqual(calls[0], [
    { _id: 'telegram:123:redeploy' }, { $setOnInsert: { nextAllowedAt: new Date(0) } }, { upsert: true },
  ]);
  const filter = calls[1][0] as { _id: string; nextAllowedAt: { $lte: Date } };
  const update = calls[1][1] as { $set: { nextAllowedAt: Date } };
  assert.equal(filter._id, 'telegram:123:redeploy');
  assert.equal(update.$set.nextAllowedAt.getTime() - filter.nextAllowedAt.$lte.getTime(), 360 * MINUTE);
});

test('a database failure prevents recovery actions and overlapping checks do not duplicate work', async () => {
  let finish: (info: WebhookInfo) => void;
  let infoCalls = 0;
  let actions = 0;
  const recovery = createWebhookRecovery({
    webhookUrl: URL,
    getInfo: () => {
      infoCalls++;
      return new Promise((resolve) => { finish = resolve; });
    },
    register: async () => { actions++; },
    redeploy: async () => { actions++; },
    claim: async () => { throw new Error('MongoDB unavailable'); },
    incidents: { load: async () => null, save: async () => {}, clear: async () => {} },
    notify: async () => {},
  });
  const first = recovery.check();
  await recovery.check();
  assert.equal(infoCalls, 1);
  finish({ url: '', pending_update_count: 10 });
  await assert.rejects(first, /mongodb.cooldown.register/);
  assert.equal(actions, 0);
});

test('diagnostics identify a database read failure independently from Telegram API failures', async () => {
  const recovery = createWebhookRecovery({
    webhookUrl: URL,
    getInfo: async () => ({ url: URL, pending_update_count: 0 }),
    register: async () => { assert.fail('No repair should run'); },
    claim: async () => { assert.fail('No cooldown claim should run'); },
    incidents: {
      load: async () => { throw Object.assign(new Error('mongodb://secret-user:secret-password@host'), { name: 'MongoNetworkError', code: 'ECONNRESET' }); },
      save: async () => {}, clear: async () => {},
    },
    notify: async () => { assert.fail('No email should be sent'); },
  });
  await assert.rejects(recovery.check(), (error) => {
    assert.equal(describeWebhookCheckFailure(error), 'stage=mongodb.incident.load error=MongoNetworkError code=ECONNRESET');
    assert.doesNotMatch(JSON.stringify(error), /secret-user|secret-password/);
    return true;
  });
});

test('transient read-only Telegram status failures retry once and recover', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const failure of ['timeout', 'network', '503']) {
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        if (calls === 1) {
          if (failure === '503') return new Response('<html>Unavailable</html>', { status: 503 });
          if (failure === 'timeout') throw new DOMException('Timed out', 'TimeoutError');
          throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
        }
        return new Response(JSON.stringify({ ok: true, result: { url: URL, pending_update_count: 0 } }));
      };
      assert.deepEqual(await telegramWebhookRequest('fake-token', 'getWebhookInfo'), { url: URL, pending_update_count: 0 });
      assert.equal(calls, 2, failure);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('status retries are bounded, authentication/rate limits are not retried, and mutations are never replayed', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const status of [401, 429, 503]) {
      let calls = 0;
      globalThis.fetch = async () => { calls++; return new Response('Not JSON', { status }); };
      await assert.rejects(telegramWebhookRequest('fake-token', 'getWebhookInfo'), (error) => {
        assert.match(describeWebhookCheckFailure(new WebhookRecoveryCheckError('telegram.getWebhookInfo', error)), new RegExp(`httpStatus=${status}`));
        return true;
      });
      assert.equal(calls, status === 503 ? 2 : 1);
    }
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new TypeError('https://api.telegram.org/botsecret-token/setWebhook'); };
    await assert.rejects(telegramWebhookRequest('fake-token', 'setWebhook'), (error) => {
      assert.equal(describeWebhookCheckFailure(new WebhookRecoveryCheckError('telegram.setWebhook', error)), 'stage=telegram.setWebhook error=TypeError');
      return true;
    });
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test('API requests preserve pending updates, authenticate Coolify and reject provider errors', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      assert.equal(url, 'https://api.telegram.org/botfake-token/setWebhook');
      assert.equal(init.method, 'POST');
      assert.equal(init.redirect, 'error');
      assert.ok(init.signal);
      assert.deepEqual(JSON.parse(String(init.body)), { url: URL, drop_pending_updates: false });
      return new Response(JSON.stringify({ ok: true, result: true }));
    };
    await telegramWebhookRequest('fake-token', 'setWebhook', { url: URL, drop_pending_updates: false });
    globalThis.fetch = async (_url, init) => {
      assert.equal(init.method, 'POST');
      assert.deepEqual(init.headers, { Authorization: 'Bearer fake-token' });
      return new Response('{}');
    };
    await requestCoolifyRedeploy('https://coolify.example/api/v1/deploy?uuid=backend', 'fake-token');
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: false }), { status: 401 });
    await assert.rejects(telegramWebhookRequest('fake-token', 'getWebhookInfo'), /Telegram webhook API request failed/);
    await assert.rejects(requestCoolifyRedeploy('https://coolify.example', 'fake-token'), /Coolify redeploy request failed/);
  } finally { globalThis.fetch = originalFetch; }
});
