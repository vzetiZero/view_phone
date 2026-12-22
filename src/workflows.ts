/**
 * Workflows: fixed scripts (JSON files in workflows/) that drive a phone through the iphone-control MCP server.
 * One run at a time per phone. Nothing here schedules or replays recorded input: a workflow only runs when asked.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { McpStdio } from './mcp.ts';

export type WaitSpec = number | { min: number; max: number };

export type WorkflowStep =
  | { tool: string; args?: Record<string, unknown>; jitter?: number; delay?: WaitSpec }
  | { wait: WaitSpec }
  | { repeat: number; steps: WorkflowStep[] };

export interface WorkflowSummary {
  id: string;
  name: string;
  description: string;
  /** Phone ids this workflow is limited to; null means any phone */
  devices: string[] | null;
  stepCount: number;
}

export interface Workflow extends Omit<WorkflowSummary, 'stepCount'> {
  steps: WorkflowStep[];
}

export interface WorkflowRunStatus {
  workflow: string;
  name: string;
  state: 'running' | 'done' | 'failed' | 'stopped';
  /** 1-based index of the step being run (or last run) */
  step: number;
  total: number;
  message: string;
  startedAt: number;
  finishedAt: number | null;
}

const WORKFLOW_ID = /^[a-z0-9-]{1,40}$/;
const DEVICE_ID = /^[a-z0-9-]{1,32}$/;
const TOOL = /^iphone_[a-z_]+$/;
const MAX_EXPANDED_STEPS = 500;

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function nonNegNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function parseWaitSpec(w: unknown): WaitSpec | null {
  if (typeof w === 'number') {
    if (!Number.isFinite(w) || w < 0 || w > 120) return null;
    return w;
  }
  if (isObj(w) && nonNegNumber(w.min) && nonNegNumber(w.max) && w.min <= w.max && w.max <= 120) {
    return { min: w.min, max: w.max };
  }
  return null;
}

function parseStep(raw: unknown, path: string, depth: number): WorkflowStep {
  if (!isObj(raw)) throw new Error(`${path} phải là object`);
  const allowed = ['tool', 'args', 'jitter', 'wait', 'repeat', 'steps', 'delay'];
  const extra = Object.keys(raw).filter(k => !allowed.includes(k));
  if (extra.length) throw new Error(`${path}: khóa lạ "${extra.join('", "')}"`);

  if ('wait' in raw) {
    if ('tool' in raw || 'repeat' in raw || 'steps' in raw || 'args' in raw || 'delay' in raw) throw new Error(`${path}: "wait" không đi chung với "tool"/"repeat"/"delay"`);
    const w = parseWaitSpec(raw.wait);
    if (w === null) throw new Error(`${path}.wait phải là số giây hoặc { "min": ..., "max": ... }`);
    return { wait: w };
  }

  if ('repeat' in raw) {
    if ('tool' in raw) throw new Error(`${path}: "repeat" không đi chung với "tool"`);
    if ('delay' in raw) throw new Error(`${path}: "delay" chỉ đi với "tool"`);
    if (depth > 5) throw new Error(`${path}: lồng "repeat" quá sâu`);
    if (!Number.isInteger(raw.repeat) || (raw.repeat as number) < 1 || (raw.repeat as number) > 50) {
      throw new Error(`${path}.repeat phải là số nguyên 1–50`);
    }
    if (!Array.isArray(raw.steps) || raw.steps.length === 0) throw new Error(`${path}.steps phải là mảng không rỗng`);
    return { repeat: raw.repeat as number, steps: raw.steps.map((s, i) => parseStep(s, `${path}.steps[${i}]`, depth + 1)) };
  }

  if (typeof raw.tool !== 'string' || !TOOL.test(raw.tool)) throw new Error(`${path}.tool phải là tên công cụ bắt đầu bằng "iphone_"`);
  let args: Record<string, unknown> | undefined;
  if (raw.args !== undefined) {
    if (!isObj(raw.args)) throw new Error(`${path}.args phải là object`);
    if (JSON.stringify(raw.args).length > 4000) throw new Error(`${path}.args quá lớn`);
    args = raw.args;
  }
  let jitter: number | undefined;
  if (raw.jitter !== undefined) {
    if (!nonNegNumber(raw.jitter) || raw.jitter > 200) throw new Error(`${path}.jitter phải từ 0 đến 200`);
    jitter = raw.jitter;
  }
  let delay: WaitSpec | undefined;
  if (raw.delay !== undefined) {
    const d = parseWaitSpec(raw.delay);
    if (d === null) throw new Error(`${path}.delay phải là số giây hoặc { "min": ..., "max": ... }`);
    delay = d;
  }
  return { tool: raw.tool, ...(args ? { args } : {}), ...(jitter ? { jitter } : {}), ...(delay !== undefined ? { delay } : {}) };
}

export function parseWorkflow(raw: unknown, fallbackId: string): Workflow {
  if (!isObj(raw)) throw new Error('file phải là một object JSON');
  const id = typeof raw.id === 'string' ? raw.id : fallbackId;
  if (!WORKFLOW_ID.test(id)) throw new Error('id chỉ gồm a-z, 0-9, "-" (tối đa 40 ký tự)');
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
  const description = typeof raw.description === 'string' ? raw.description : '';
  let devices: string[] | null = null;
  if (raw.devices !== undefined && raw.devices !== null) {
    if (!Array.isArray(raw.devices) || raw.devices.some(d => typeof d !== 'string' || !DEVICE_ID.test(d))) {
      throw new Error('devices phải là mảng mã máy (vd: ["xs1"])');
    }
    devices = raw.devices.length ? raw.devices : null;
  }
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) throw new Error('steps phải là mảng không rỗng');
  const steps = raw.steps.map((s, i) => parseStep(s, `steps[${i}]`, 0));
  const count = countSteps(steps);
  if (count > MAX_EXPANDED_STEPS) throw new Error(`quá nhiều bước khi lặp (${count} > ${MAX_EXPANDED_STEPS})`);
  return { id, name, description, devices, steps };
}

export function loadWorkflows(dir: string): Workflow[] {
  if (!existsSync(dir)) return [];
  const out: Workflow[] = [];
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const file of readdirSync(dir).filter(n => n.endsWith('.json')).sort()) {
    try {
      const raw = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      const wf = parseWorkflow(raw, file.replace(/\.json$/, ''));
      if (ids.has(wf.id)) throw new Error(`id "${wf.id}" bị trùng`);
      ids.add(wf.id);
      out.push(wf);
    } catch (e) {
      errors.push(`${file}: ${(e as Error).message}`);
    }
  }
  if (errors.length) throw new Error(`Kịch bản không hợp lệ:\n  ${errors.join('\n  ')}`);
  return out;
}

export function summarize(w: Workflow): WorkflowSummary {
  return { id: w.id, name: w.name, description: w.description, devices: w.devices, stepCount: countSteps(w.steps) };
}

export function countSteps(steps: WorkflowStep[]): number {
  let n = 0;
  for (const s of steps) {
    if ('repeat' in s) n += s.repeat * countSteps(s.steps);
    else n += 1;
  }
  return n;
}

type FlatStep =
  | { kind: 'wait'; wait: WaitSpec }
  | { kind: 'tool'; tool: string; args?: Record<string, unknown>; jitter?: number; delay?: WaitSpec };

export function expandSteps(steps: WorkflowStep[], limit = MAX_EXPANDED_STEPS): FlatStep[] {
  const out: FlatStep[] = [];
  const walk = (list: WorkflowStep[]) => {
    for (const s of list) {
      if (out.length > limit) throw new Error(`Kịch bản quá dài (quá ${limit} bước)`);
      if ('repeat' in s) {
        for (let i = 0; i < s.repeat; i++) walk(s.steps);
      } else if ('wait' in s) {
        out.push({ kind: 'wait', wait: s.wait });
      } else {
        out.push({ kind: 'tool', tool: s.tool, ...(s.args ? { args: s.args } : {}), ...(s.jitter ? { jitter: s.jitter } : {}), ...(s.delay !== undefined ? { delay: s.delay } : {}) });
      }
    }
  };
  walk(steps);
  if (out.length > limit) throw new Error(`Kịch bản quá dài (quá ${limit} bước)`);
  return out;
}

const JITTER_KEYS = ['from_x', 'from_y', 'to_x', 'to_y', 'x', 'y'] as const;

/** Copies tool args, moving coordinates by a random amount within ±jitter points. */
export function applyJitter(args: Record<string, unknown> | undefined, jitter: number | undefined, random: () => number): Record<string, unknown> {
  const out = { ...(args ?? {}) };
  if (!jitter || jitter <= 0) return out;
  for (const key of JITTER_KEYS) {
    const v = out[key];
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = Math.max(0, Math.round((v + (random() * 2 - 1) * jitter) * 10) / 10);
    }
  }
  return out;
}

function shorten(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

// ---------- runner ----------

export interface RunnerOptions {
  workflows: Workflow[];
  /** Command that starts the MCP stdio server. Default: iphone-control mcp --local */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  log?: (line: string) => void;
  callTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
  maxSteps?: number;
}

export interface RunTarget {
  /** Pin the MCP server to this phone (IPHONE_UDID) */
  udid?: string | null;
}

interface ActiveRun {
  deviceId: string;
  workflow: Workflow;
  target: RunTarget;
  status: WorkflowRunStatus;
  cancelled: boolean;
  session: McpStdio | null;
  onFinish?: () => void;
  done: Promise<WorkflowRunStatus>;
  resolveDone: (s: WorkflowRunStatus) => void;
}

export class WorkflowRunner {
  private readonly workflows: Workflow[];
  private readonly byId: Map<string, Workflow>;
  private readonly command: string;
  private readonly args: string[];
  private readonly extraEnv: Record<string, string>;
  private readonly log: (line: string) => void;
  private readonly callTimeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly now: () => number;
  private readonly maxSteps: number;
  private readonly runs = new Map<string, ActiveRun>();
  private readonly statusByDevice = new Map<string, WorkflowRunStatus>();

  constructor(opts: RunnerOptions) {
    this.workflows = opts.workflows;
    this.byId = new Map(opts.workflows.map(w => [w.id, w]));
    this.command = opts.command ?? 'iphone-control';
    this.args = opts.args ?? ['mcp', '--local'];
    this.extraEnv = opts.env ?? {};
    this.log = opts.log ?? ((line: string) => console.log(`${new Date().toISOString()} ${line}`));
    this.callTimeoutMs = opts.callTimeoutMs ?? 120_000;
    this.sleep = opts.sleep ?? ((ms: number) => new Promise(r => setTimeout(r, ms)));
    this.random = opts.random ?? Math.random;
    this.now = opts.now ?? Date.now;
    this.maxSteps = opts.maxSteps ?? MAX_EXPANDED_STEPS;
  }

  list(): WorkflowSummary[] {
    return this.workflows.map(summarize);
  }

  workflow(id: string): Workflow | undefined {
    return this.byId.get(id);
  }

  status(deviceId: string): WorkflowRunStatus | null {
    const s = this.statusByDevice.get(deviceId);
    return s ? { ...s } : null;
  }

  isRunning(deviceId: string): boolean {
    return this.runs.has(deviceId);
  }

  /** Resolves when the current (or last) run of this phone finishes. */
  wait(deviceId: string): Promise<WorkflowRunStatus | null> {
    const active = this.runs.get(deviceId);
    if (active) return active.done;
    return Promise.resolve(this.status(deviceId));
  }

  start(deviceId: string, workflowId: string, target: RunTarget = {}, onFinish?: () => void): { ok: true } | { ok: false; status: number; message: string } {
    const wf = this.byId.get(workflowId);
    if (!wf) return { ok: false, status: 404, message: 'Không có kịch bản này' };
    if (wf.devices && !wf.devices.includes(deviceId)) return { ok: false, status: 400, message: `Kịch bản "${wf.name}" không dành cho máy này` };
    if (this.runs.has(deviceId)) return { ok: false, status: 409, message: 'Máy này đang chạy một kịch bản khác' };

    let resolveDone!: (s: WorkflowRunStatus) => void;
    const done = new Promise<WorkflowRunStatus>(r => { resolveDone = r; });
    const status: WorkflowRunStatus = {
      workflow: wf.id, name: wf.name, state: 'running', step: 0,
      total: countSteps(wf.steps), message: 'Đang chuẩn bị…', startedAt: this.now(), finishedAt: null,
    };
    const active: ActiveRun = { deviceId, workflow: wf, target, status, cancelled: false, session: null, ...(onFinish ? { onFinish } : {}), done, resolveDone };
    this.runs.set(deviceId, active);
    this.statusByDevice.set(deviceId, status);
    this.log(`workflow ${wf.id} started on ${deviceId}`);
    void this.execute(active);
    return { ok: true };
  }

  stop(deviceId: string): boolean {
    const active = this.runs.get(deviceId);
    if (!active) return false;
    active.cancelled = true;
    active.session?.close();
    return true;
  }

  stopAll(): void {
    for (const deviceId of [...this.runs.keys()]) this.stop(deviceId);
  }

  private async pause(active: ActiveRun, ms: number): Promise<void> {
    let left = ms;
    while (left > 0 && !active.cancelled) {
      const chunk = Math.min(left, 200);
      await this.sleep(chunk);
      left -= chunk;
    }
  }

  private async execute(active: ActiveRun): Promise<void> {
    const { deviceId, workflow, target } = active;
    const set = (patch: Partial<WorkflowRunStatus>) => { Object.assign(active.status, patch); };
    let session: McpStdio | null = null;
    let index = 0;
    let total = active.status.total;
    try {
      const flat = expandSteps(workflow.steps, this.maxSteps);
      total = flat.length;
      set({ step: 0, total, message: 'Đang kết nối tới iphone-control…' });

      const env: NodeJS.ProcessEnv = { ...process.env, ...this.extraEnv, IPHONE_CONTROL_LANG: 'en' };
      if (target.udid) env.IPHONE_UDID = target.udid;
      session = new McpStdio(this.command, this.args, env, this.callTimeoutMs);
      active.session = session;
      await session.initialize();

      for (const step of flat) {
        if (active.cancelled) break;
        index++;
        if (step.kind === 'wait') {
          const secs = typeof step.wait === 'number'
            ? step.wait
            : step.wait.min + this.random() * (step.wait.max - step.wait.min);
          set({ step: index, message: `Chờ ${secs.toFixed(1)} giây` });
          await this.pause(active, secs * 1000);
          continue;
        }
        if (active.cancelled) break;
        set({ step: index, message: `Đang chạy ${step.tool}…` });
        const res = await session.callTool(step.tool, applyJitter(step.args, step.jitter, this.random));
        if (res.isError) throw new Error(shorten(res.text.trim() || `${step.tool} thất bại`, 400));
        if (step.delay !== undefined && !active.cancelled) {
          const delaySecs = typeof step.delay === 'number'
            ? step.delay
            : step.delay.min + this.random() * (step.delay.max - step.delay.min);
          await this.pause(active, delaySecs * 1000);
        }
      }

      if (active.cancelled) {
        set({ state: 'stopped', message: 'Đã dừng theo yêu cầu', finishedAt: this.now() });
        this.log(`workflow ${workflow.id} on ${deviceId} stopped at step ${index}/${total}`);
      } else {
        set({ state: 'done', step: total, message: `Xong (${total} bước)`, finishedAt: this.now() });
        this.log(`workflow ${workflow.id} on ${deviceId} done (${total} steps)`);
      }
    } catch (e) {
      const message = (e as Error).message || 'Lỗi không rõ';
      if (active.cancelled) {
        set({ state: 'stopped', message: 'Đã dừng theo yêu cầu', finishedAt: this.now() });
        this.log(`workflow ${workflow.id} on ${deviceId} stopped at step ${index}/${total}`);
      } else {
        const short = shorten(message, 500);
        set({ state: 'failed', message: short, finishedAt: this.now() });
        this.log(`workflow ${workflow.id} on ${deviceId} failed at step ${index}/${total}: ${short}`);
      }
    } finally {
      active.session = null;
      try { session?.close(); } catch { /* ignore */ }
      if (active.status.finishedAt === null) set({ finishedAt: this.now() });
      this.runs.delete(deviceId);
      active.resolveDone({ ...active.status });
      try { active.onFinish?.(); } catch (e) { this.log(`workflow ${workflow.id} onFinish error: ${(e as Error).message}`); }
    }
  }
}

// ---------- remembered choice per phone ----------

/** Remembers which workflow was picked for each phone (data/device-workflows.json). */
export class DeviceWorkflowStore {
  private readonly file: string | null;
  private readonly values = new Map<string, string>();

  constructor(file: string | null = null) {
    this.file = file;
    if (!file) return;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      if (isObj(raw)) {
        for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' && v) this.values.set(k, v);
      }
    } catch { /* first run or unreadable: start empty */ }
  }

  get(deviceId: string): string | null {
    return this.values.get(deviceId) ?? null;
  }

  set(deviceId: string, workflowId: string | null): void {
    if (workflowId) this.values.set(deviceId, workflowId);
    else this.values.delete(deviceId);
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const obj: Record<string, string> = {};
    for (const [k, v] of this.values) obj[k] = v;
    writeFileSync(this.file, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
  }
}
