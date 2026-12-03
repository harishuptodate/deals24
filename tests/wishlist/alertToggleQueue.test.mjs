import assert from 'node:assert/strict';
import test from 'node:test';
import { createAlertToggleQueue } from '../../src/hooks/alertToggleQueue.ts';

function setup() {
  const requests = [];
  const changes = [];
  const queue = createAlertToggleQueue((id, active) => new Promise((resolve, reject) => {
    requests.push({ id, active, resolve, reject });
  }), (id, active) => changes.push({ id, active }));
  return { queue, requests, changes };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('updates immediately and coalesces rapid clicks to the final choice', async () => {
  const { queue, requests, changes } = setup();
  const first = queue.set('a', true, false);
  assert.deepEqual(changes, [{ id: 'a', active: false }]);
  const clicks = Array.from({ length: 21 }, (_, i) => queue.set('a', false, i % 2 === 0));
  assert.equal(queue.desired('a'), true);
  assert.equal(requests.length, 1);
  assert.equal(await first, false);
  requests[0].resolve({ active: false });
  await tick();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].active, true);
  assert.equal(changes.at(-1).active, true, 'old response must not flicker the switch');
  requests[1].resolve({ active: true });
  assert.deepEqual(await Promise.all(clicks), [...Array(20).fill(false), true]);
  assert.equal(queue.desired('a'), undefined);
});

test('only reports the latest failure and rolls back to the last confirmed value', async () => {
  const { queue, requests, changes } = setup();
  const first = queue.set('a', true, false);
  const latest = queue.set('a', false, true);
  const rejected = assert.rejects(latest, /failed/);
  requests[0].resolve({ active: false });
  await tick();
  requests[1].reject(new Error('failed'));
  await rejected;
  assert.equal(await first, false);
  assert.equal(changes.at(-1).active, false);
  assert.equal(queue.desired('a'), undefined);
  const retry = queue.set('a', false, true);
  requests[2].resolve({ active: true });
  assert.equal(await retry, true);
});

test('an obsolete failure cannot roll back or reject the latest intent', async () => {
  const { queue, requests, changes } = setup();
  const first = queue.set('a', true, false);
  const latest = queue.set('a', false, true);
  requests[0].reject(new Error('obsolete failure'));
  await tick();
  assert.equal(await first, false);
  assert.equal(changes.at(-1).active, true);
  requests[1].resolve({ active: true });
  assert.equal(await latest, true);
});

test('a failed save restores the original value and releases deletion waiters', async () => {
  const { queue, requests, changes } = setup();
  const result = queue.set('a', true, false);
  const rejected = assert.rejects(result, /offline/);
  const wait = queue.wait('a');
  requests[0].reject(new Error('offline'));
  await rejected;
  await wait;
  assert.equal(changes.at(-1).active, true);
  assert.equal(queue.desired('a'), undefined);
});

test('retries the latest intent even when it matches a failed in-flight value', async () => {
  const { queue, requests } = setup();
  const first = queue.set('a', true, false);
  const middle = queue.set('a', false, true);
  const latest = queue.set('a', true, false);
  requests[0].reject(new Error('lost response'));
  await tick();
  assert.equal(requests[1].active, false);
  requests[1].resolve({ active: false });
  assert.deepEqual(await Promise.all([first, middle, latest]), [false, false, true]);
});

test('different alerts save independently and deletion can wait for all clicks', async () => {
  const { queue, requests } = setup();
  const first = queue.set('a', true, false);
  const latest = queue.set('a', false, true);
  const other = queue.set('b', true, false);
  let settled = false;
  const wait = queue.wait('a').then(() => { settled = true; });
  assert.deepEqual(requests.map((request) => request.id), ['a', 'b']);
  requests[1].resolve({ active: false });
  assert.equal(await other, true);
  requests[0].resolve({ active: false });
  await tick();
  assert.equal(settled, false);
  requests[2].resolve({ active: true });
  await wait;
  assert.equal(settled, true);
  assert.deepEqual(await Promise.all([first, latest]), [false, true]);
});

test('disposing suppresses late results and queued saves, and settles callers', async () => {
  for (const fails of [false, true]) {
    const { queue, requests, changes } = setup();
    const first = queue.set('a', true, false);
    const latest = queue.set('a', false, true);
    const wait = queue.wait('a');
    queue.dispose();
    assert.deepEqual(await Promise.all([first, latest]), [false, false]);
    await wait;
    if (fails) requests[0].reject(new Error('late failure'));
    else requests[0].resolve({ active: false });
    await tick();
    assert.equal(changes.length, 2);
    assert.equal(requests.length, 1);
    assert.equal(await queue.set('a', true, false), false);
  }
});
