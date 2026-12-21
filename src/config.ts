import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export type Role = 'operator' | 'viewer';

export interface DeviceConfig {
  /** Short id used in URLs, e.g. "xs1" */
  id: string;
  /** Display name */
  name: string;
  /** Base URL of the iphone-control viewer for this phone, e.g. http://127.0.0.1:8200 */
  url: string;
  /** Viewer login token (an operate token; a read-only token makes the phone view-only) */
  token: string;
  /** PEM of the viewer's own certificate, for an https:// viewer on another machine (from `caFile`) */
  ca?: string;
}

export interface UserConfig {
  name: string;
  role: Role;
  /** scrypt$<salt hex>$<hash hex>, written by `npm run add-user` */
  password: string;
}

export interface Config {
  listen: { host: string; port: number };
  /** Folder for the self-signed certificate; relative to the config file */
  tlsDir: string;
  devices: DeviceConfig[];
  users: UserConfig[];
}

const ID = /^[a-z0-9-]{1,32}$/;

function fail(msg: string): never {
  throw new Error(`Cấu hình sai: ${msg}`);
}

/** Checks a parsed config object and fills defaults. Throws an Error naming the bad field. */
export function parseConfig(raw: unknown, baseDir = '.'): Config {
  if (!raw || typeof raw !== 'object') fail('file phải là một object JSON');
  const r = raw as Record<string, any>;

  const listen = { host: '0.0.0.0', port: 8443, ...(r.listen ?? {}) };
  if (typeof listen.host !== 'string' || !listen.host) fail('listen.host');
  if (!Number.isInteger(listen.port) || listen.port < 1 || listen.port > 65535) fail('listen.port phải là số cổng 1–65535');

  if (!Array.isArray(r.devices) || r.devices.length === 0) fail('devices phải có ít nhất một máy');
  const ids = new Set<string>();
  const devices: DeviceConfig[] = r.devices.map((d: any, i: number) => {
    const at = `devices[${i}]`;
    if (!d || typeof d !== 'object') fail(`${at} phải là object`);
    if (typeof d.id !== 'string' || !ID.test(d.id)) fail(`${at}.id chỉ gồm a-z, 0-9, "-" (tối đa 32 ký tự)`);
    if (ids.has(d.id)) fail(`${at}.id "${d.id}" bị trùng`);
    ids.add(d.id);
    let url: URL;
    try { url = new URL(d.url); } catch { fail(`${at}.url không phải địa chỉ hợp lệ`); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') fail(`${at}.url phải bắt đầu bằng http:// hoặc https://`);
    if (typeof d.token !== 'string' || !d.token || d.token.startsWith('<')) fail(`${at}.token chưa điền (lấy bằng: iphone-control viewer token show owner)`);
    const name = typeof d.name === 'string' && d.name.trim() ? d.name.trim() : d.id;
    let ca: string | undefined;
    if (d.caFile !== undefined) {
      if (url.protocol !== 'https:') fail(`${at}.caFile chỉ dùng với url https://`);
      try { ca = readFileSync(resolve(baseDir, String(d.caFile)), 'utf8'); } catch { fail(`${at}.caFile: không đọc được ${d.caFile}`); }
      if (!ca.includes('BEGIN CERTIFICATE')) fail(`${at}.caFile không phải chứng chỉ PEM`);
    }
    return { id: d.id, name, url: url.origin, token: d.token, ...(ca ? { ca } : {}) };
  });

  const users: UserConfig[] = (Array.isArray(r.users) ? r.users : []).map((u: any, i: number) => {
    const at = `users[${i}]`;
    if (typeof u?.name !== 'string' || !u.name) fail(`${at}.name`);
    if (u.role !== 'operator' && u.role !== 'viewer') fail(`${at}.role phải là "operator" hoặc "viewer"`);
    if (typeof u.password !== 'string' || !u.password.startsWith('scrypt$')) fail(`${at}.password phải được tạo bằng npm run add-user`);
    return { name: u.name, role: u.role, password: u.password };
  });

  const tlsDir = resolve(baseDir, typeof r.tlsDir === 'string' && r.tlsDir ? r.tlsDir : 'data/tls');
  return { listen, tlsDir, devices, users };
}

export function loadConfig(path: string): Config {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch {
    throw new Error(`Không đọc được ${path}. Chép viewphone.config.example.json thành viewphone.config.json rồi điền token.`);
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { throw new Error(`${path} không phải JSON hợp lệ: ${(e as Error).message}`); }
  return parseConfig(raw, dirname(resolve(path)));
}
