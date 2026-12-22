import type { DeviceConfig } from './config.ts';
import { MjpegParser } from './mjpeg.ts';
import { ViewerClient, type ActResult, type ActionName, type Display, type ViewerInfo } from './upstream.ts';

export const BUTTONS = ['home', 'lock', 'volume_up', 'volume_down'] as const;
const MAX_TEXT = 2000;

export type ActionRequest =
  | { type: 'tap'; x: number; y: number; view: string }
  | { type: 'long_press'; x: number; y: number; seconds: number; view: string }
  | { type: 'swipe'; x1: number; y1: number; x2: number; y2: number; seconds: number; view: string }
  | { type: 'type'; text: string; submit?: boolean }
  | { type: 'button'; button: (typeof BUTTONS)[number] };

export interface DeviceStatus {
  id: string;
  name: string;
  /** The viewer answered the last poll */
  online: boolean;
  /** iphone-control's device state: Ready, Absent, NeedsUnlock, ... */
  state: string;
  stateReason: string | null;
  phoneName: string | null;
  model: string | null;
  display: Display | null;
  /** When the last picture arrived (ms since epoch), null if none yet */
  frameAt: number | null;
  /** Why the viewer or its picture can't be reached, null when fine */
  error: string | null;
  /** Who controls this phone now */
  holder: string | null;
}

export type ClaimResult = { ok: true } | { ok: false; holder: string };

export interface HubOptions {
  now?: () => number;
  pollMs?: number;
  /** Control is released after this long without an action */
  idleMs?: number;
  /** The picture stream is closed this long after the last viewer leaves */
  closeDelayMs?: number;
  /** Waits between reconnect attempts of the picture stream */
  backoffMs?: number[];
}

type Listener = (jpeg: Buffer) => void;

export class DeviceHub {
  readonly config: DeviceConfig;
  private readonly client: ViewerClient;
  private readonly now: () => number;
  private readonly pollMs: number;
  private readonly idleMs: number;
  private readonly closeDelayMs: number;
  private readonly backoffMs: number[];

  private info: ViewerInfo | null = null;
  private online = false;
  private infoError: string | null = null;
  private streamError: string | null = null;
  private frame: { jpeg: Buffer; at: number } | null = null;
  private readonly listeners = new Set<Listener>();
  private watchers = 0;
  private stream: AbortController | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private closeTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private attempts = 0;
  private stopped = false;
  private control: { user: string; session: string; last: number } | null = null;

  constructor(config: DeviceConfig, opts: HubOptions = {}) {
    this.config = config;
    this.client = new ViewerClient(config);
    this.now = opts.now ?? Date.now;
    this.pollMs = opts.pollMs ?? 3_000;
    this.idleMs = opts.idleMs ?? 60_000;
    this.closeDelayMs = opts.closeDelayMs ?? 10_000;
    this.backoffMs = opts.backoffMs ?? [1_000, 2_000, 5_000, 10_000];
  }

  /** Starts polling the viewer's state. */
  start(): void {
    this.stopped = false;
    const tick = async () => {
      await this.refresh();
      if (!this.stopped) this.pollTimer = setTimeout(tick, this.pollMs);
    };
    void tick();
  }

  stop(): void {
    this.stopped = true;
    for (const t of [this.pollTimer, this.reconnectTimer, this.closeTimer]) if (t) clearTimeout(t);
    this.stream?.abort();
    this.stream = null;
  }

  async refresh(): Promise<void> {
    try {
      this.info = await this.client.info();
      this.online = true;
      this.infoError = null;
    } catch (e) {
      this.online = false;
      this.infoError = (e as Error).message || 'Không kết nối được viewer';
    }
  }

  status(): DeviceStatus {
    const holder = this.holder();
    return {
      id: this.config.id,
      name: this.config.name,
      online: this.online,
      state: this.online ? this.info?.state ?? 'Unknown' : 'Offline',
      stateReason: this.info?.stateReason ?? null,
      phoneName: this.info?.device ?? null,
      model: this.info?.model ?? null,
      display: this.info?.display ?? null,
      frameAt: this.frame?.at ?? null,
      error: this.infoError ?? this.streamError,
      holder: holder?.user ?? null,
    };
  }

  latest(): { jpeg: Buffer; at: number } | null {
    return this.frame;
  }

  /** UDID of the phone the viewer is showing, for pinning MCP commands to it */
  deviceUdid(): string | null {
    return this.info?.udid || null;
  }

  /** Keeps the picture stream open until the returned function is called (once is enough). */
  watch(): () => void {
    this.watchers++;
    if (this.closeTimer) { clearTimeout(this.closeTimer); this.closeTimer = null; }
    if (!this.stream && !this.reconnectTimer) this.connect();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.watchers--;
      if (this.watchers === 0) {
        this.closeTimer = setTimeout(() => {
          this.closeTimer = null;
          if (this.watchers > 0) return;
          this.stream?.abort();
          this.stream = null;
          if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
        }, this.closeDelayMs);
      }
    };
  }

  /** Keeps the stream open for `ms` (thumbnail viewers ask again before it ends). */
  lease(ms: number): void {
    const release = this.watch();
    setTimeout(release, ms).unref();
  }

  /** Called with every new picture; returns an unsubscribe function. */
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private connect(): void {
    if (this.stopped || this.watchers === 0) return;
    const ctrl = new AbortController();
    this.stream = ctrl;
    const fail = (msg: string) => {
      if (this.stream !== ctrl) return;
      this.stream = null;
      this.streamError = msg;
      if (this.stopped || this.watchers === 0) return;
      const wait = this.backoffMs[Math.min(this.attempts, this.backoffMs.length - 1)];
      this.attempts++;
      this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.connect(); }, wait);
    };
    (async () => {
      try {
        const res = await this.client.openStream(this.info?.udid ?? '', ctrl.signal);
        const parser = new MjpegParser(String(res.headers['content-type'] ?? ''));
        for await (const chunk of res) {
          for (const jpeg of parser.push(chunk as Buffer)) {
            this.attempts = 0;
            this.streamError = null;
            this.frame = { jpeg, at: this.now() };
            for (const fn of this.listeners) fn(jpeg);
          }
        }
        fail('Viewer đã ngắt luồng hình');
      } catch (e) {
        if (ctrl.signal.aborted) return;
        fail((e as Error).message || 'Mất luồng hình');
      }
    })();
  }

  // ---- control ----

  private holder() {
    if (this.control && this.now() - this.control.last > this.idleMs) this.control = null;
    return this.control;
  }

  claim(user: string, session: string): ClaimResult {
    const h = this.holder();
    if (h && h.session !== session) return { ok: false, holder: h.user };
    this.control = { user, session, last: this.now() };
    return { ok: true };
  }

  /** Whether this session holds control now */
  holds(session: string): boolean {
    return this.holder()?.session === session;
  }

  /** Keeps an existing claim alive without taking one from someone else (idle timeout). */
  keepAlive(session: string): void {
    const h = this.holder();
    if (h && h.session === session) h.last = this.now();
  }

  release(session: string): void {
    if (this.control?.session === session) this.control = null;
  }

  async act(session: string, req: ActionRequest): Promise<ActResult> {
    const h = this.holder();
    if (!h || h.session !== session) {
      return { status: 409, ok: false, message: h ? `${h.user} đang điều khiển máy này` : 'Bấm "Điều khiển" trước khi thao tác' };
    }
    const checked = this.validate(req);
    if ('status' in checked) return checked;
    h.last = this.now();
    let r: ActResult;
    try {
      r = await this.client.act(checked.name, checked.body, this.info!.udid);
    } catch (e) {
      r = { status: 502, ok: false, message: (e as Error).message || 'Không gửi được lệnh tới viewer' };
    }
    // the screen may have turned or changed: pick up the new display soon
    void this.refresh();
    return r;
  }

  private validate(req: ActionRequest): { name: ActionName; body: Record<string, unknown> } | ActResult {
    const bad = (message: string): ActResult => ({ status: 400, ok: false, message });
    const busy = (message: string): ActResult => ({ status: 409, ok: false, message });
    const info = this.info;
    if (!this.online || !info) return busy('Không kết nối được viewer của máy này');
    if (info.state !== 'Ready') return busy(`Máy chưa sẵn sàng (${info.state})`);
    if (!info.udid) return busy('Viewer chưa chọn máy');
    const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);

    if (req.type === 'type') {
      if (typeof req.text !== 'string' || req.text.length === 0 || req.text.length > MAX_TEXT) return bad(`Chữ phải dài 1–${MAX_TEXT} ký tự`);
      return { name: 'type', body: { text: req.text, submit: req.submit === true } };
    }
    if (req.type === 'button') {
      if (!BUTTONS.includes(req.button)) return bad('Nút không hợp lệ');
      return { name: 'button', body: { button: req.button } };
    }

    const d = info.display;
    if (!d) return busy('Chưa biết kích thước màn hình, thử lại sau giây lát');
    if (d.rotation !== 0) return busy('Màn hình đang xoay ngang: bản này chỉ điều khiển khi máy dọc');
    if (req.view !== d.id) return busy('Màn hình vừa thay đổi, thao tác lại');
    const inside = (x: unknown, y: unknown) => num(x) && num(y) && (x as number) >= 0 && (y as number) >= 0 && (x as number) <= d.width && (y as number) <= d.height;
    const clamp = (v: unknown, lo: number, hi: number) => (num(v) ? Math.min(hi, Math.max(lo, v as number)) : lo);

    if (req.type === 'tap') {
      if (!inside(req.x, req.y)) return bad('Điểm chạm nằm ngoài màn hình');
      return { name: 'tap', body: { x: req.x, y: req.y, view: d.id } };
    }
    if (req.type === 'long_press') {
      if (!inside(req.x, req.y)) return bad('Điểm chạm nằm ngoài màn hình');
      return { name: 'long_press', body: { x: req.x, y: req.y, seconds: clamp(req.seconds, 0.3, 5), view: d.id } };
    }
    if (req.type === 'swipe') {
      if (!inside(req.x1, req.y1) || !inside(req.x2, req.y2)) return bad('Đường vuốt nằm ngoài màn hình');
      return { name: 'swipe', body: { x1: req.x1, y1: req.y1, x2: req.x2, y2: req.y2, seconds: clamp(req.seconds, 0.05, 3), view: d.id } };
    }
    return bad('Lệnh không hợp lệ');
  }
}
