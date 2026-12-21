import { isIPv4 } from 'node:net';

function v4(ip: string): number[] | null {
  if (!isIPv4(ip)) return null;
  return ip.split('.').map(Number);
}

/** Loopback, private (RFC 1918), carrier-grade NAT / Tailscale (100.64/10), link-local, or IPv6 ULA / link-local. */
export function isPrivateAddress(address: string | undefined): boolean {
  if (!address) return false;
  let ip = address.toLowerCase();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  const a = v4(ip);
  if (a) {
    const [x, y] = a;
    return x === 127 || x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168)
      || (x === 100 && y >= 64 && y <= 127) || (x === 169 && y === 254);
  }
  return ip === '::1' || /^f[cd][0-9a-f]{2}:/.test(ip) || /^fe[89ab][0-9a-f]:/.test(ip);
}
