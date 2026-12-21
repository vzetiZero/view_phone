import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Auth, hashPassword } from '../src/auth.ts';
import { DeviceHub } from '../src/device-hub.ts';
import { createApp } from '../src/server.ts';
import { isPrivateAddress } from '../src/net.ts';
import { FakeViewer, waitFor } from './helpers/fake-viewer.ts';

let fake: FakeViewer;
let hub: DeviceHub;
let server: http.Server;
let base = '';
let host = '';
const logs: string[] = [];

before(async () => {
  fake = new FakeViewer();
  await fake.start();
  hub = new DeviceHub({ id: 'xs1', name: 'XS 1', url: fake.url, token: fake.token }, { pollMs: 50 });
  hub.start();
  await waitFor(() => hub.status().online);
  const pub = mkdtempSync(join(tmpdir(), 'vp-'));
  writeFileSync(join(pub, 'index.html'), '<!doctype html><title>VP</title>');
  writeFileSync(join(pub, 'app.js'), '');
  writeFileSync(join(pub, 'style.css'), '');
  const auth = new Auth([
    { name: 'an', role: 'operator', password: hashPassword('pw-an') },
    { name: 'xem', role: 'viewer', password: hashPassword('pw-xem') },
  ]);
  server = http.createServer(createApp({ hubs: [hub], auth, publicDir: pub, secureCookie: false, log: l => logs.push(l) }));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  base = `http://${host}`;
});

after(async () => {
  hub.stop();
  server.closeAllConnections();
  await new Promise(r => server.close(r));
  await fake.stop();
});

const post = (path: string, body: unknown, cookie = '', headers: Record<string, string> = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie, ...headers }, body: JSON.stringify(body) });

async function login(name: string, password: string): Promise<string> {
  const r = await post('/api/login', { name, password });
  assert.equal(r.status, 200);
  const c = r.headers.get('set-cookie')!;
  assert.match(c, /HttpOnly/);
  assert.match(c, /SameSite=Strict/);
  return c.split(';')[0];
}

test('the page loads with security headers', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy')!, /default-src 'self'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('the API needs a login', async () => {
  assert.equal((await fetch(base + '/api/devices')).status, 401);
  assert.equal((await fetch(base + '/api/devices/xs1/frame.jpg')).status, 401);
});

test('logging in shows the phones', async () => {
  const cookie = await login('an', 'pw-an');
  const r = await fetch(base + '/api/devices', { headers: { Cookie: cookie } });
  const v = await r.json();
  assert.equal(v.devices.length, 1);
  assert.equal(v.devices[0].state, 'Ready');
  assert.equal(v.devices[0].mine, false);
  assert.equal(JSON.stringify(v).includes(fake.token), false, 'the viewer token never reaches the browser');
});

test('a thumbnail arrives once the stream is up', async () => {
  const cookie = await login('an', 'pw-an');
  const first = await fetch(base + '/api/devices/xs1/frame.jpg', { headers: { Cookie: cookie } });
  assert.ok(first.status === 200 || first.status === 204);
  await waitFor(() => hub.latest() !== null);
  const r = await fetch(base + '/api/devices/xs1/frame.jpg', { headers: { Cookie: cookie } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.equal(new Uint8Array(await r.arrayBuffer())[0], 0xff);
});

test('the live stream is multipart JPEG', async () => {
  const cookie = await login('an', 'pw-an');
  const ctrl = new AbortController();
  const r = await fetch(base + '/api/devices/xs1/stream', { headers: { Cookie: cookie }, signal: ctrl.signal });
  assert.match(r.headers.get('content-type')!, /^multipart\/x-mixed-replace; boundary=vp/);
  const reader = r.body!.getReader();
  const { value } = await reader.read();
  assert.ok(value && value.length > 0);
  ctrl.abort();
});

test('control and a tap go through for an operator', async () => {
  const cookie = await login('an', 'pw-an');
  assert.equal((await post('/api/devices/xs1/control', {}, cookie)).status, 200);
  const r = await post('/api/devices/xs1/action', { type: 'tap', x: 20, y: 30, view: 'view-1' }, cookie);
  assert.equal(r.status, 200);
  assert.deepEqual(fake.received.at(-1)!.body, { x: 20, y: 30, view: 'view-1' });
  const v = await (await fetch(base + '/api/devices', { headers: { Cookie: cookie } })).json();
  assert.equal(v.devices[0].mine, true);
  assert.equal(v.devices[0].holder, 'an');
  const rel = await fetch(base + '/api/devices/xs1/control', { method: 'DELETE', headers: { Origin: base, Cookie: cookie } });
  assert.equal(rel.status, 200);
});

test('a second person gets told who is in control', async () => {
  const a = await login('an', 'pw-an');
  const b = await login('an', 'pw-an'); // same name, another browser
  await post('/api/devices/xs1/control', {}, a);
  const r = await post('/api/devices/xs1/control', {}, b);
  assert.equal(r.status, 409);
  assert.match((await r.json()).message, /an đang điều khiển/);
  await fetch(base + '/api/devices/xs1/control', { method: 'DELETE', headers: { Origin: base, Cookie: a } });
});

test('a view-only account cannot control', async () => {
  const cookie = await login('xem', 'pw-xem');
  assert.equal((await post('/api/devices/xs1/control', {}, cookie)).status, 403);
  assert.equal((await post('/api/devices/xs1/action', { type: 'button', button: 'home' }, cookie)).status, 403);
});

test('requests from another site are refused', async () => {
  const cookie = await login('an', 'pw-an');
  const r = await post('/api/devices/xs1/control', {}, cookie, { Origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  const noOrigin = await fetch(base + '/api/devices/xs1/control', { method: 'DELETE', headers: { Cookie: cookie } });
  assert.equal(noOrigin.status, 403);
});

test('non-JSON posts are refused', async () => {
  const cookie = await login('an', 'pw-an');
  const r = await fetch(base + '/api/devices/xs1/control', { method: 'POST', headers: { Origin: base, Cookie: cookie, 'Content-Type': 'text/plain' }, body: '{}' });
  assert.equal(r.status, 415);
});

test('unknown phones are 404', async () => {
  const cookie = await login('an', 'pw-an');
  assert.equal((await fetch(base + '/api/devices/nope/frame.jpg', { headers: { Cookie: cookie } })).status, 404);
});

test('typed text never appears in the log', async () => {
  const cookie = await login('an', 'pw-an');
  await post('/api/devices/xs1/control', {}, cookie);
  await post('/api/devices/xs1/action', { type: 'type', text: 'mat-khau-bi-mat' }, cookie);
  assert.equal(logs.some(l => l.includes('mat-khau-bi-mat')), false);
  assert.ok(logs.some(l => l.includes('xs1 type')));
  await fetch(base + '/api/devices/xs1/control', { method: 'DELETE', headers: { Origin: base, Cookie: cookie } });
});

test('logout ends the session and frees control', async () => {
  const cookie = await login('an', 'pw-an');
  await post('/api/devices/xs1/control', {}, cookie);
  assert.equal((await post('/api/logout', {}, cookie)).status, 200);
  assert.equal(hub.status().holder, null);
  assert.equal((await fetch(base + '/api/me', { headers: { Cookie: cookie } })).status, 401);
});

test('wrong passwords are rate limited', async () => {
  let last = 0;
  for (let i = 0; i < 11; i++) last = (await post('/api/login', { name: 'an', password: 'sai' })).status;
  assert.equal(last, 429);
});

test('only private network addresses are allowed', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.20', '100.100.1.1', '::1', '::ffff:192.168.0.5', 'fd12:3456::1', 'fe80::1'])
    assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:4860::8888', '::ffff:1.1.1.1', undefined])
    assert.equal(isPrivateAddress(ip), false, String(ip));
});
