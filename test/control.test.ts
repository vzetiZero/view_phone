import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DeviceHub } from '../src/device-hub.ts';
import { FakeViewer, waitFor } from './helpers/fake-viewer.ts';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

async function setup() {
  let now = 1_000_000;
  const fake = new FakeViewer();
  await fake.start();
  const hub = new DeviceHub({ id: 'xs1', name: 'XS 1', url: fake.url, token: fake.token }, { pollMs: 60_000, now: () => now });
  cleanup.push(() => fake.stop(), () => hub.stop());
  hub.start();
  await waitFor(() => hub.status().online);
  return { fake, hub, advance: (ms: number) => { now += ms; } };
}

test('only one person controls a phone at a time', async () => {
  const { hub } = await setup();
  assert.deepEqual(hub.claim('an', 's1'), { ok: true });
  assert.deepEqual(hub.claim('binh', 's2'), { ok: false, holder: 'an' });
  assert.equal(hub.status().holder, 'an');
  hub.release('s2'); // not the holder: no effect
  assert.equal(hub.status().holder, 'an');
  hub.release('s1');
  assert.deepEqual(hub.claim('binh', 's2'), { ok: true });
});

test('control is released after 60 s without an action', async () => {
  const { hub, advance } = await setup();
  hub.claim('an', 's1');
  advance(59_000);
  assert.equal(hub.status().holder, 'an');
  advance(2_000);
  assert.equal(hub.status().holder, null);
  assert.deepEqual(hub.claim('binh', 's2'), { ok: true });
});

test('a tap is sent once, with the device and view the viewer expects', async () => {
  const { fake, hub } = await setup();
  hub.claim('an', 's1');
  const r = await hub.act('s1', { type: 'tap', x: 100, y: 200, view: 'view-1' });
  assert.equal(r.ok, true);
  assert.equal(fake.received.length, 1);
  assert.deepEqual(fake.received[0], { name: 'tap', body: { x: 100, y: 200, view: 'view-1' }, device: 'UDID-1', origin: undefined });
});

test('actions without holding control are refused and not sent', async () => {
  const { fake, hub } = await setup();
  hub.claim('an', 's1');
  const r = await hub.act('s2', { type: 'button', button: 'home' });
  assert.equal(r.status, 409);
  assert.match(r.message!, /an đang điều khiển/);
  assert.equal(fake.received.length, 0);
});

test('a tap for an older screen is refused with a clear message', async () => {
  const { fake, hub } = await setup();
  hub.claim('an', 's1');
  const r = await hub.act('s1', { type: 'tap', x: 1, y: 1, view: 'view-0' });
  assert.equal(r.status, 409);
  assert.match(r.message!, /vừa thay đổi/);
  assert.equal(fake.received.length, 0);
});

test('landscape screens refuse touches but still take buttons', async () => {
  const { fake, hub } = await setup();
  fake.display = { id: 'view-2', width: 414, height: 896, rotation: 90 };
  await hub.refresh();
  hub.claim('an', 's1');
  const r = await hub.act('s1', { type: 'tap', x: 1, y: 1, view: 'view-2' });
  assert.equal(r.status, 409);
  assert.match(r.message!, /xoay ngang/);
  assert.equal((await hub.act('s1', { type: 'button', button: 'home' })).ok, true);
});

test('bad input is refused before reaching the phone', async () => {
  const { fake, hub } = await setup();
  hub.claim('an', 's1');
  assert.equal((await hub.act('s1', { type: 'tap', x: 500, y: 10, view: 'view-1' })).status, 400);
  assert.equal((await hub.act('s1', { type: 'tap', x: Number.NaN, y: 10, view: 'view-1' })).status, 400);
  assert.equal((await hub.act('s1', { type: 'type', text: 'x'.repeat(2001) })).status, 400);
  assert.equal((await hub.act('s1', { type: 'type', text: '' })).status, 400);
  assert.equal((await hub.act('s1', { type: 'button', button: 'power' as any })).status, 400);
  assert.equal(fake.received.length, 0);
});

test('a phone that is not ready refuses actions', async () => {
  const { fake, hub } = await setup();
  fake.state = 'NeedsUnlock';
  await hub.refresh();
  hub.claim('an', 's1');
  const r = await hub.act('s1', { type: 'button', button: 'home' });
  assert.equal(r.status, 409);
  assert.match(r.message!, /NeedsUnlock/);
});

test('a failed action is reported and never resent', async () => {
  const { fake, hub } = await setup();
  hub.claim('an', 's1');
  fake.failNext = 409;
  const r = await hub.act('s1', { type: 'tap', x: 10, y: 10, view: 'view-1' });
  assert.equal(r.ok, false);
  assert.equal(r.message, 'fake failure');
  assert.equal(fake.received.length, 1);
});

test('swipe and long press durations are clamped', async () => {
  const { fake, hub } = await setup();
  hub.claim('an', 's1');
  await hub.act('s1', { type: 'swipe', x1: 10, y1: 10, x2: 10, y2: 500, seconds: 99, view: 'view-1' });
  await hub.act('s1', { type: 'long_press', x: 10, y: 10, seconds: 0, view: 'view-1' });
  assert.equal(fake.received[0].body.seconds, 3);
  assert.equal(fake.received[1].body.seconds, 0.3);
});
