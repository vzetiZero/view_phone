import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Auth, Session } from './auth.ts';
import type { AgentClient, AgentPlan } from './agent.ts';
import { buildAgentAction } from './agent.ts';
import type { ActionRequest, DeviceHub } from './device-hub.ts';
import { mjpegPart } from './mjpeg.ts';
import { isPrivateAddress } from './net.ts';
import type { DeviceWorkflowStore, WorkflowRunner } from './workflows.ts';

const COOKIE = 'vp_session';
const MAX_BODY = 16 * 1024;
const THUMB_LEASE_MS = 10_000;
/** Skip frames for a slow client rather than queueing them */
const MAX_PENDING_BYTES = 2 * 1024 * 1024;

const STATIC: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
};

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

export interface AppOptions {
  hubs: DeviceHub[];
  auth: Auth;
  publicDir: string;
  /** Set the Secure flag on the session cookie (off only in tests over plain HTTP) */
  secureCookie?: boolean;
  /** Runs workflows on the phones; without it the workflow buttons answer "not available" */
  runner?: WorkflowRunner;
  /** Remembers the workflow chosen for each phone */
  workflowStore?: DeviceWorkflowStore;
  /** Runs single accessibility actions (apps, URLs, tap by text, read screen...) through iphone-control MCP */
  agent?: AgentClient;
  log?: (line: string) => void;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': String(data.length), ...headers });
  res.end(data);
}

function cookieOf(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return undefined;
}

async function readJson(req: IncomingMessage): Promise<any> {
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim();
  if (type !== 'application/json') throw new HttpError(415, 'Cần gửi JSON');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, 'Dữ liệu quá lớn');
    chunks.push(c as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'JSON không hợp lệ'); }
}

/** A state-changing request must come from this page: same Origin as the Host it was sent to. */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

export function createApp(opts: AppOptions) {
  const { hubs, auth, publicDir, runner, workflowStore, agent } = opts;
  const log = opts.log ?? ((line: string) => console.log(`${new Date().toISOString()} ${line}`));
  const byId = new Map(hubs.map(h => [h.config.id, h]));
  const secure = opts.secureCookie !== false;
  const staticCache = new Map<string, Buffer>();

  const hubOf = (id: string) => {
    const h = byId.get(id);
    if (!h) throw new HttpError(404, 'Không có máy này');
    return h;
  };

  const requireSession = (req: IncomingMessage): Session => {
    const s = auth.check(cookieOf(req, COOKIE));
    if (!s) throw new HttpError(401, 'Chưa đăng nhập');
    return s;
  };

  const requireOperator = (s: Session) => {
    if (s.role !== 'operator') throw new HttpError(403, 'Tài khoản chỉ xem không được điều khiển');
  };

  function serveStatic(res: ServerResponse, path: string) {
    const entry = STATIC[path];
    let data = staticCache.get(path);
    if (!data) {
      try { data = readFileSync(join(publicDir, entry.file)); } catch {
        throw new HttpError(500, `Thiếu ${entry.file}: chạy "npm run build" trước`);
      }
      if (entry.file !== 'app.js') staticCache.set(path, data); // app.js may be rebuilt while running
    }
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': entry.type, 'Cache-Control': 'no-cache', 'Content-Length': String(data.length) });
    res.end(data);
  }

  function serveStream(req: IncomingMessage, res: ServerResponse, hub: DeviceHub) {
    const boundary = 'vp' + randomBytes(8).toString('hex');
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': `multipart/x-mixed-replace; boundary=${boundary}`, 'Cache-Control': 'no-store', Connection: 'close' });
    const write = (jpeg: Buffer) => {
      if (res.writableLength > MAX_PENDING_BYTES) return;
      res.write(mjpegPart(boundary, jpeg));
    };
    const latest = hub.latest();
    if (latest) write(latest.jpeg);
    const release = hub.watch();
    const unsubscribe = hub.subscribe(write);
    const done = () => { unsubscribe(); release(); };
    req.on('close', done);
    res.on('error', done);
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    if (!isPrivateAddress(req.socket.remoteAddress)) throw new HttpError(403, 'Chỉ mở trong mạng nội bộ');
    const url = new URL(req.url ?? '/', 'http://local');
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (method === 'GET' && STATIC[path]) return serveStatic(res, path);
    if (!path.startsWith('/api/')) throw new HttpError(404, 'Không tìm thấy');

    if (method !== 'GET' && !sameOrigin(req)) throw new HttpError(403, 'Yêu cầu không đến từ trang View Phone');

    if (method === 'POST' && path === '/api/login') {
      const b = await readJson(req);
      const r = auth.login(String(b.name ?? ''), String(b.password ?? ''));
      if (!r.ok) {
        log(`login failed from ${req.socket.remoteAddress}`);
        throw new HttpError(r.status, r.status === 429 ? 'Sai quá nhiều lần, thử lại sau 1 phút' : 'Sai tên hoặc mật khẩu');
      }
      log(`login ${r.session.user} from ${req.socket.remoteAddress}`);
      const cookie = `${COOKIE}=${r.session.id}; HttpOnly; SameSite=Strict; Path=/${secure ? '; Secure' : ''}`;
      return send(res, 200, { name: r.session.user, role: r.session.role }, { 'Set-Cookie': cookie });
    }

    const session = requireSession(req);

    if (method === 'POST' && path === '/api/logout') {
      for (const h of hubs) h.release(session.id);
      auth.logout(session.id);
      return send(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}` });
    }
    if (method === 'GET' && path === '/api/me') return send(res, 200, { name: session.user, role: session.role });
    if (method === 'GET' && path === '/api/workflows') {
      return send(res, 200, { workflows: runner ? runner.list() : [] });
    }
    if (method === 'GET' && path === '/api/devices') {
      // a workflow keeps its starter's claim on the phone until it ends
      for (const h of hubs) if (runner?.isRunning(h.config.id)) h.keepAlive(session.id);
      return send(res, 200, {
        devices: hubs.map(h => ({
          ...h.status(),
          mine: h.holds(session.id),
          workflow: workflowStore?.get(h.config.id) ?? null,
          run: runner?.status(h.config.id) ?? null,
        })),
      });
    }

    const readyHub = (hub: DeviceHub): DeviceHub => {
      const st = hub.status();
      if (st.state !== 'Ready') throw new HttpError(409, `Máy chưa sẵn sàng (${st.state})`);
      return hub;
    };

    const agentMatch = /^\/api\/devices\/([a-z0-9-]{1,32})\/(elements|apps|agent)$/.exec(path);
    if (agentMatch) {
      if (!agent) throw new HttpError(503, 'Tính năng trợ năng chưa được bật trên máy chủ này');
      const hub = hubOf(agentMatch[1]);
      const what = agentMatch[2];

      if (method === 'GET' && what === 'apps') {
        readyHub(hub);
        if (runner?.isRunning(hub.config.id)) throw new HttpError(409, 'Đang chạy kịch bản trên máy này: chờ xong hoặc dừng kịch bản trước');
        const r = await agent.call(hub.deviceUdid(), 'iphone_list_apps', {});
        if (r.isError) throw new HttpError(502, r.text || 'Không lấy được danh sách app');
        const apps = r.text.split('\n').map(line => {
          const i = line.indexOf('\t');
          return i < 0 ? { name: line.trim(), bundleId: '' } : { name: line.slice(0, i).trim(), bundleId: line.slice(i + 1).trim() };
        }).filter(a => a.name && a.bundleId);
        return send(res, 200, { apps });
      }

      if (method === 'POST' && what === 'elements') {
        readyHub(hub);
        if (runner?.isRunning(hub.config.id)) throw new HttpError(409, 'Đang chạy kịch bản trên máy này: chờ xong hoặc dừng kịch bản trước');
        const b = await readJson(req);
        const args: Record<string, unknown> = { limit: typeof b.limit === 'number' ? Math.min(150, Math.max(1, Math.floor(b.limit))) : 80 };
        if (typeof b.filter === 'string' && b.filter.trim()) args.filter = b.filter.trim().slice(0, 100);
        const r = await agent.call(hub.deviceUdid(), 'iphone_list_elements', args);
        if (r.isError) throw new HttpError(502, r.text || 'Không đọc được màn hình');
        return send(res, 200, {
          elements: Array.isArray(r.data?.elements) ? r.data.elements : [],
          truncated: r.data?.truncated === true,
          text: r.text,
        });
      }

      if (method === 'POST' && what === 'agent') {
        requireOperator(session);
        if (runner?.isRunning(hub.config.id)) throw new HttpError(409, 'Đang chạy kịch bản trên máy này: chờ xong hoặc dừng kịch bản trước');
        const body = (await readJson(req)) as Record<string, unknown>;
        readyHub(hub);
        if (!hub.holds(session.id)) throw new HttpError(409, 'Bấm "Điều khiển" trước khi thao tác');
        let plan: AgentPlan;
        try { plan = buildAgentAction(body); } catch (e) { throw new HttpError(400, (e as Error).message); }
        hub.keepAlive(session.id);
        let r;
        try { r = await agent.call(hub.deviceUdid(), plan.tool, plan.args); }
        catch (e) { throw new HttpError(502, (e as Error).message || 'Không gọi được iphone-control'); }
        hub.keepAlive(session.id);
        if (r.isError) throw new HttpError(502, r.text || 'Thao tác không thành công');
        const action = typeof body.action === 'string' ? body.action : plan.tool;
        log(`${session.user} ${hub.config.id} agent ${action}`); // typed text is never logged
        const message = (r.text || 'Xong').split('\n')[0].slice(0, 240);
        if (plan.tool === 'iphone_list_elements') {
          return send(res, 200, {
            ok: true, message, text: r.text,
            elements: Array.isArray(r.data?.elements) ? r.data.elements : [],
            truncated: r.data?.truncated === true,
          });
        }
        return send(res, 200, { ok: true, message, text: r.text });
      }

      throw new HttpError(405, 'Phương thức không hỗ trợ');
    }

    const wfMatch = /^\/api\/devices\/([a-z0-9-]{1,32})\/workflow(?:\/(run|stop))?$/.exec(path);
    if (wfMatch) {
      if (!runner || !workflowStore) throw new HttpError(503, 'Kịch bản chưa được bật trên máy chủ này');
      const hub = hubOf(wfMatch[1]);
      const id = hub.config.id;
      const what = wfMatch[2];
      if (!what && method === 'PUT') {
        requireOperator(session);
        const b = await readJson(req);
        const wfId = b.workflow === null || b.workflow === undefined || b.workflow === '' ? null : String(b.workflow);
        if (wfId) {
          const wf = runner.workflow(wfId);
          if (!wf) throw new HttpError(404, 'Không có kịch bản này');
          if (wf.devices && !wf.devices.includes(id)) throw new HttpError(400, `Kịch bản "${wf.name}" không dành cho máy này`);
        }
        workflowStore.set(id, wfId);
        log(`${session.user} selected workflow ${wfId ?? '(none)'} for ${id}`);
        return send(res, 200, { ok: true, workflow: wfId });
      }
      if (what === 'run' && method === 'POST') {
        requireOperator(session);
        const b = await readJson(req);
        const wfId = typeof b.workflow === 'string' && b.workflow ? b.workflow : workflowStore.get(id);
        if (!wfId) throw new HttpError(400, 'Chưa chọn kịch bản cho máy này');
        const wf = runner.workflow(wfId);
        if (!wf) throw new HttpError(404, 'Không có kịch bản này');
        if (wf.devices && !wf.devices.includes(id)) throw new HttpError(400, `Kịch bản "${wf.name}" không dành cho máy này`);
        const st = hub.status();
        if (st.state !== 'Ready') throw new HttpError(409, `Máy chưa sẵn sàng (${st.state})`);
        const heldBefore = hub.holds(session.id);
        const claim = hub.claim(session.user, session.id);
        if (!claim.ok) throw new HttpError(409, `${claim.holder} đang điều khiển máy này`);
        const r = runner.start(id, wfId, { udid: hub.deviceUdid() }, () => {
          if (!heldBefore) hub.release(session.id);
        });
        if (!r.ok) {
          if (!heldBefore) hub.release(session.id);
          throw new HttpError(r.status, r.message);
        }
        log(`${session.user} started workflow ${wfId} on ${id}`);
        return send(res, 200, { ok: true, run: runner.status(id) });
      }
      if (what === 'stop' && method === 'POST') {
        requireOperator(session);
        await readJson(req);
        if (!runner.stop(id)) throw new HttpError(409, 'Máy này không chạy kịch bản nào');
        log(`${session.user} stopped workflow on ${id}`);
        return send(res, 200, { ok: true });
      }
      throw new HttpError(405, 'Phương thức không hỗ trợ');
    }

    const m = /^\/api\/devices\/([a-z0-9-]{1,32})\/(frame\.jpg|stream|control|action)$/.exec(path);
    if (!m) throw new HttpError(404, 'Không tìm thấy');
    const hub = hubOf(m[1]);
    const what = m[2];

    if (method === 'GET' && what === 'frame.jpg') {
      hub.lease(THUMB_LEASE_MS);
      const f = hub.latest();
      if (!f) { res.writeHead(204, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store' }); res.end(); return; }
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'Content-Length': String(f.jpeg.length), 'X-Frame-At': String(f.at) });
      res.end(f.jpeg);
      return;
    }
    if (method === 'GET' && what === 'stream') return serveStream(req, res, hub);

    if (what === 'control' && (method === 'POST' || method === 'DELETE')) {
      requireOperator(session);
      if (method === 'DELETE') {
        hub.release(session.id);
        log(`${session.user} released ${hub.config.id}`);
        return send(res, 200, { ok: true });
      }
      await readJson(req);
      if (runner?.isRunning(hub.config.id)) throw new HttpError(409, 'Đang chạy kịch bản trên máy này, chờ xong hoặc dừng kịch bản trước');
      const r = hub.claim(session.user, session.id);
      if (!r.ok) throw new HttpError(409, `${r.holder} đang điều khiển máy này`);
      log(`${session.user} controls ${hub.config.id}`);
      return send(res, 200, { ok: true });
    }

    if (method === 'POST' && what === 'action') {
      requireOperator(session);
      if (runner?.isRunning(hub.config.id)) throw new HttpError(409, 'Đang chạy kịch bản trên máy này: chờ xong hoặc dừng kịch bản trước');
      const body = (await readJson(req)) as ActionRequest;
      const r = await hub.act(session.id, body);
      // what was typed is never logged
      log(`${session.user} ${hub.config.id} ${String(body?.type)}${r.ok ? '' : ` failed: ${r.message ?? r.status}`}`);
      if (r.ok) return send(res, 200, { ok: true });
      return send(res, r.status >= 400 ? r.status : 409, { ok: false, message: r.message ?? 'Thao tác không thành công' });
    }

    throw new HttpError(405, 'Phương thức không hỗ trợ');
  }

  return (req: IncomingMessage, res: ServerResponse) => {
    route(req, res).catch(e => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) log(`error ${req.method} ${req.url}: ${(e as Error).stack ?? e}`);
      if (res.headersSent) { res.destroy(); return; }
      send(res, status, { ok: false, message: status === 500 && !(e instanceof HttpError) ? 'Lỗi máy chủ' : (e as Error).message });
    });
  };
}
