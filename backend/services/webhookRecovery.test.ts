import assert from 'node:assert/strict';
import test from 'node:test';
import { claimWebhookRecovery, createWebhookRecovery, requestCoolifyRedeploy, telegramWebhookRequest, type WebhookInfo } from './webhookRecovery';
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
  };
}

test('quiet channels and historical Telegram errors never cause recovery', async () => {
  const f = fixture();
  f.info({ last_error_date: 1, last_error_message: 'Old TLS failure' });
  for (const minute of [1, 60, 360]) { f.at(minute); await f.recovery.check(); }
  assert.deepEqual(f.actions, []);
});

test('missing webhook is repaired immediately; an empty backlog is not claimed as confirmed delivery', async () => {
  const f = fixture();
  f.info({ url: '' });
  await f.recovery.check();
  assert.deepEqual(f.actions, ['register']);
  f.info({ url: URL });
  f.at(1);
  await f.recovery.check();
  assert.match(f.emails.at(-1), /Waiting for an incoming message/);
  assert.deepEqual(f.actions, ['register']);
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
});

test('incoming messages and draining backlog prevent needless redeployment', async () => {
  const f = fixture();
  f.info({ pending_update_count: 10 });
  f.at(2); await f.recovery.check();
  f.at(4); await f.recovery.check();
  assert.deepEqual(f.actions, ['register']);
  f.at(5); f.recovery.recordMessage();
  f.info({ pending_update_count: 0 });
  await f.recovery.check();
  assert.match(f.emails.at(-1), /Delivery resumed/);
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

test('registration and email failures do not prevent the guarded redeploy fallback', async () => {
  const f = fixture();
  f.failRegistration(); f.failEmail(); f.info({ url: '' });
  await f.recovery.check();
  f.at(5); await f.recovery.check();
  assert.deepEqual(f.actions, ['register', 'redeploy']);
});

test('Telegram diagnostic API failures never trigger blind redeployment', async () => {
  const f = fixture();
  f.failInfo();
  await assert.rejects(f.recovery.check(), /Telegram unavailable/);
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
    notify: async () => {},
  });
  const first = recovery.check();
  await recovery.check();
  assert.equal(infoCalls, 1);
  finish({ url: '', pending_update_count: 10 });
  await assert.rejects(first, /MongoDB unavailable/);
  assert.equal(actions, 0);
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
