import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DeviceWorkflowStore, WorkflowRunner, applyJitter, countSteps, expandSteps, loadWorkflows, parseWorkflow, summarize,
} from '../src/workflows.ts';
import { makeFakeMcp } from './helpers/fake-mcp.ts';
import { waitFor } from './helpers/fake-viewer.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'vp-wf-'));

test('loadWorkflows reads scripts and counts steps after repeats', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'facebook-feed.json'), JSON.stringify({
    name: 'Facebook', description: 'lướt', steps: [{ tool: 'iphone_launch_app', args: { app: 'com.facebook.Facebook' } }, { repeat: 2, steps: [{ tool: 'iphone_swipe' }, { wait: 1 }] }],
  }));
  const list = loadWorkflows(dir);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'facebook-feed');
  assert.deepEqual(summarize(list[0]), { id: 'facebook-feed', name: 'Facebook', description: 'lướt', devices: null, stepCount: 5 });
  assert.deepEqual(loadWorkflows(join(dir, 'khong-co')), []);
});

test('bad scripts are named in an error', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'bad.json'), JSON.stringify({ steps: [{ tool: 'rm -rf' }] }));
  assert.throws(() => loadWorkflows(dir), /bad\.json/);
});

test('parseWorkflow checks fields and limits', () => {
  assert.throws(() => parseWorkflow({ id: 'BAD ID', steps: [{ tool: 'iphone_tap' }] }, 'x'), /id/);
  assert.throws(() => parseWorkflow({ steps: [] }, 'x'), /steps/);
  assert.throws(() => parseWorkflow({ steps: [{ wait: 999 }] }, 'x'), /wait/);
  assert.throws(() => parseWorkflow({ steps: [{ tool: 'iphone_tap', extra: 1 }] }, 'x'), /khóa lạ/);
  assert.throws(() => parseWorkflow({ steps: [{ repeat: 50, steps: [{ repeat: 50, steps: [{ tool: 'iphone_tap' }] }] }] }, 'x'), /quá nhiều bước/);
  const w = parseWorkflow({ steps: [{ tool: 'iphone_tap', args: { x: 1 } }, { wait: { min: 1, max: 2 } }], devices: ['xs1'] }, 'fallback');
  assert.equal(w.id, 'fallback');
  assert.deepEqual(w.devices, ['xs1']);
  assert.equal(countSteps(w.steps), 2);
});

test('expandSteps repeats inner steps in order', () => {
  const flat = expandSteps([{ repeat: 3, steps: [{ tool: 'iphone_swipe' }, { wait: 0.5 }] }, { tool: 'iphone_screenshot' }]);
  assert.equal(flat.length, 7);
  assert.deepEqual(flat.map(s => s.kind), ['tool', 'wait', 'tool', 'wait', 'tool', 'wait', 'tool']);
  assert.deepEqual((flat[0] as any).tool, 'iphone_swipe');
});

test('applyJitter only moves coordinates and stays on screen', () => {
  assert.deepEqual(applyJitter({ from_x: 100, from_y: 50, seconds: 1, text: 'a' }, 10, () => 1), { from_x: 110, from_y: 60, seconds: 1, text: 'a' });
  assert.deepEqual(applyJitter({ x: 3, y: 5 }, 10, () => 0), { x: 0, y: 0 });
  assert.deepEqual(applyJitter({ x: 10, y: 20 }, 0, () => 0), { x: 10, y: 20 });
  assert.deepEqual(applyJitter({ x: 10, y: 20 }, undefined, () => 0), { x: 10, y: 20 });
});

async function setupRunner(steps: unknown[], opts: Record<string, unknown> = {}) {
  const dir = tmp();
  const mcp = makeFakeMcp(dir);
  const workflow = parseWorkflow({ id: 'wf', name: 'Thử', steps }, 'wf');
  const logs: string[] = [];
  const runner = new WorkflowRunner({
    workflows: [workflow],
    command: mcp.command,
    args: mcp.args,
    env: mcp.env,
    log: l => logs.push(l),
    random: () => 0.5,
    ...opts,
  });
  return { mcp, runner, logs };
}

test('the runner calls MCP tools in order and pins the phone with IPHONE_UDID', async () => {
  const { mcp, runner } = await setupRunner([
    { wait: 0.01 },
    { tool: 'iphone_launch_app', args: { app: 'com.facebook.Facebook' } },
    { repeat: 2, steps: [{ tool: 'iphone_swipe', args: { from_x: 207, from_y: 700, to_x: 207, to_y: 280, seconds: 0.35 }, jitter: 20 }] },
    { tool: 'iphone_screenshot' },
  ]);
  const started = runner.start('xs1', 'wf', { udid: 'UDID-9' });
  assert.deepEqual(started, { ok: true });
  const st = await runner.wait('xs1');
  assert.equal(st?.state, 'done');
  assert.equal(st?.total, 5);
  assert.equal(st?.step, 5);
  assert.match(st?.message ?? '', /Xong/);
  assert.equal(runner.isRunning('xs1'), false);
  const calls = mcp.calls();
  assert.deepEqual(calls.map(c => c.name), ['iphone_launch_app', 'iphone_swipe', 'iphone_swipe', 'iphone_screenshot']);
  assert.equal(calls[0].args.app, 'com.facebook.Facebook');
  assert.equal(calls[0].udid, 'UDID-9');
  assert.equal(calls[1].args.from_x, 207, 'random 0.5 means no jitter');
});

test('delay on a tool waits after the tool without adding a step', async () => {
  const slept: number[] = [];
  const { mcp, runner } = await setupRunner([
    { tool: 'iphone_tap', args: { x: 1, y: 2 }, delay: 0.25 },
    { tool: 'iphone_tap', args: { x: 3, y: 4 }, delay: { min: 0.1, max: 0.3 } },
    { tool: 'iphone_screenshot' },
  ], { sleep: async (ms: number) => { slept.push(ms); } });
  assert.equal(runner.start('xs1', 'wf', { udid: 'U' }).ok, true);
  const st = await runner.wait('xs1');
  assert.equal(st?.state, 'done');
  assert.equal(st?.total, 3);
  assert.equal(st?.step, 3);
  assert.equal(mcp.calls().length, 3);
  assert.ok(slept.reduce((a, b) => a + b, 0) >= 350, 'both delays are waited for');
  assert.throws(() => parseWorkflow({ steps: [{ wait: 1, delay: 1 }] }, 'x'), /delay/);
  assert.throws(() => parseWorkflow({ steps: [{ tool: 'iphone_tap', delay: 999 }] }, 'x'), /delay/);
  assert.throws(() => parseWorkflow({ steps: [{ repeat: 2, delay: 1, steps: [{ tool: 'iphone_tap' }] }] }, 'x'), /delay/);
});

test('a failing tool marks the run failed with its message', async () => {
  const { runner, logs } = await setupRunner([{ tool: 'iphone_tap', args: { x: 1, y: 2 } }, { tool: 'iphone_fail' }, { tool: 'iphone_screenshot' }]);
  runner.start('xs1', 'wf');
  const st = await runner.wait('xs1');
  assert.equal(st?.state, 'failed');
  assert.match(st?.message ?? '', /máy từ chối/);
  assert.equal(st?.step, 2);
  assert.ok(logs.some(l => l.includes('failed at step 2/3')));
});

test('stop cancels a running workflow and does not run later steps', async () => {
  const { mcp, runner } = await setupRunner([{ tool: 'iphone_slow' }, { tool: 'iphone_screenshot' }]);
  assert.deepEqual(runner.start('xs1', 'wf'), { ok: true });
  await waitFor(() => mcp.calls().length === 1);
  assert.equal(runner.isRunning('xs1'), true);
  assert.equal(runner.start('xs1', 'wf').ok, false, 'one run at a time per phone');
  assert.equal(runner.stop('xs1'), true);
  const st = await runner.wait('xs1');
  assert.equal(st?.state, 'stopped');
  assert.equal(mcp.calls().length, 1);
  assert.equal(runner.stop('xs1'), false);
});

test('workflows limited to other phones are refused', () => {
  const wf = parseWorkflow({ id: 'only2', steps: [{ tool: 'iphone_tap' }], devices: ['xs2'] }, 'only2');
  const runner = new WorkflowRunner({ workflows: [wf] });
  const r = runner.start('xs1', 'only2');
  assert.equal(r.ok, false);
  assert.equal(r.ok ? 0 : r.status, 400);
  assert.equal(runner.start('xs1', 'nope').ok, false);
});

test('the chosen workflow per phone is saved to disk', () => {
  const file = join(tmp(), 'data', 'device-workflows.json');
  const a = new DeviceWorkflowStore(file);
  assert.equal(a.get('xs1'), null);
  a.set('xs1', 'facebook-feed');
  a.set('xs2', 'other');
  a.set('xs2', null);
  const b = new DeviceWorkflowStore(file);
  assert.equal(b.get('xs1'), 'facebook-feed');
  assert.equal(b.get('xs2'), null);
  assert.equal(new DeviceWorkflowStore(null).get('xs1'), null);
});
