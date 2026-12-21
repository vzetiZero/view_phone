/**
 * The only place that knows the iphone-control viewer's HTTP API (checked against iphone-control 0.5.3).
 * Uses node:http directly so no Origin / Sec-Fetch-* headers are added: the viewer takes a program's request
 * (Authorization: Bearer, JSON body, no Origin).
 */
import http from 'node:http';
import https from 'node:https';
import type { IncomingMessage } from 'node:http';
import type { DeviceConfig } from './config.ts';

export interface Display {
  id: string;
  width: number;
  height: number;
  rotation: number;
}

export interface ViewerInfo {
  udid: string;
  /** Name set on the phone */
  device: string | null;
  model: string | null;
  /** Ready, Absent, NeedsUnlock, NeedsSigning, WdaStarting, ... */
  state: string;
  stateReason: string | null;
  display: Display | null;
}

export interface ActResult {
  status: number;
  ok: boolean;
  message?: string;
}

/** Actions forwarded to the viewer: nothing else is reachable through View Phone. */
export const ACTIONS = ['tap', 'long_press', 'swipe', 'type', 'button'] as const;
export type ActionName = (typeof ACTIONS)[number];

const INFO_TIMEOUT_MS = 5_000;
const ACT_TIMEOUT_MS = 20_000;

function friendly(e: NodeJS.ErrnoException): Error {
  if (e.code === 'ECONNREFUSED') return new Error('Viewer chưa chạy (iphone-control service viewer install)');
  if (e.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || e.code === 'SELF_SIGNED_CERT_IN_CHAIN' || e.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE')
    return new Error('Chứng chỉ của viewer chưa được tin: chép cert.pem từ Mac mini và đặt "caFile"');
  if (e.code === 'ERR_TLS_CERT_ALTNAME_INVALID') return new Error('Chứng chỉ của viewer không có địa chỉ này: dùng đúng IP hoặc tên máy của Mac mini');
  if (e.code === 'ETIMEDOUT' || e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH') return new Error('Không tới được máy chạy viewer qua mạng');
  return e;
}

export class ViewerClient {
  private readonly base: URL;
  private readonly token: string;
  private readonly ca: string | undefined;

  constructor(device: Pick<DeviceConfig, 'url' | 'token' | 'ca'>) {
    this.base = new URL(device.url);
    this.token = device.token;
    this.ca = device.ca;
  }

  private request(method: string, path: string, opts: { body?: unknown; udid?: string; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<IncomingMessage> {
    const url = new URL(path, this.base);
    const lib = url.protocol === 'https:' ? https : http;
    const payload = opts.body === undefined ? undefined : Buffer.from(JSON.stringify(opts.body));
    const headers: Record<string, string> = { Authorization: `Bearer ${this.token}`, 'X-Ictl-Lang': 'en' };
    if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = String(payload.length); }
    if (opts.udid) headers['X-Ictl-Device'] = opts.udid;
    return new Promise((resolve, reject) => {
      const req = lib.request(url, { method, headers, signal: opts.signal, ...(this.ca ? { ca: this.ca } : {}) }, resolve);
      req.on('error', e => reject(friendly(e as NodeJS.ErrnoException)));
      if (opts.timeoutMs) req.setTimeout(opts.timeoutMs, () => req.destroy(new Error('viewer không trả lời kịp')));
      req.end(payload);
    });
  }

  private async json(res: IncomingMessage): Promise<any> {
    const chunks: Buffer[] = [];
    for await (const c of res) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    try { return JSON.parse(text); } catch { return { message: text.slice(0, 200) }; }
  }

  async info(): Promise<ViewerInfo> {
    const res = await this.request('GET', '/api/info', { timeoutMs: INFO_TIMEOUT_MS });
    if (res.statusCode === 401) { res.resume(); throw new Error('Token của viewer sai hoặc đã bị thay (iphone-control viewer token show owner)'); }
    const v = await this.json(res);
    if (res.statusCode !== 200) throw new Error(v.message || `viewer trả HTTP ${res.statusCode}`);
    const d = v.display;
    const display = d && typeof d.id === 'string' && d.width > 0 && d.height > 0
      ? { id: d.id, width: Number(d.width), height: Number(d.height), rotation: Number(d.rotation) || 0 }
      : null;
    return {
      udid: typeof v.udid === 'string' ? v.udid : '',
      device: v.device ?? null,
      model: v.model_name ?? v.model ?? null,
      state: typeof v.state === 'string' ? v.state : 'Unknown',
      stateReason: v.state_reason ?? v.warning ?? null,
      display,
    };
  }

  /** Opens the MJPEG picture (`/stream`) of the viewer's device. */
  async openStream(udid: string, signal: AbortSignal): Promise<IncomingMessage> {
    const q = udid ? `?udid=${encodeURIComponent(udid)}` : '';
    const res = await this.request('GET', `/stream${q}`, { signal });
    if (res.statusCode !== 200) {
      const v = await this.json(res).catch(() => ({}));
      throw new Error(v.message || `viewer không phát hình (HTTP ${res.statusCode})`);
    }
    return res;
  }

  /** One action, sent once: a failed tap is never resent (it could land twice). */
  async act(name: ActionName, body: Record<string, unknown>, udid: string): Promise<ActResult> {
    const res = await this.request('POST', `/api/${name}`, { body, udid, timeoutMs: ACT_TIMEOUT_MS });
    const v = await this.json(res);
    const ok = res.statusCode === 200 && v.ok !== false;
    return { status: res.statusCode ?? 502, ok, message: typeof v.message === 'string' ? v.message : undefined };
  }
}
