export {};
// View Phone: the page. Talks only to the View Phone server (same origin).

interface Display { id: string; width: number; height: number; rotation: number }
interface Device {
  id: string; name: string; online: boolean; state: string; stateReason: string | null;
  phoneName: string | null; model: string | null; display: Display | null;
  frameAt: number | null; error: string | null; holder: string | null; mine: boolean;
}
interface Me { name: string; role: 'operator' | 'viewer' }

const THUMB_MS = 1500;
const POLL_MS = 2000;
const LONG_PRESS_MS = 500;
const SWIPE_PX = 10;
const STALE_MS = 10_000;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const loginEl = $('login'), gridEl = $('grid'), topEl = $('top');
const detail = $<HTMLDialogElement>('detail');
const live = $<HTMLImageElement>('live');
const screenEl = $('screen'), screenMsg = $('screen-msg');
const controlBtn = $<HTMLButtonElement>('control');
const msgEl = $('msg');

let me: Me | null = null;
let devices: Device[] = [];
let openId: string | null = null;
const thumbs = new Map<string, string>(); // device id → object URL
let pollTimer = 0, thumbTimer = 0;

const STATES: Record<string, [string, 'ok' | 'warn' | 'bad']> = {
  Ready: ['Sẵn sàng', 'ok'],
  Offline: ['Mất kết nối tới viewer', 'bad'],
  Absent: ['Chưa cắm máy', 'bad'],
  NeedsTrust: ['Cần bấm Tin cậy trên máy', 'warn'],
  DeveloperModeOff: ['Chưa bật chế độ nhà phát triển', 'warn'],
  NeedsUnlock: ['Cần mở khóa máy', 'warn'],
  NeedsSigning: ['Cần ký lại WebDriverAgent', 'warn'],
  WdaStarting: ['Đang khởi động', 'warn'],
  NeedsAutomationPin: ['Cần nhập mật mã cho XCTest', 'warn'],
  Preparing: ['Đang chuẩn bị', 'warn'],
  ClaimedElsewhere: ['Máy đang do instance khác giữ', 'warn'],
  NeedsSelection: ['Viewer chưa chọn máy', 'warn'],
};
const stateOf = (d: Device): [string, 'ok' | 'warn' | 'bad'] => STATES[d.state] ?? [d.state, 'warn'];

class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin' };
  if (body !== undefined) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(body); }
  const r = await fetch(path, init);
  const v = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/api/login') { showLogin(); throw new ApiError(401, 'Phiên đăng nhập đã hết'); }
  if (!r.ok) throw new ApiError(r.status, v.message || `Lỗi HTTP ${r.status}`);
  return v as T;
}

function say(text: string, bad = false) {
  msgEl.textContent = text;
  msgEl.classList.toggle('bad', bad);
}

// ---------- login ----------

function showLogin() {
  me = null;
  clearInterval(pollTimer); clearInterval(thumbTimer);
  if (detail.open) detail.close();
  topEl.hidden = true; gridEl.hidden = true; loginEl.hidden = false;
  ($('login-form').querySelector('input') as HTMLInputElement).focus();
}

$('login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target as HTMLFormElement);
  const err = $('login-error');
  err.textContent = '';
  try {
    me = await api<Me>('POST', '/api/login', { name: f.get('name'), password: f.get('password') });
    ($('login-form') as HTMLFormElement).reset();
    start();
  } catch (x) { err.textContent = (x as Error).message; }
});

$('logout').addEventListener('click', async () => {
  try { await api('POST', '/api/logout', {}); } catch { /* already out */ }
  showLogin();
});

// ---------- grid ----------

function card(d: Device): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'phone';
  b.dataset.id = d.id;
  b.innerHTML = '<div class="thumb"><span>Đang chờ hình…</span></div><div class="name"></div><div class="sub model"></div><div class="badge"></div><div class="sub holder"></div>';
  b.addEventListener('click', () => openDetail(d.id));
  return b;
}

function renderGrid() {
  for (const d of devices) {
    let el = gridEl.querySelector<HTMLButtonElement>(`[data-id="${d.id}"]`);
    if (!el) { el = card(d); gridEl.append(el); }
    const [label, tone] = stateOf(d);
    (el.querySelector('.name') as HTMLElement).textContent = d.name;
    (el.querySelector('.model') as HTMLElement).textContent = [d.phoneName, d.model].filter(Boolean).join(' · ');
    const badge = el.querySelector('.badge') as HTMLElement;
    badge.className = `badge ${tone}`;
    badge.textContent = label;
    badge.title = d.error ?? d.stateReason ?? '';
    (el.querySelector('.holder') as HTMLElement).textContent = d.holder ? `Đang điều khiển: ${d.holder}${d.mine ? ' (bạn)' : ''}` : '';
    const thumb = el.querySelector('.thumb') as HTMLElement;
    thumb.classList.toggle('stale', !d.frameAt || Date.now() - d.frameAt > STALE_MS);
    const url = thumbs.get(d.id);
    if (url) {
      let img = thumb.querySelector('img');
      if (!img) { thumb.replaceChildren(img = document.createElement('img')); img.alt = `Màn hình ${d.name}`; }
      if (img.src !== url) img.src = url;
    }
  }
  const ready = devices.filter(d => d.state === 'Ready').length;
  $('summary').textContent = `${ready}/${devices.length} máy sẵn sàng`;
}

async function poll() {
  try {
    devices = (await api<{ devices: Device[] }>('GET', '/api/devices')).devices;
    renderGrid();
    if (openId) renderDetail();
  } catch { /* shown by the next successful poll or the login screen */ }
}

async function refreshThumbs() {
  if (document.hidden || detail.open) return; // the open phone has its own live picture
  await Promise.all(devices.map(async d => {
    try {
      const r = await fetch(`/api/devices/${d.id}/frame.jpg`, { credentials: 'same-origin', cache: 'no-store' });
      if (r.status !== 200) return;
      const url = URL.createObjectURL(await r.blob());
      const old = thumbs.get(d.id);
      thumbs.set(d.id, url);
      if (old) setTimeout(() => URL.revokeObjectURL(old), 1000);
    } catch { /* next round */ }
  }));
  renderGrid();
}

function start() {
  loginEl.hidden = true; topEl.hidden = false; gridEl.hidden = false;
  $('who').textContent = `${me!.name} · ${me!.role === 'operator' ? 'điều khiển' : 'chỉ xem'}`;
  void poll().then(refreshThumbs);
  pollTimer = window.setInterval(poll, POLL_MS);
  thumbTimer = window.setInterval(refreshThumbs, THUMB_MS);
}

// ---------- one phone ----------

const current = () => devices.find(d => d.id === openId) ?? null;

function openDetail(id: string) {
  openId = id;
  live.src = `/api/devices/${id}/stream`;
  ($('download') as HTMLAnchorElement).href = `/api/devices/${id}/frame.jpg`;
  ($('download') as HTMLAnchorElement).download = `${id}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.jpg`;
  say('');
  renderDetail();
  detail.showModal();
}

function canTouch(d: Device | null): string | null {
  if (!d) return 'Không có máy';
  if (me?.role !== 'operator') return 'Tài khoản chỉ xem';
  if (!d.mine) return d.holder ? `${d.holder} đang điều khiển` : 'Bấm "Điều khiển" để thao tác';
  if (d.state !== 'Ready') return stateOf(d)[0];
  if (!d.display) return 'Chưa biết kích thước màn hình';
  if (d.display.rotation !== 0) return 'Máy đang xoay ngang: xoay dọc để điều khiển';
  return null;
}

function renderDetail() {
  const d = current();
  if (!d) return;
  $('detail-title').textContent = d.name;
  const [label] = stateOf(d);
  $('detail-state').textContent = [label, d.error].filter(Boolean).join(' — ');
  $('detail-holder').textContent = d.holder ? `Đang điều khiển: ${d.holder}${d.mine ? ' (bạn)' : ''}` : 'Chưa ai điều khiển';
  const operator = me?.role === 'operator';
  controlBtn.hidden = !operator;
  controlBtn.textContent = d.mine ? 'Nhả quyền điều khiển' : 'Điều khiển';
  controlBtn.disabled = !d.mine && !!d.holder;
  const blocked = canTouch(d);
  screenEl.classList.toggle('controlling', !blocked);
  screenMsg.textContent = operator && d.mine ? (blocked ?? '') : '';
  const buttonsOff = !operator || !d.mine || d.state !== 'Ready';
  for (const b of $('buttons').querySelectorAll('button')) b.disabled = buttonsOff;
  ($('type-form').querySelector('button') as HTMLButtonElement).disabled = buttonsOff;
  $('type-form').hidden = !operator;
  $('buttons').hidden = !operator;
}

async function releaseIfMine(keepalive = false) {
  const d = current();
  if (!d?.mine) return;
  try { await fetch(`/api/devices/${d.id}/control`, { method: 'DELETE', credentials: 'same-origin', keepalive }); } catch { /* freed after 60 s anyway */ }
}

detail.addEventListener('close', () => {
  void releaseIfMine();
  live.removeAttribute('src'); // stops the stream
  openId = null;
  void poll();
});
$('close').addEventListener('click', () => detail.close());
window.addEventListener('pagehide', () => { void releaseIfMine(true); });

controlBtn.addEventListener('click', async () => {
  const d = current();
  if (!d) return;
  try {
    if (d.mine) await api('DELETE', `/api/devices/${d.id}/control`);
    else await api('POST', `/api/devices/${d.id}/control`, {});
    say(d.mine ? 'Đã nhả quyền điều khiển' : 'Bạn đang điều khiển máy này (tự nhả sau 60 giây không thao tác)');
  } catch (x) { say((x as Error).message, true); }
  await poll();
});

async function act(body: Record<string, unknown>) {
  const d = current();
  if (!d) return;
  try {
    await api('POST', `/api/devices/${d.id}/action`, body);
    say('');
  } catch (x) {
    say((x as Error).message, true);
    void poll();
  }
}

for (const b of $('buttons').querySelectorAll<HTMLButtonElement>('button')) {
  b.addEventListener('click', () => act({ type: 'button', button: b.dataset.button }));
}

$('type-form').addEventListener('submit', async e => {
  e.preventDefault();
  const t = $<HTMLTextAreaElement>('type-text');
  if (!t.value) return;
  await act({ type: 'type', text: t.value, submit: $<HTMLInputElement>('type-submit').checked });
  if (!msgEl.classList.contains('bad')) t.value = '';
});

// ---------- gestures on the live picture ----------

/** A point on the picture in the phone's screen points, or null outside it. */
function toPoints(ev: PointerEvent, d: Device, clamp: boolean): { x: number; y: number } | null {
  const r = live.getBoundingClientRect();
  if (!r.width || !r.height || !d.display) return null;
  let fx = (ev.clientX - r.left) / r.width, fy = (ev.clientY - r.top) / r.height;
  if (!clamp && (fx < 0 || fx > 1 || fy < 0 || fy > 1)) return null;
  fx = Math.min(1, Math.max(0, fx)); fy = Math.min(1, Math.max(0, fy));
  const round = (v: number) => Math.round(v * 10) / 10;
  return { x: round(fx * d.display.width), y: round(fy * d.display.height) };
}

let down: { x: number; y: number; px: number; py: number; t: number; view: string } | null = null;

live.addEventListener('pointerdown', ev => {
  const d = current();
  const blocked = canTouch(d);
  if (blocked) { if (me?.role === 'operator') say(blocked, true); return; }
  const p = toPoints(ev, d!, false);
  if (!p) return;
  ev.preventDefault();
  live.setPointerCapture(ev.pointerId);
  down = { ...p, px: ev.clientX, py: ev.clientY, t: performance.now(), view: d!.display!.id };
});

live.addEventListener('pointerup', ev => {
  const start = down;
  down = null;
  const d = current();
  if (!start || !d) return;
  const held = (performance.now() - start.t) / 1000;
  const moved = Math.hypot(ev.clientX - start.px, ev.clientY - start.py);
  if (moved >= SWIPE_PX) {
    const end = toPoints(ev, d, true)!;
    void act({ type: 'swipe', x1: start.x, y1: start.y, x2: end.x, y2: end.y, seconds: Math.max(0.1, Math.min(held, 3)), view: start.view });
  } else if (held * 1000 >= LONG_PRESS_MS) {
    void act({ type: 'long_press', x: start.x, y: start.y, seconds: Math.min(held, 5), view: start.view });
  } else {
    void act({ type: 'tap', x: start.x, y: start.y, view: start.view });
  }
});

live.addEventListener('pointercancel', () => { down = null; });
live.addEventListener('error', () => { if (openId) screenMsg.textContent = 'Mất hình, đang thử lại…'; setTimeout(() => { if (openId) live.src = `/api/devices/${openId}/stream?r=${Date.now()}`; }, 2000); });
live.addEventListener('load', () => { if (screenMsg.textContent === 'Mất hình, đang thử lại…') screenMsg.textContent = ''; });

// ---------- boot ----------

api<Me>('GET', '/api/me').then(m => { me = m; start(); }).catch(() => showLogin());
