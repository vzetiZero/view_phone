import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DeviceHub } from '../src/device-hub.ts';
import { FakeViewer, waitFor } from './helpers/fake-viewer.ts';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

async function setup(opts: ConstructorParameters<typeof DeviceHub>[1] = {}) {
  const fake = new FakeViewer();
  await fake.start();
  const hub = new DeviceHub({ id: 'xs1', name: 'XS 1', url: fake.url, token: fake.token }, { pollMs: 50, closeDelayMs: 100, backoffMs: [50], ...opts });
  cleanup.push(() => fake.stop(), () => hub.stop());
  hub.start();
  await waitFor(() => hub.status().online);
  return { fake, hub };
}

test('status comes from the viewer', async () => {
  const { hub } = await setup();
  const s = hub.status();
  assert.equal(s.state, 'Ready');
  assert.equal(s.phoneName, 'Fake XS Max');
  assert.deepEqual(s.display, { id: 'view-1', width: 414, height: 896, rotation: 0 });
  assert.equal(s.error, null);
});

test('a wrong token shows as an error, not a crash', async () => {
  const { fake, hub } = await setup();
  fake.token = 'changed';
  await waitFor(() => !hub.status().online);
  assert.match(hub.status().error ?? '', /Token/);
});

test('watching opens one stream and delivers frames to subscribers', async () => {
  const { fake, hub } = await setup();
  const got: Buffer[] = [];
  hub.subscribe(j => got.push(j));
  const a = hub.watch();
  const b = hub.watch();
  await waitFor(() => got.length >= 3);
  assert.equal(fake.streams, 1, 'two watchers share one upstream stream');
  assert.equal(got[0][0], 0xff);
  assert.ok(hub.latest());
  a(); b();
});

test('the stream closes after the last watcher leaves', async () => {
  const { fake, hub } = await setup();
  const release = hub.watch();
  await waitFor(() => hub.latest() !== null);
  release();
  release(); // twice is harmless
  await new Promise(r => setTimeout(r, 250));
  const before = hub.latest()!.at;
  await new Promise(r => setTimeout(r, 150));
  assert.equal(hub.latest()!.at, before, 'no frames once closed');
  assert.equal(fake.streams, 1);
});

test('the viewer going away and coming back reconnects on its own', async () => {
  const { fake, hub } = await setup();
  const release = hub.watch();
  await waitFor(() => hub.latest() !== null);
  const port = fake.port;
  await fake.stop();
  await waitFor(() => !hub.status().online);
  assert.notEqual(hub.status().error, null);
  await fake.start(port);
  const t = Date.now();
  await waitFor(() => hub.status().online && (hub.latest()?.at ?? 0) > t, 4000);
  release();
});

test('one phone failing leaves another untouched', async () => {
  const one = await setup();
  const two = await setup();
  const r2 = two.hub.watch();
  await one.fake.stop();
  await waitFor(() => !one.hub.status().online);
  const t = Date.now();
  await waitFor(() => (two.hub.latest()?.at ?? 0) > t);
  assert.equal(two.hub.status().online, true);
  r2();
});

test('keepAlive keeps a claim alive without taking one from someone else', async () => {
  let t = 1_000;
  const { hub } = await setup({ now: () => t, idleMs: 100 });
  assert.deepEqual(hub.claim('an', 's1'), { ok: true });
  t += 80; hub.keepAlive('other');
  t += 30;
  assert.equal(hub.status().holder, null, 'another session does not extend the claim');
  assert.deepEqual(hub.claim('an', 's1'), { ok: true });
  t += 80; hub.keepAlive('s1');
  t += 80;
  assert.equal(hub.holds('s1'), true);
  t += 30;
  assert.equal(hub.holds('s1'), false);
});
