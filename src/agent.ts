/**
 * Accessibility-style actions routed to iphone-control's MCP server
 * (open app, open URL, tap by text, read the screen, scroll to text...).
 */
import { McpStdio } from './mcp.ts';

export interface AgentOptions {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface AgentRunResult {
  text: string;
  data: any;
  isError: boolean;
}

export class AgentClient {
  private readonly command: string;
  private readonly args: string[];
  private readonly extraEnv: Record<string, string>;
  private readonly timeoutMs: number;

  constructor(opts: AgentOptions) {
    this.command = opts.command;
    this.args = opts.args ?? ['mcp', '--local'];
    this.extraEnv = opts.env ?? {};
    this.timeoutMs = opts.timeoutMs ?? 90_000;
  }

  /** One MCP tool call on the given phone (pinned by IPHONE_UDID). */
  async call(udid: string | null, tool: string, args: Record<string, unknown> = {}): Promise<AgentRunResult> {
    const env: NodeJS.ProcessEnv = { ...process.env, ...this.extraEnv, IPHONE_CONTROL_LANG: 'en' };
    if (udid) env.IPHONE_UDID = udid;
    const mcp = new McpStdio(this.command, this.args, env, this.timeoutMs);
    try {
      await mcp.initialize();
      return await mcp.callTool(tool, args);
    } finally {
      mcp.close();
    }
  }
}

export class AgentInputError extends Error {}

export interface AgentPlan {
  tool: string;
  args: Record<string, unknown>;
  kind: 'action' | 'elements';
}

function str(v: unknown, max = 300): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function coord(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new AgentInputError(`${name} không hợp lệ`);
  return Math.round(v * 10) / 10;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(v)));
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

/** Turns the browser's friendly action request into a safe MCP tool call (or throws AgentInputError). */
export function buildAgentAction(body: unknown): AgentPlan {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const action = typeof b.action === 'string' ? b.action : '';
  const ok = (tool: string, args: Record<string, unknown>, kind: AgentPlan['kind'] = 'action'): AgentPlan => ({ tool, args, kind });

  switch (action) {
    case 'launch_app': {
      const app = str(b.app, 200);
      if (!app) throw new AgentInputError('Chưa chọn app để mở');
      return ok('iphone_launch_app', { app });
    }
    case 'terminate_app': {
      const app = str(b.app, 200);
      if (!app) throw new AgentInputError('Chưa chọn app để đóng');
      return ok('iphone_terminate_app', { app });
    }
    case 'open_url': {
      const url = str(b.url, 2000);
      if (!url || !/^[a-z][a-z0-9+.-]*:/i.test(url)) throw new AgentInputError('URL phải đầy đủ, vd https://… hoặc fb://…');
      return ok('iphone_open_url', { url });
    }
    case 'tap': {
      const args: Record<string, unknown> = { x: coord(b.x, 'x'), y: coord(b.y, 'y') };
      const count = clampInt(b.count, 1, 10, 1);
      if (count > 1) args.count = count;
      return ok('iphone_tap', args);
    }
    case 'tap_element': {
      const text = str(b.text, 200);
      if (!text) throw new AgentInputError('Nhập chữ cần chạm');
      const args: Record<string, unknown> = { text };
      const kind = str(b.kind, 40);
      if (kind) args.kind = kind;
      const match = b.match === 'exact' || b.match === 'contains' ? b.match : 'auto';
      args.match = match;
      const index = clampInt(b.index, 0, 50, 0);
      if (index > 0) args.index = index;
      if (b.scroll === 'down' || b.scroll === 'up') {
        args.scroll = b.scroll;
        args.max_scrolls = clampInt(b.max_scrolls, 1, 15, 8);
      }
      return ok('iphone_tap_element', args);
    }
    case 'scroll_collect': {
      const args: Record<string, unknown> = {
        scroll: b.scroll === 'up' ? 'up' : 'down',
        max_scrolls: clampInt(b.max_scrolls, 1, 15, 8),
      };
      const until = str(b.until, 200);
      if (until) args.until = until;
      const filter = str(b.filter, 100);
      if (filter) args.filter = filter;
      return ok('iphone_scroll_collect', args);
    }
    case 'swipe': {
      const args: Record<string, unknown> = {
        from_x: coord(b.from_x, 'from_x'), from_y: coord(b.from_y, 'from_y'),
        to_x: coord(b.to_x, 'to_x'), to_y: coord(b.to_y, 'to_y'),
        seconds: Math.round(clampNum(b.seconds, 0.05, 3, 0.3) * 100) / 100,
      };
      const hold = clampNum(b.hold, 0, 5, 0);
      if (hold > 0) args.hold = hold;
      return ok('iphone_swipe', args);
    }
    case 'press_button': {
      const button = b.button;
      if (button !== 'home' && button !== 'lock' && button !== 'volume_up' && button !== 'volume_down') {
        throw new AgentInputError('Nút không hợp lệ');
      }
      return ok('iphone_press_button', { button });
    }
    case 'type_text': {
      if (typeof b.text !== 'string' || b.text.length === 0 || b.text.length > 2000) throw new AgentInputError('Chữ phải dài 1–2000 ký tự');
      const args: Record<string, unknown> = { text: b.text };
      if (b.submit === true) args.submit = true;
      if (b.replace === true) args.replace = true;
      if (b.secret === true) args.secret = true;
      return ok('iphone_type_text', args);
    }
    case 'wait_for': {
      const text = str(b.text, 200);
      if (!text) throw new AgentInputError('Nhập chữ cần chờ');
      const args: Record<string, unknown> = { text, timeout: clampNum(b.timeout, 1, 30, 5) };
      if (b.state === 'disappeared') args.state = 'disappeared';
      if (b.match === 'exact' || b.match === 'contains') args.match = b.match;
      const kind = str(b.kind, 40);
      if (kind) args.kind = kind;
      return ok('iphone_wait_for', args);
    }
    default:
      throw new AgentInputError('Thao tác không được hỗ trợ');
  }
}
