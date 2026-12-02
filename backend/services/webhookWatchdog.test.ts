import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebhookWatchdog } from './webhookWatchdog';

const MINUTE = 60_000;

test('alerts even if no webhook message has ever arrived, then respects cooldown', async () => {
  let now = 0;
  const alerts: Array<number | null> = [];
  const watchdog = createWebhookWatchdog({
    now: () => now, silenceMs: 60 * MINUTE, cooldownMs: 360 * MINUTE,
    sendAlert: async (lastReceivedAt) => { alerts.push(lastReceivedAt); },
  });
  now = 59 * MINUTE;
  await watchdog.check();
  assert.equal(alerts.length, 0);
  now = 60 * MINUTE;
  await watchdog.check();
  assert.deepEqual(alerts, [null]);
  now = 419 * MINUTE;
  await watchdog.check();
  assert.equal(alerts.length, 1);
  now = 420 * MINUTE;
  await watchdog.check();
  assert.equal(alerts.length, 2);
});

test('incoming messages reset the silence window and allow a new incident alert', async () => {
  let now = 0;
  const alerts: Array<number | null> = [];
  const watchdog = createWebhookWatchdog({
    now: () => now, silenceMs: 60 * MINUTE, cooldownMs: 360 * MINUTE,
    sendAlert: async (lastReceivedAt) => { alerts.push(lastReceivedAt); },
  });
  now = 60 * MINUTE;
  await watchdog.check();
  now = 61 * MINUTE;
  watchdog.recordMessage();
  now = 120 * MINUTE;
  await watchdog.check();
  assert.equal(alerts.length, 1);
  now = 121 * MINUTE;
  await watchdog.check();
  assert.deepEqual(alerts, [null, 61 * MINUTE]);
});

test('failed email delivery retries after five minutes instead of waiting for cooldown', async () => {
  let now = 0;
  let attempts = 0;
  const watchdog = createWebhookWatchdog({
    now: () => now, silenceMs: MINUTE, cooldownMs: 360 * MINUTE,
    sendAlert: async () => {
      attempts++;
      if (attempts === 1) throw new Error('Email unavailable');
    },
  });
  now = MINUTE;
  await assert.rejects(watchdog.check(), /Email unavailable/);
  now = 5 * MINUTE;
  await watchdog.check();
  assert.equal(attempts, 1);
  now = 6 * MINUTE;
  await watchdog.check();
  assert.equal(attempts, 2);
});

test('overlapping checks send only one email and messages during delivery reset the timer', async () => {
  let now = 0;
  let attempts = 0;
  let complete: () => void;
  const watchdog = createWebhookWatchdog({
    now: () => now, silenceMs: MINUTE, cooldownMs: 360 * MINUTE,
    sendAlert: () => {
      attempts++;
      return new Promise<void>((resolve) => { complete = resolve; });
    },
  });
  now = MINUTE;
  const firstCheck = watchdog.check();
  await watchdog.check();
  assert.equal(attempts, 1);
  now = 2 * MINUTE;
  watchdog.recordMessage();
  complete();
  await firstCheck;
  now = 3 * MINUTE;
  const secondCheck = watchdog.check();
  assert.equal(attempts, 2);
  complete();
  await secondCheck;
});
