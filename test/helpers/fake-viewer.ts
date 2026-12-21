/**
 * TEST ONLY: stands in for an iphone-control viewer so the automated tests can run without a phone.
 * The app itself always talks to real phones through real viewers.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mjpegPart } from '../../src/mjpeg.ts';

export interface Received {
  name: string;
  body: any;
  device: string | undefined;
  origin: string | undefined;
}

export const jpegOf = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(32, n & 0xff), Buffer.from([0xff, 0xd9])]);

export class FakeViewer {
  token = 'secret-token';
  udid = 'UDID-1';
  state = 'Ready';
  display: { id: string; width: number; height: number; rotation: number } | null = { id: 'view-1', width: 414, height: 896, rotation: 0 };
  /** Status code for the next action, then back to 200 */
  failNext: number | null = null;
  received: Received[] = [];
  streams = 0;
  private server: http.Server | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly clients = new Set<http.ServerResponse>();
  private n = 0;
  port = 0;

  get url() { return `http://127.0.0.1:${this.port}`; }

  async start(port = 0): Promise<void> {
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise<void>(r => this.server!.listen(port, '127.0.0.1', r));
    this.port = (this.server.address() as AddressInfo).port;
    this.timer = setInterval(() => {
      const part = mjpegPart('frame', jpegOf(++this.n));
      for (const c of this.clients) c.write(part);
    }, 30);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    for (const c of this.clients) c.destroy();
    this.clients.clear();
    this.server?.closeAllConnections();
    await new Promise<void>(r => (this.server ? this.server.close(() => r()) : r()));
    this.server = null;
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.headers.authorization !== `Bearer ${this.token}`) { res.writeHead(401).end('login'); return; }
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'GET' && url.pathname === '/api/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ udid: this.udid, device: 'Fake XS Max', model_name: 'iPhone XS Max', state: this.state, display: this.display }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/stream') {
      this.streams++;
      res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame' });
      this.clients.add(res);
      res.on('close', () => this.clients.delete(res));
      return;
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        this.received.push({
          name: url.pathname.slice(5),
          body: JSON.parse(Buffer.concat(chunks).toString() || '{}'),
          device: req.headers['x-ictl-device'] as string | undefined,
          origin: req.headers.origin,
        });
        const code = this.failNext ?? 200;
        this.failNext = null;
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(code === 200 ? { ok: true } : { ok: false, message: 'fake failure' }));
      });
      return;
    }
    res.writeHead(404).end();
  }
}

export const waitFor = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise(r => setTimeout(r, 20));
  }
};
