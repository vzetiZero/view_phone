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
import { DeviceWorkflowStore, WorkflowRunner, parseWorkflow } from '../src/workflows.ts';
import { FakeViewer, waitFor } from './helpers/fake-viewer.ts';
import { makeFakeMcp, type FakeMcp } from './helpers/fake-mcp.ts';

let fake: FakeViewer;
let hub: DeviceHub;
let server: http.Server;
let base = '';
let mcp: FakeMcp;
let runner: WorkflowRunner;
let store: DeviceWorkflowStore;
let stateFile: string;

const workflows = [
  parseWorkflow({
    id: 'fb', name: 'Facebook', description: 'lướt bảng tin',
    steps: [{ tool: 'iphone_launch_app', args: { app: 'com.facebook.Facebook' } }, { tool: 'iphone_swipe', args: { from_x: 200, from_y: 700, to_x: 200, to_y: 300 } }],
  }, 'fb'),
  parseWorkflow({ id: 'slow', name: 'Chậm', steps: [{ tool: 'iphone_slow' }, { tool: 'iphone_screenshot' }] }, 'slow'),
  parseWorkflow({ id: 'only2', name: 'Máy 2', steps: [{ tool: 'iphone_tap' }], devices: ['xs2'] }, 'only2'),
];

before(async () => {
  fake = new FakeViewer();
  await fake.start();
  hub = new DeviceHub({ id: 'xs1', name: 'XS 1', url: fake.url, token: fake.token }, { pollMs: 50 });
  hub.start();
  await waitFor(() => hub.status().online);
  mcp = makeFakeMcp(mkdtempSync(join(tmpdir(), 'vp-mcp-')));
  runner = new WorkflowRunner({ workflows, command: mcp.command, args: mcp.args, env: mcp.env, log: () => {} });
  stateFile = join(mkdtempSync(join(tmpdir(), 'vp-state-')), 'device-workflows.json');
  store = new DeviceWorkflowStore(stateFile);
  const pub = mkdtempSync(join(tmpdir(), 'vp-'));
  writeFileSync(join(pub, 'index.html'), '<!doctype html><title>VP</title>');
  writeFileSync(join(pub, 'app.js'), '');
  writeFileSync(join(pub, 'style.css'), '');
  const auth = new Auth([
    { name: 'an', role: 'operator', password: hashPassword('pw-an') },
    { name: 'binh', role: 'operator', password: hashPassword('pw-binh') },
    { name: 'xem', role: 'viewer', password: hashPassword('pw-xem') },
  ]);
  server = http.createServer(createApp({ hubs: [hub], auth, publicDir: pub, secureCookie: false, runner, workflowStore: store, log: () => {} }));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  runner.stopAll();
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

const deviceOf = async (cookie: string) => {
  const v = await (await fetch(base + '/api/devices', { headers: { Cookie: cookie } })).json();
  return v.devices[0];
};

test('the workflow list needs a login and shows steps', async () => {
  assert.equal((await fetch(base + '/api/workflows')).status, 401);
  const cookie = await login('an', 'pw-an');
  const v = await (await fetch(base + '/api/workflows', { headers: { Cookie: cookie } })).json();
  assert.deepEqual(v.workflows.map((w: any) => [w.id, w.stepCount]), [['fb', 2], ['slow', 2], ['only2', 1]]);
  const d = await deviceOf(cookie);
  assert.equal(d.workflow, null);
  assert.equal(d.run, null);
});

test('an operator picks the workflow, it is remembered, and a viewer cannot run it', async () => {
  const an = await login('an', 'pw-an');
  const xem = await login('xem', 'pw-xem');
  assert.equal((await send('PUT', '/api/devices/xs1/workflow', { workflow: 'fb' }, xem)).status, 403);
  assert.equal((await send('PUT', '/api/devices/xs1/workflow', { workflow: 'only2' }, an)).status, 400);
  assert.equal((await send('PUT', '/api/devices/xs1/workflow', { workflow: 'nope' }, an)).status, 404);
  assert.equal((await send('PUT', '/api/devices/xs1/workflow', { workflow: 'fb' }, an)).status, 200);
  assert.equal(store.get('xs1'), 'fb');
  assert.equal(new DeviceWorkflowStore(stateFile).get('xs1'), 'fb');
  assert.equal((await deviceOf(an)).workflow, 'fb');
  assert.equal((await send('POST', '/api/devices/xs1/workflow/run', { workflow: 'fb' }, xem)).status, 403);
});

test('running the chosen workflow sends the taps through MCP and releases control after', async () => {
  const an = await login('an', 'pw-an');
  const r = await send('POST', '/api/devices/xs1/workflow/run', { workflow: 'fb' }, an);
  assert.equal(r.status, 200);
  const st = await runner.wait('xs1');
  assert.equal(st?.state, 'done');
  assert.deepEqual(mcp.calls().map(c => c.name), ['iphone_launch_app', 'iphone_swipe']);
  assert.equal(mcp.calls()[0].udid, fake.udid, 'MCP is pinned to the phone shown by the viewer');
  const d = await deviceOf(an);
  assert.equal(d.run.state, 'done');
  assert.equal(d.holder, null, 'nobody controls the phone after the workflow');
  assert.equal(d.mine, false);
});

test('manual actions are refused while a workflow runs, and another person cannot start one', async () => {
  const an = await login('an', 'pw-an');
  const binh = await login('binh', 'pw-binh');
  assert.equal((await send('POST', '/api/devices/xs1/workflow/run', { workflow: 'slow' }, an)).status, 200);
  await waitFor(() => mcp.calls().some(c => c.name === 'iphone_slow'));
  const during = await send('POST', '/api/devices/xs1/action', { type: 'button', button: 'home' }, an);
  assert.equal(during.status, 409);
  assert.equal((await send('POST', '/api/devices/xs1/control', {}, an)).status, 409);
  const second = await send('POST', '/api/devices/xs1/workflow/run', { workflow: 'fb' }, binh);
  assert.equal(second.status, 409);
  assert.equal((await deviceOf(an)).run.state, 'running');
  assert.equal((await send('POST', '/api/devices/xs1/workflow/stop', {}, an)).status, 200);
  const st = await runner.wait('xs1');
  assert.equal(st?.state, 'stopped');
  assert.equal(mcp.calls().filter(c => c.name === 'iphone_screenshot').length, 0);
  const d = await deviceOf(an);
  assert.equal(d.holder, null);
});

test('a bad workflow id or missing choice is refused', async () => {
  const an = await login('an', 'pw-an');
  store.set('xs1', 'only2');
  assert.equal((await send('POST', '/api/devices/xs1/workflow/run', {}, an)).status, 400);
  assert.equal((await send('POST', '/api/devices/xs1/workflow/run', { workflow: 'nope' }, an)).status, 404);
  assert.equal((await send('PUT', '/api/devices/nope/workflow', { workflow: 'fb' }, an)).status, 404);
});
