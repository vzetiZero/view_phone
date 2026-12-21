import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config.ts';

const device = { id: 'xs1', name: 'XS 1', url: 'http://127.0.0.1:8200', token: 't' };

test('defaults listen to 0.0.0.0:8443', () => {
  const c = parseConfig({ devices: [device] });
  assert.deepEqual(c.listen, { host: '0.0.0.0', port: 8443 });
  assert.equal(c.devices[0].url, 'http://127.0.0.1:8200');
  assert.deepEqual(c.users, []);
});

test('rejects bad device lists with the field name', () => {
  assert.throws(() => parseConfig({}), /devices/);
  assert.throws(() => parseConfig({ devices: [device, device] }), /bị trùng/);
  assert.throws(() => parseConfig({ devices: [{ ...device, id: 'XS 1' }] }), /devices\[0\]\.id/);
  assert.throws(() => parseConfig({ devices: [{ ...device, url: 'ftp://x' }] }), /devices\[0\]\.url/);
  assert.throws(() => parseConfig({ devices: [{ ...device, token: '<iphone-control viewer token show owner>' }] }), /token/);
});

test('rejects users without a hashed password or a known role', () => {
  assert.throws(() => parseConfig({ devices: [device], users: [{ name: 'an', role: 'operator', password: 'plain' }] }), /password/);
  assert.throws(() => parseConfig({ devices: [device], users: [{ name: 'an', role: 'admin', password: 'scrypt$a$b' }] }), /role/);
});

test('rejects an out-of-range port', () => {
  assert.throws(() => parseConfig({ devices: [device], listen: { port: 70000 } }), /listen\.port/);
});

test('caFile is read for an https viewer on another machine', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'vp-ca-'));
  writeFileSync(join(dir, 'mac.pem'), '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n');
  const c = parseConfig({ devices: [{ ...device, url: 'https://192.168.1.20:8200', caFile: 'mac.pem' }] }, dir);
  assert.match(c.devices[0].ca!, /BEGIN CERTIFICATE/);
  assert.throws(() => parseConfig({ devices: [{ ...device, caFile: 'mac.pem' }] }, dir), /chỉ dùng với url https/);
  assert.throws(() => parseConfig({ devices: [{ ...device, url: 'https://x:1', caFile: 'none.pem' }] }, dir), /không đọc được/);
});
