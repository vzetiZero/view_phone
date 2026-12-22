import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentClient, AgentInputError, buildAgentAction } from '../src/agent.ts';
import { Auth, hashPassword } from '../src/auth.ts';
import { DeviceHub } from '../src/device-hub.ts';
import { createApp } from '../src/server.ts';
import { FakeViewer, waitFor } from './helpers/fake-viewer.ts';
import { makeFakeMcp, type FakeMcp } from './helpers/fake-mcp.ts';

let fake: FakeViewer;
let hub: DeviceHub;
let server: http.Server;
let base = '';
let mcp: FakeMcp;
const logs: string[] = [];

before(async () => {
  fake = new FakeViewer();
  await fake.start();
  hub = new DeviceHub({ id: 'xs1', name: 'XS 1', url: fake.url, token: fake.token }, { pollMs: 50 });
  hub.start();
  await waitFor(() => hub.status().online);
  mcp = makeFakeMcp(mkdtempSync(join(tmpdir(), 'vp-agent-')));
  const agent = new AgentClient({ command: mcp.command, args: mcp.args, env: mcp.env });
  const pub = mkdtempSync(join(tmpdir(), 'vp-'));
  writeFileSync(join(pub, 'index.html'), '<!doctype html><title>VP</title>');
  writeFileSync(join(pub, 'app.js'), '');
  writeFileSync(join(pub, 'style.css'), '');
  const auth = new Auth([
    { name: 'an', role: 'operator', password: hashPassword('pw-an') },
    { name: 'xem', role: 'viewer', password: hashPassword('pw-xem') },
  ]);
  server = http.createServer(createApp({ hubs: [hub], auth, publicDir: pub, secureCookie: false, agent, log: l => logs.push(l) }));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  hub.stop();
  server.closeAllConnections();
  await new Promise(r => server.close(r));
  await fake.stop();
});

const send = (method: string, path: string, body: unknown, cookie = '') =>
  fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie }, body: JSON.stringify(body) });

async function login(name: string, password: string): Promise<string> {
  const r = await send('POST', '/api/login', { name, password });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie')!.split(';')[0];
}

test('buildAgentAction accepts only known actions with checked arguments', () => {
  assert.deepEqual(buildAgentAction({ action: 'launch_app', app: 'com.facebook.Facebook' }).tool, 'iphone_launch_app');
  assert.equal(buildAgentAction({ action: 'launch_app', app: 'Facebook' }).args.app, 'Facebook');
  assert.throws(() => buildAgentAction({ action: 'launch_app' }), AgentInputError);
  assert.throws(() => buildAgentAction({ action: 'open_url', url: 'facebook.com' }), /URL/);
  assert.equal(buildAgentAction({ action: 'open_url', url: 'https://example.com' }).tool, 'iphone_open_url');
  assert.equal(buildAgentAction({ action: 'open_url', url: 'fb://profile' }).args.url, 'fb://profile');
  assert.deepEqual(buildAgentAction({ action: 'tap', x: 10.26, y: 20 }).args, { x: 10.3, y: 20 });
  assert.throws(() => buildAgentAction({ action: 'tap', x: -1, y: 2 }), /x/);
  const te = buildAgentAction({ action: 'tap_element', text: 'Cài đặt', kind: 'Button', match: 'contains', scroll: 'down' });
  assert.deepEqual(te, { tool: 'iphone_tap_element', kind: 'action', args: { text: 'Cài đặt', kind: 'Button', match: 'contains', scroll: 'down', max_scrolls: 8 } });
  assert.throws(() => buildAgentAction({ action: 'tap_element', text: '' }), AgentInputError);
  assert.deepEqual(buildAgentAction({ action: 'scroll_collect', until: 'Video', scroll: 'up' }).args, { scroll: 'up', max_scrolls: 8, until: 'Video' });
  assert.deepEqual(buildAgentAction({ action: 'swipe', from_x: 207, from_y: 700, to_x: 207, to_y: 280 }).args, { from_x: 207, from_y: 700, to_x: 207, to_y: 280, seconds: 0.3 });
  assert.throws(() => buildAgentAction({ action: 'press_button', button: 'power' }), /Nút/);
  assert.deepEqual(buildAgentAction({ action: 'type_text', text: 'xin chào', submit: true, replace: true }).args, { text: 'xin chào', submit: true, replace: true });
  assert.deepEqual(buildAgentAction({ action: 'wait_for', text: 'Xong' }).args, { text: 'Xong', timeout: 5 });
  assert.throws(() => buildAgentAction({ action: 'shell', cmd: 'rm' }), /không được hỗ trợ/);
});

test('reading apps and screen elements works for a logged-in user', async () => {
  assert.equal((await send('POST', '/api/devices/xs1/elements', {})).status, 401);
  assert.equal((await fetch(base + '/api/devices/xs1/apps')).status, 401);
  const xem = await login('xem', 'pw-xem');
  const apps = await (await fetch(base + '/api/devices/xs1/apps', { headers: { Cookie: xem } })).json();
  assert.deepEqual(apps.apps[0], { name: 'Facebook', bundleId: 'com.facebook.Facebook' });
  const els = await (await send('POST', '/api/devices/xs1/elements', { filter: 'Cài', limit: 999 }, xem)).json();
  assert.equal(els.elements[0].label, 'Cài đặt');
  assert.equal(els.truncated, false);
  assert.equal(mcp.calls().at(-1)!.name, 'iphone_list_elements');
  assert.deepEqual(mcp.calls().at(-1)!.args, { limit: 150, filter: 'Cài' });
});

test('agent actions need an operator who is in control, and are pinned to the phone', async () => {
  const an = await login('an', 'pw-an');
  const xem = await login('xem', 'pw-xem');
  assert.equal((await send('POST', '/api/devices/xs1/agent', { action: 'open_url', url: 'https://example.com' }, xem)).status, 403);
  assert.equal((await send('POST', '/api/devices/xs1/agent', { action: 'open_url', url: 'https://example.com' }, an)).status, 409);
  assert.equal((await post('/api/devices/xs1/control', {}, an)).status, 200);
  const r = await send('POST', '/api/devices/xs1/agent', { action: 'open_url', url: 'https://example.com' }, an);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ok, true);
  const call = mcp.calls().at(-1)!;
  assert.equal(call.name, 'iphone_open_url');
  assert.equal(call.args.url, 'https://example.com');
  assert.equal(call.udid, fake.udid);
  assert.equal((await send('POST', '/api/devices/xs1/agent', { action: 'tap_element', text: 'Cài đặt', match: 'auto' }, an)).status, 200);
  const bad = await send('POST', '/api/devices/xs1/agent', { action: 'tap_element', text: 'missing' }, an);
  assert.equal(bad.status, 502);
  assert.match((await bad.json()).message, /No element/);
  assert.equal((await send('POST', '/api/devices/xs1/agent', { action: 'nope' }, an)).status, 400);
  await fetch(base + '/api/devices/xs1/control', { method: 'DELETE', headers: { Origin: base, Cookie: an } });
});

test('typed text through the agent is not logged', async () => {
  const an = await login('an', 'pw-an');
  await post('/api/devices/xs1/control', {}, an);
  const r = await send('POST', '/api/devices/xs1/agent', { action: 'type_text', text: 'mat-khau-agent', replace: true }, an);
  assert.equal(r.status, 200);
  assert.equal(logs.some(l => l.includes('mat-khau-agent')), false);
  assert.ok(logs.some(l => l.includes('xs1 agent type_text')));
  assert.equal(mcp.calls().at(-1)!.args.text, 'mat-khau-agent');
  await fetch(base + '/api/devices/xs1/control', { method: 'DELETE', headers: { Origin: base, Cookie: an } });
});

test('agent actions are refused while the phone is not ready', async () => {
  const an = await login('an', 'pw-an');
  await post('/api/devices/xs1/control', {}, an);
  fake.state = 'NeedsUnlock';
  await waitFor(() => hub.status().state === 'NeedsUnlock');
  assert.equal((await send('POST', '/api/devices/xs1/agent', { action: 'open_url', url: 'https://example.com' }, an)).status, 409);
  assert.equal((await send('POST', '/api/devices/xs1/elements', {}, an)).status, 409);
  assert.equal((await fetch(base + '/api/devices/xs1/apps', { headers: { Cookie: an } })).status, 409);
  fake.state = 'Ready';
  await waitFor(() => hub.status().state === 'Ready');
  await fetch(base + '/api/devices/xs1/control', { method: 'DELETE', headers: { Origin: base, Cookie: an } });
});

const post = (path: string, body: unknown, cookie = '') => send('POST', path, body, cookie);
