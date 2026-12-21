import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Role, UserConfig } from './config.ts';

const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
const FAIL_WINDOW_MS = 60 * 1000;
const MAX_FAILS = 10;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [kind, saltHex, hashHex] = stored.split('$');
  if (kind !== 'scrypt' || !saltHex || !hashHex) return false;
  const want = Buffer.from(hashHex, 'hex');
  const got = scryptSync(password, Buffer.from(saltHex, 'hex'), want.length);
  return want.length > 0 && timingSafeEqual(want, got);
}

export interface Session {
  id: string;
  user: string;
  role: Role;
  lastSeen: number;
}

export type LoginResult = { ok: true; session: Session } | { ok: false; status: 401 | 429 };

export class Auth {
  private readonly sessions = new Map<string, Session>();
  private fails: number[] = [];
  private readonly users: UserConfig[];
  private readonly now: () => number;

  constructor(users: UserConfig[], now: () => number = Date.now) {
    this.users = users;
    this.now = now;
  }

  login(name: string, password: string): LoginResult {
    const t = this.now();
    this.fails = this.fails.filter(f => t - f < FAIL_WINDOW_MS);
    // counted over all names, so guessing many names doesn't get around it
    if (this.fails.length >= MAX_FAILS) return { ok: false, status: 429 };
    const user = this.users.find(u => u.name === name);
    // hash anyway for an unknown name, so timing doesn't tell which names exist
    const ok = verifyPassword(password, user?.password ?? 'scrypt$00$00') && !!user;
    if (!ok || !user) { this.fails.push(t); return { ok: false, status: 401 }; }
    const session: Session = { id: randomBytes(32).toString('base64url'), user: user.name, role: user.role, lastSeen: t };
    this.sessions.set(session.id, session);
    return { ok: true, session };
  }

  /** The session for a cookie value, refreshed; null when unknown or idle too long. */
  check(id: string | undefined): Session | null {
    if (!id) return null;
    const s = this.sessions.get(id);
    if (!s) return null;
    const t = this.now();
    if (t - s.lastSeen > SESSION_IDLE_MS) { this.sessions.delete(id); return null; }
    s.lastSeen = t;
    return s;
  }

  logout(id: string): void {
    this.sessions.delete(id);
  }
}
