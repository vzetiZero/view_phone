/** Small MCP stdio client used to talk to `iphone-control mcp --local`. */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface ToolResult {
  text: string;
  /** structuredContent when the tool returns one (e.g. iphone_list_elements) */
  data: any;
  isError: boolean;
}

export class McpStdio {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly timeoutMs: number;
  private readonly pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private nextId = 0;
  private closed = false;
  private closeReason: Error | null = null;

  constructor(command: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number) {
    this.timeoutMs = timeoutMs;
    this.child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const rl = createInterface({ input: this.child.stdout });
    rl.on('line', line => this.onLine(line));
    this.child.on('error', e => this.fail(new Error(`Không chạy được ${command}: ${e.message}`)));
    this.child.on('exit', (code, signal) => this.fail(new Error(`iphone-control MCP đã thoát (${signal ?? `mã ${code}`})`)));
    this.child.stdin.on('error', () => { /* process went away; handled by exit */ });
    this.child.stderr.resume(); // keep the pipe drained so the child never blocks on logs
  }

  private onLine(line: string) {
    let msg: any;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== 'object' || msg.id === undefined) return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(String(msg.error.message ?? 'MCP error')));
    else p.resolve(msg.result);
  }

  private fail(err: Error) {
    if (!this.closeReason) this.closeReason = err;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }

  request(method: string, params: unknown): Promise<any> {
    if (this.closed || this.closeReason) return Promise.reject(this.closeReason ?? new Error('MCP đã đóng'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`iphone-control không trả lời sau ${Math.round(this.timeoutMs / 1000)} giây`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  notify(method: string): void {
    if (this.closed || this.closeReason) return;
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  }

  async initialize(): Promise<void> {
    await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'view-phone', version: '0.1.0' },
    });
    this.notify('notifications/initialized');
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const r = await this.request('tools/call', { name, arguments: args });
    const content = Array.isArray(r?.content) ? r.content : [];
    const texts: string[] = [];
    for (const c of content) {
      if (c && c.type === 'text' && typeof c.text === 'string') texts.push(c.text);
    }
    return { text: texts.join('\n'), data: r?.structuredContent ?? null, isError: r?.isError === true };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const reason = new Error('Đã đóng kết nối tới iphone-control');
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(reason); }
    this.pending.clear();
    try { this.child.stdin.end(); } catch { /* already gone */ }
    try { this.child.kill('SIGTERM'); } catch { /* already gone */ }
    const t = setTimeout(() => { try { this.child.kill('SIGKILL'); } catch { /* already gone */ } }, 1500);
    t.unref();
  }
}
