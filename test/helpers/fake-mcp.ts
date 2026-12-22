/**
 * TEST ONLY: a tiny stand-in for `iphone-control mcp --local`, so workflow tests can run without a phone.
 * It logs every tools/call to FAKE_MCP_LOG (JSON lines) and answers initialize / tools/call.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SCRIPT = String.raw`
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const log = process.env.FAKE_MCP_LOG;
const send = obj => process.stdout.write(JSON.stringify(obj) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const text = t => ({ content: [{ type: 'text', text: t }] });

createInterface({ input: process.stdin }).on('line', line => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    reply(msg.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-mcp', version: '1' } });
    return;
  }
  if (msg.method === 'notifications/initialized') return;
  if (msg.method === 'tools/call') {
    const { name, arguments: args } = msg.params;
    if (log) appendFileSync(log, JSON.stringify({ name, args, udid: process.env.IPHONE_UDID || null }) + '\n');
    if (name === 'iphone_fail') {
      const r = text('máy từ chối');
      r.isError = true;
      reply(msg.id, r);
      return;
    }
    if (name === 'iphone_slow') {
      setTimeout(() => reply(msg.id, text('xong chậm')), 8000);
      return;
    }
    if (name === 'iphone_list_apps') {
      reply(msg.id, text('Facebook\tcom.facebook.Facebook\nSettings\tcom.apple.Preferences'));
      return;
    }
    if (name === 'iphone_list_elements') {
      reply(msg.id, {
        content: [{ type: 'text', text: 'Button "Cài đặt" @(100,200) 80x40' }],
        structuredContent: { elements: [{ type: 'Button', label: 'Cài đặt', x: 100, y: 200, width: 80, height: 40 }], truncated: false },
      });
      return;
    }
    if (name === 'iphone_tap_element' && args && args.text === 'missing') {
      const r = text('No element with text "missing"');
      r.isError = true;
      reply(msg.id, r);
      return;
    }
    reply(msg.id, text('ok'));
  }
});
`;

export interface FakeMcp {
  command: string;
  args: string[];
  logFile: string;
  env: Record<string, string>;
  /** Calls logged so far */
  calls(): { name: string; args: Record<string, unknown>; udid: string | null }[];
}

export function makeFakeMcp(dir: string): FakeMcp {
  const script = join(dir, 'fake-mcp.mjs');
  const logFile = join(dir, 'mcp-calls.log');
  writeFileSync(script, SCRIPT);
  return {
    command: process.execPath,
    args: [script],
    logFile,
    env: { FAKE_MCP_LOG: logFile },
    calls() {
      try {
        return readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
      } catch { return []; }
    },
  };
}
