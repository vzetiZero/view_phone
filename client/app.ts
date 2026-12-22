export {};
// View Phone: the page. Talks only to the View Phone server (same origin).

interface Display { id: string; width: number; height: number; rotation: number }
interface Workflow { id: string; name: string; description: string; devices: string[] | null; stepCount: number }
interface RunStatus {
  workflow: string; name: string; state: 'running' | 'done' | 'failed' | 'stopped';
  step: number; total: number; message: string; startedAt: number; finishedAt: number | null;
}
interface Device {
  id: string; name: string; online: boolean; state: string; stateReason: string | null;
  phoneName: string | null; model: string | null; display: Display | null;
  frameAt: number | null; error: string | null; holder: string | null; mine: boolean;
  workflow: string | null; run: RunStatus | null;
}
interface Me { name: string; role: 'operator' | 'viewer' }
interface ElementInfo {
  type: string; label?: string | null; name?: string | null; value?: string | null; id?: string | null;
  x: number; y: number; width?: number; height?: number;
}
interface AppItem { name: string; bundleId: string }
interface AgentResponse { ok: boolean; message: string; text?: string; elements?: ElementInfo[]; truncated?: boolean }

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
const phoneFrame = $('phone-frame'), stageState = $('stage-state'), a11yLayer = $('a11y-layer');

const tabsEl = $('tabs');
const workflowSection = $('workflows');
const workflowSelect = $<HTMLSelectElement>('workflow-select');
const workflowRun = $<HTMLButtonElement>('workflow-run');
const workflowStop = $<HTMLButtonElement>('workflow-stop');
const workflowDesc = $('workflow-desc');
const workflowStatus = $('workflow-status');

const appSelect = $<HTMLSelectElement>('app-select');
const appsRefresh = $<HTMLButtonElement>('apps-refresh');
const appLaunch = $<HTMLButtonElement>('app-launch');
const appQuit = $<HTMLButtonElement>('app-quit');
const urlInput = $<HTMLInputElement>('url-input');
const urlOpen = $<HTMLButtonElement>('url-open');
const tapText = $<HTMLInputElement>('tap-text');
const tapTextRun = $<HTMLButtonElement>('tap-text-run');
const tapKind = $<HTMLSelectElement>('tap-kind');
const tapMatch = $<HTMLSelectElement>('tap-match');
const tapScroll = $<HTMLInputElement>('tap-scroll');
const elementsFilter = $<HTMLInputElement>('elements-filter');
const elementsRefresh = $<HTMLButtonElement>('elements-refresh');
const elementsList = $<HTMLUListElement>('elements-list');
const elementsCount = $('elements-count');
const a11yOverlayToggle = $<HTMLInputElement>('a11y-overlay-toggle');
const scrollUntil = $<HTMLInputElement>('scroll-until');
const scrollDir = $<HTMLSelectElement>('scroll-dir');
const scrollRun = $<HTMLButtonElement>('scroll-run');
const scrollResult = $('scroll-result');
const waitText = $<HTMLInputElement>('wait-text');
const waitTimeout = $<HTMLInputElement>('wait-timeout');
const waitState = $<HTMLSelectElement>('wait-state');
const waitMatch = $<HTMLSelectElement>('wait-match');
const waitRun = $<HTMLButtonElement>('wait-run');
const a11yMsg = $('a11y-msg');

let me: Me | null = null;
let devices: Device[] = [];
let workflows: Workflow[] = [];
let openId: string | null = null;
const thumbs = new Map<string, string>(); // device id → object URL
let pollTimer = 0, thumbTimer = 0;

let activeTab = 'touch';
let elements: ElementInfo[] = [];
let apps: AppItem[] = [];
let appsLoadedFor: string | null = null;
let elementsTimer = 0;
let overlayKey = '';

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

function a11ySay(text: string, bad = false) {
  a11yMsg.textContent = text;
  a11yMsg.classList.toggle('bad', bad);
}

function onEnter(input: HTMLInputElement, fn: () => void) {
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); fn(); }
  });
}

// ---------- login ----------

function showLogin() {
  me = null;
  clearInterval(pollTimer); clearInterval(thumbTimer);
  clearTimeout(elementsTimer);
  if (detail.open) detail.close();
  topEl.hidden = true; gridEl.hidden = true; loginEl.hidden = false;
  ($('login-form').querySelector('input') as HTMLInputElement).focus();
}

const loginPass = $('login-password') as HTMLInputElement;
const togglePass = $('toggle-pass') as HTMLButtonElement;

function setPassVisible(visible: boolean) {
  loginPass.type = visible ? 'text' : 'password';
  togglePass.textContent = visible ? 'Ẩn' : 'Hiện';
  togglePass.setAttribute('aria-pressed', String(visible));
  togglePass.setAttribute('aria-label', visible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu');
}

togglePass.addEventListener('click', () => {
  setPassVisible(loginPass.type === 'password');
  loginPass.focus();
});

$('login-form').addEventListener('reset', () => setPassVisible(false));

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
  b.innerHTML = '<div class="thumb-wrap"><div class="thumb"><span>Đang chờ hình…</span></div><span class="badge"></span></div>'
    + '<div class="card-info"><div class="name"></div><div class="sub model"></div><div class="sub holder"></div><div class="sub wf-name"></div></div>';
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
    const wfEl = el.querySelector('.wf-name') as HTMLElement;
    if (d.run?.state === 'running') wfEl.textContent = `▶ ${d.run.name} · bước ${d.run.step}/${d.run.total}`;
    else if (d.workflow && workflows.some(w => w.id === d.workflow)) wfEl.textContent = `Kịch bản: ${workflows.find(w => w.id === d.workflow)!.name}`;
    else wfEl.textContent = '';
    wfEl.hidden = !wfEl.textContent;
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
  void api<{ workflows: Workflow[] }>('GET', '/api/workflows').then(v => {
    workflows = v.workflows;
    renderGrid();
    if (openId) renderDetail();
  }).catch(() => { /* the grid still works without workflows */ });
  void poll().then(refreshThumbs);
  pollTimer = window.setInterval(poll, POLL_MS);
  thumbTimer = window.setInterval(refreshThumbs, THUMB_MS);
}

// ---------- tabs ----------

function applyTabVisibility() {
  for (const b of tabsEl.querySelectorAll<HTMLButtonElement>('.tab')) {
    const on = b.dataset.tab === activeTab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  }
  $('tab-touch').hidden = activeTab !== 'touch';
  $('tab-a11y').hidden = activeTab !== 'a11y';
  $('tab-workflow').hidden = activeTab !== 'workflow';
  renderOverlay(true);
}

function setTab(tab: string) {
  const changed = activeTab !== tab;
  activeTab = tab;
  applyTabVisibility();
  if (tab === 'a11y' && changed) {
    void loadApps();
    void loadElements();
  }
}

tabsEl.addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('.tab');
  if (b?.dataset.tab) setTab(b.dataset.tab);
});

// ---------- one phone ----------

const current = () => devices.find(d => d.id === openId) ?? null;

function openDetail(id: string) {
  openId = id;
  live.src = `/api/devices/${id}/stream`;
  ($('download') as HTMLAnchorElement).href = `/api/devices/${id}/frame.jpg`;
  ($('download') as HTMLAnchorElement).download = `${id}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.jpg`;
  say('');
  clearTimeout(elementsTimer);
  elements = []; apps = []; appsLoadedFor = null; overlayKey = '';
  elementsList.replaceChildren(); elementsCount.textContent = '';
  a11yMsg.textContent = ''; a11yMsg.classList.remove('bad');
  elementsFilter.value = ''; urlInput.value = ''; tapText.value = ''; scrollUntil.value = '';
  waitText.value = ''; waitTimeout.value = '5'; waitState.value = 'appeared'; waitMatch.value = 'auto';
  scrollResult.hidden = true; scrollResult.textContent = '';
  a11yOverlayToggle.checked = true;
  appSelect.replaceChildren();
  const opt = document.createElement('option');
  opt.value = ''; opt.textContent = 'Đang tải danh sách app…';
  appSelect.append(opt);
  activeTab = 'touch';
  applyTabVisibility();
  renderDetail();
  detail.showModal();
}

function canTouch(d: Device | null): string | null {
  if (!d) return 'Không có máy';
  if (me?.role !== 'operator') return 'Tài khoản chỉ xem';
  if (d.run?.state === 'running') return 'Đang chạy kịch bản trên máy này';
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
  stageState.textContent = label;
  $('detail-holder').textContent = d.holder ? `Đang điều khiển: ${d.holder}${d.mine ? ' (bạn)' : ''}` : 'Chưa ai điều khiển';
  const operator = me?.role === 'operator';
  tabsEl.hidden = !operator;
  if (!operator && activeTab !== 'touch') { activeTab = 'touch'; applyTabVisibility(); }
  controlBtn.hidden = !operator;
  controlBtn.textContent = d.mine ? 'Nhả quyền điều khiển' : 'Điều khiển';
  controlBtn.classList.toggle('holding', !!d.mine);
  controlBtn.disabled = !d.mine && !!d.holder;
  const blocked = canTouch(d);
  screenEl.classList.toggle('controlling', !blocked);
  screenMsg.textContent = operator && d.mine ? (blocked ?? '') : '';
  const busy = d.run?.state === 'running';
  const buttonsOff = !operator || !d.mine || d.state !== 'Ready' || busy;
  for (const b of $('buttons').querySelectorAll('button')) b.disabled = buttonsOff;
  ($('type-form').querySelector('button') as HTMLButtonElement).disabled = buttonsOff;
  $('type-form').hidden = !operator;
  $('buttons').hidden = !operator;
  updateA11yControls(d, operator);
  if (d.display) phoneFrame.style.aspectRatio = `${d.display.width} / ${d.display.height}`;
  renderWorkflows(d, operator);
  renderOverlay();
}

function updateA11yControls(d: Device, operator: boolean) {
  const blocked = !operator || !!canTouch(d);
  const actionBtns: HTMLButtonElement[] = [appLaunch, appQuit, urlOpen, tapTextRun, scrollRun, waitRun, ...document.querySelectorAll<HTMLButtonElement>('[data-scroll]')];
  for (const b of actionBtns) b.disabled = blocked;
  appSelect.disabled = blocked;
  appsRefresh.disabled = !operator || d.state !== 'Ready';
  elementsRefresh.disabled = !operator || d.state !== 'Ready';
}

// ---------- accessibility (through iphone-control MCP) ----------

function scheduleElementsRefresh() {
  clearTimeout(elementsTimer);
  elementsTimer = window.setTimeout(() => {
    if (openId && activeTab === 'a11y') void loadElements(true);
  }, 900);
}

async function agentCall(action: string, params: Record<string, unknown> = {}, refresh = true): Promise<AgentResponse | null> {
  const d = current();
  if (!d) return null;
  a11ySay('Đang thao tác trên máy…');
  try {
    const r = await api<AgentResponse>('POST', `/api/devices/${d.id}/agent`, { action, ...params });
    a11ySay(r.message || 'Xong');
    if (r.elements) { elements = r.elements; renderElements(!!r.truncated); }
    else if (refresh && activeTab === 'a11y') scheduleElementsRefresh();
    void poll();
    return r;
  } catch (x) {
    a11ySay((x as Error).message, true);
    void poll();
    return null;
  }
}

async function loadApps(force = false) {
  const d = current();
  if (!d) return;
  if (!force && appsLoadedFor === d.id) return;
  try {
    const v = await api<{ apps: AppItem[] }>('GET', `/api/devices/${d.id}/apps`);
    if (current()?.id !== d.id) return;
    apps = v.apps;
    appsLoadedFor = d.id;
    const prev = appSelect.value;
    appSelect.replaceChildren();
    if (!apps.length) {
      const o = document.createElement('option'); o.value = ''; o.textContent = '(Không có app)'; appSelect.append(o);
      return;
    }
    for (const a of apps) {
      const o = document.createElement('option');
      o.value = a.bundleId; o.textContent = a.name;
      appSelect.append(o);
    }
    if (prev && apps.some(a => a.bundleId === prev)) appSelect.value = prev;
  } catch (x) {
    if (current()?.id === d.id) a11ySay((x as Error).message, true);
  }
}

async function loadElements(quiet = false) {
  const d = current();
  if (!d) return;
  if (!quiet) a11ySay('Đang đọc màn hình…');
  try {
    const v = await api<{ elements: ElementInfo[]; truncated: boolean }>('POST', `/api/devices/${d.id}/elements`, {
      filter: elementsFilter.value.trim(), limit: 80,
    });
    if (current()?.id !== d.id) return;
    elements = v.elements;
    renderElements(v.truncated);
    if (!quiet) a11ySay(elements.length ? `Đã đọc ${elements.length} phần tử` : 'Không thấy phần tử nào');
  } catch (x) {
    if (current()?.id === d.id) a11ySay((x as Error).message, true);
  }
}

function elementLabel(e: ElementInfo): string {
  return e.label || e.value || e.name || e.id || '';
}

function renderElements(truncated: boolean) {
  elementsCount.textContent = elements.length ? `${elements.length}${truncated ? '+' : ''}` : '';
  elementsList.replaceChildren();
  if (!elements.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Chưa đọc màn hình. Bấm "Đọc" để lấy các phần tử đang hiển thị.';
    elementsList.append(li);
  } else {
    for (const e of elements) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'el-item';
      const full = elementLabel(e) || `(${e.type})`;
      const kind = document.createElement('span'); kind.className = 'el-kind'; kind.textContent = e.type;
      const name = document.createElement('span'); name.className = 'el-label'; name.textContent = full.slice(0, 70);
      const pos = document.createElement('span'); pos.className = 'el-pos'; pos.textContent = `(${Math.round(e.x)}, ${Math.round(e.y)})`;
      b.append(kind, name, pos);
      b.title = `${e.type} · ${full}`;
      b.addEventListener('click', () => { void agentCall('tap', { x: e.x, y: e.y }); });
      li.append(b);
      elementsList.append(li);
    }
  }
  renderOverlay();
}

function renderOverlay(force = false) {
  const d = current();
  const show = !!d && activeTab === 'a11y' && a11yOverlayToggle.checked && !!d.display && d.display.rotation === 0;
  const key = [openId, activeTab, show, a11yOverlayToggle.checked, d?.display?.id ?? '', d?.display?.width ?? 0, d?.display?.height ?? 0,
    elements.map(e => `${e.type}:${elementLabel(e)}:${e.x},${e.y}`).join('|')].join('|');
  if (!force && key === overlayKey) return;
  overlayKey = key;
  if (!show || !d?.display || elements.length === 0) {
    a11yLayer.hidden = true;
    a11yLayer.replaceChildren();
    return;
  }
  const dw = d.display.width, dh = d.display.height;
  const items = elements.filter(e => elementLabel(e) && typeof e.x === 'number' && typeof e.y === 'number' && e.x >= 0 && e.y >= 0 && e.x <= dw && e.y <= dh);
  a11yLayer.replaceChildren(...items.map(e => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'a11y-chip';
    chip.style.left = `${(e.x / dw) * 100}%`;
    chip.style.top = `${(e.y / dh) * 100}%`;
    const label = elementLabel(e);
    chip.textContent = label.slice(0, 24);
    chip.title = `${e.type} · ${label}`;
    chip.addEventListener('click', ev => {
      ev.stopPropagation();
      void agentCall('tap', { x: e.x, y: e.y });
    });
    return chip;
  }));
  a11yLayer.hidden = items.length === 0;
}

appsRefresh.addEventListener('click', () => void loadApps(true));

appLaunch.addEventListener('click', async () => {
  const app = appSelect.value;
  if (!app) { a11ySay('Chọn app trước khi mở', true); return; }
  await agentCall('launch_app', { app });
});

appQuit.addEventListener('click', async () => {
  const app = appSelect.value;
  if (!app) { a11ySay('Chọn app trước khi đóng', true); return; }
  await agentCall('terminate_app', { app });
});

urlOpen.addEventListener('click', async () => {
  const url = urlInput.value.trim();
  if (!url) { a11ySay('Nhập URL trước khi mở', true); urlInput.focus(); return; }
  const r = await agentCall('open_url', { url });
  if (r) urlInput.value = '';
});
onEnter(urlInput, () => urlOpen.click());

tapTextRun.addEventListener('click', async () => {
  const text = tapText.value.trim();
  if (!text) { a11ySay('Nhập chữ cần chạm trên màn hình', true); tapText.focus(); return; }
  const params: Record<string, unknown> = { text, match: tapMatch.value };
  if (tapKind.value) params.kind = tapKind.value;
  if (tapScroll.checked) params.scroll = 'down';
  const r = await agentCall('tap_element', params);
  if (r) tapText.value = '';
});
onEnter(tapText, () => tapTextRun.click());

elementsRefresh.addEventListener('click', () => void loadElements());
onEnter(elementsFilter, () => void loadElements());

a11yOverlayToggle.addEventListener('change', () => {
  overlayKey = '';
  if (a11yOverlayToggle.checked && elements.length === 0) void loadElements();
  else renderOverlay(true);
});

scrollRun.addEventListener('click', async () => {
  const until = scrollUntil.value.trim();
  const params: Record<string, unknown> = { scroll: scrollDir.value };
  if (until) params.until = until;
  scrollResult.hidden = true;
  scrollResult.textContent = '';
  const r = await agentCall('scroll_collect', params);
  if (r) {
    const text = r.text || r.message || '';
    scrollResult.textContent = text;
    scrollResult.hidden = !text;
  }
});
onEnter(scrollUntil, () => scrollRun.click());

waitRun.addEventListener('click', async () => {
  const text = waitText.value.trim();
  if (!text) { a11ySay('Nhập chữ cần chờ', true); waitText.focus(); return; }
  const timeout = Math.min(30, Math.max(1, Math.round(Number(waitTimeout.value) || 5)));
  waitTimeout.value = String(timeout);
  const params: Record<string, unknown> = { text, timeout, state: waitState.value, match: waitMatch.value };
  const r = await agentCall('wait_for', params);
  if (r) waitText.value = '';
});
onEnter(waitText, () => waitRun.click());

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-scroll]')) {
  b.addEventListener('click', () => {
    const d = current();
    const disp = d?.display;
    if (!d || !disp) return;
    const down = b.dataset.scroll === 'down';
    const cx = Math.round((disp.width / 2) * 10) / 10;
    const y1 = Math.round(disp.height * (down ? 0.72 : 0.28) * 10) / 10;
    const y2 = Math.round(disp.height * (down ? 0.28 : 0.72) * 10) / 10;
    void agentCall('swipe', { from_x: cx, from_y: y1, to_x: cx, to_y: y2, seconds: 0.3 });
  });
}

// ---------- workflows ----------

const workflowsFor = (d: Device) => workflows.filter(w => !w.devices || w.devices.includes(d.id));

function renderWorkflows(d: Device, operator: boolean) {
  workflowSection.hidden = !operator;
  if (!operator) return;
  const list = workflowsFor(d);
  const running = d.run?.state === 'running';
  // Rebuild options only when the phone, the list or the saved choice changed, so a half-made choice is not reset every poll.
  const sig = `${d.id}|${list.map(w => w.id).join(',')}|${d.workflow ?? ''}`;
  if (workflowSelect.dataset.sig !== sig) {
    workflowSelect.dataset.sig = sig;
    const none = document.createElement('option');
    none.value = '';
    none.textContent = list.length ? '— Chọn kịch bản —' : '(Chưa có kịch bản nào)';
    workflowSelect.replaceChildren(none, ...list.map(w => {
      const o = document.createElement('option');
      o.value = w.id;
      o.textContent = `${w.name} (${w.stepCount} bước)`;
      return o;
    }));
    workflowSelect.value = d.workflow && list.some(w => w.id === d.workflow) ? d.workflow : '';
  }
  workflowSelect.disabled = running;
  const chosen = list.find(w => w.id === workflowSelect.value) ?? null;
  workflowDesc.textContent = chosen?.description ?? '';
  const blocked = running ? 'Đang chạy kịch bản'
    : !chosen ? (list.length ? 'Chọn kịch bản để chạy' : 'Thêm kịch bản vào thư mục workflows/ rồi khởi động lại View Phone')
    : d.state !== 'Ready' ? stateOf(d)[0]
    : d.holder && !d.mine ? `${d.holder} đang điều khiển`
    : '';
  workflowRun.disabled = !!blocked;
  workflowRun.title = blocked;
  workflowRun.textContent = running ? 'Đang chạy…' : '▶ Chạy kịch bản';
  workflowStop.hidden = !running;
  const run = d.run;
  let text = '', cls = '';
  if (run) {
    if (run.state === 'running') text = `Đang chạy "${run.name}" · bước ${run.step}/${run.total}${run.message ? ' · ' + run.message : ''}`;
    else if (run.state === 'done') { text = `Xong "${run.name}" (${run.total} bước)`; cls = 'ok'; }
    else if (run.state === 'stopped') text = `Đã dừng "${run.name}"`;
    else { text = `Lỗi "${run.name}": ${run.message}`; cls = 'bad'; }
  }
  workflowStatus.textContent = text;
  workflowStatus.className = `wf-status ${cls}`;
}

workflowSelect.addEventListener('change', async () => {
  const d = current();
  if (!d) return;
  const value = workflowSelect.value || null;
  workflowSelect.dataset.sig = `${d.id}|${workflowsFor(d).map(w => w.id).join(',')}|${value ?? ''}`;
  try {
    await api('PUT', `/api/devices/${d.id}/workflow`, { workflow: value });
    d.workflow = value;
    renderDetail();
    say(value ? 'Đã lưu kịch bản cho máy này' : 'Đã bỏ chọn kịch bản');
  } catch (x) {
    say((x as Error).message, true);
    delete workflowSelect.dataset.sig;
    void poll();
  }
});

workflowRun.addEventListener('click', async () => {
  const d = current();
  if (!d) return;
  const wfId = workflowSelect.value;
  if (!wfId) { say('Chọn kịch bản trước khi chạy', true); return; }
  workflowRun.disabled = true;
  try {
    await api('POST', `/api/devices/${d.id}/workflow/run`, { workflow: wfId });
    say('Đã bắt đầu kịch bản — máy sẽ tự thao tác');
    await poll();
  } catch (x) {
    say((x as Error).message, true);
    void poll();
  }
});

workflowStop.addEventListener('click', async () => {
  const d = current();
  if (!d) return;
  workflowStop.disabled = true;
  try {
    await api('POST', `/api/devices/${d.id}/workflow/stop`, {});
    say('Đang dừng kịch bản…');
  } catch (x) {
    say((x as Error).message, true);
  } finally {
    workflowStop.disabled = false;
    void poll();
  }
});

// ---------- control / actions ----------

async function releaseIfMine(keepalive = false) {
  const d = current();
  if (!d?.mine) return;
  try { await fetch(`/api/devices/${d.id}/control`, { method: 'DELETE', credentials: 'same-origin', keepalive }); } catch { /* freed after 60 s anyway */ }
}

detail.addEventListener('close', () => {
  void releaseIfMine();
  live.removeAttribute('src'); // stops the stream
  clearTimeout(elementsTimer);
  elements = []; apps = []; appsLoadedFor = null; overlayKey = '';
  a11yLayer.hidden = true; a11yLayer.replaceChildren();
  elementsList.replaceChildren();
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
  const submit = $<HTMLInputElement>('type-submit').checked;
  const replace = $<HTMLInputElement>('type-replace').checked;
  if (replace) {
    const r = await agentCall('type_text', { text: t.value, submit, replace: true });
    if (r) { t.value = ''; say('Đã gửi chữ'); }
    else say(a11yMsg.textContent || 'Không gửi được chữ', true);
  } else {
    await act({ type: 'type', text: t.value, submit });
    if (!msgEl.classList.contains('bad')) t.value = '';
  }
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
