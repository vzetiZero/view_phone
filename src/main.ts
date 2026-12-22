import https from 'node:https';
import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname, networkInterfaces } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from 'selfsigned';
import { AgentClient } from './agent.ts';
import { Auth } from './auth.ts';
import { loadConfig } from './config.ts';
import { DeviceHub } from './device-hub.ts';
import { isPrivateAddress } from './net.ts';
import { createApp } from './server.ts';
import { DeviceWorkflowStore, WorkflowRunner, loadWorkflows } from './workflows.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && isPrivateAddress(a.address)) out.push(a.address);
  }
  return out;
}

/** The self-signed certificate, made again when this machine has a LAN address it doesn't cover. */
async function certificate(dir: string, ips: string[]): Promise<{ key: string; cert: string }> {
  const keyPath = join(dir, 'key.pem'), certPath = join(dir, 'cert.pem'), metaPath = join(dir, 'names.json');
  const names = { host: hostname(), ips: ['127.0.0.1', ...ips] };
  if (existsSync(keyPath) && existsSync(certPath) && existsSync(metaPath)) {
    const old = JSON.parse(readFileSync(metaPath, 'utf8')) as typeof names;
    const valid = new Date(new X509Certificate(readFileSync(certPath)).validTo).getTime() > Date.now() + 7 * 86_400_000;
    if (valid && old.host === names.host && names.ips.every(ip => old.ips.includes(ip))) {
      return { key: readFileSync(keyPath, 'utf8'), cert: readFileSync(certPath, 'utf8') };
    }
  }
  mkdirSync(dir, { recursive: true });
  const notAfter = new Date();
  notAfter.setFullYear(notAfter.getFullYear() + 2);
  const host = names.host.toLowerCase();
  const pems = await generate([{ name: 'commonName', value: 'View Phone' }], {
    keyType: 'ec',
    algorithm: 'sha256',
    notAfterDate: notAfter,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 2, value: host },
          ...(host.endsWith('.local') ? [] : [{ type: 2 as const, value: `${host}.local` }]),
          ...names.ips.map(ip => ({ type: 7 as const, ip })),
        ],
      },
    ],
  });
  writeFileSync(keyPath, pems.private, { mode: 0o600 });
  writeFileSync(certPath, pems.cert);
  writeFileSync(metaPath, JSON.stringify(names));
  return { key: pems.private, cert: pems.cert };
}

async function main() {
  const configPath = resolve(process.argv[2] ?? join(root, 'viewphone.config.json'));
  const config = loadConfig(configPath);
  if (config.users.length === 0) {
    console.error('Chưa có tài khoản nào. Tạo bằng:  npm run add-user -- <tên> operator');
    process.exit(1);
  }

  const ips = lanAddresses();
  const tls = await certificate(config.tlsDir, ips);
  const fingerprint = new X509Certificate(tls.cert).fingerprint256;

  const hubs = config.devices.map(d => new DeviceHub(d));
  for (const h of hubs) h.start();

  let workflows: ReturnType<typeof loadWorkflows> = [];
  try { workflows = loadWorkflows(join(root, 'workflows')); } catch (e) {
    console.error(`Không nạp được kịch bản: ${(e as Error).message}`);
  }
  const localBin = join(homedir(), '.local/bin/iphone-control');
  const command = process.env.IPHONE_CONTROL_BIN || (existsSync(localBin) ? localBin : 'iphone-control');
  const runner = new WorkflowRunner({ workflows, command });
  const workflowStore = new DeviceWorkflowStore(join(root, 'data/device-workflows.json'));
  const agent = new AgentClient({ command });

  const app = createApp({ hubs, auth: new Auth(config.users), publicDir: join(root, 'public'), runner, workflowStore, agent });
  const server = https.createServer({ key: tls.key, cert: tls.cert }, app);

  server.on('error', (e: NodeJS.ErrnoException) => {
    console.error(e.code === 'EADDRINUSE' ? `Cổng ${config.listen.port} đang bị dùng. Đổi "listen.port" trong cấu hình.` : e.message);
    process.exit(1);
  });
  server.listen(config.listen.port, config.listen.host, () => {
    const port = config.listen.port;
    console.log(`View Phone đang chạy với ${hubs.length} máy: ${hubs.map(h => h.config.name).join(', ')}`);
    const shown = config.listen.host === '0.0.0.0' ? ips : [config.listen.host];
    for (const ip of shown) console.log(`  Mở trên máy cùng Wi-Fi:  https://${ip}:${port}`);
    console.log(`  Trên máy này:            https://localhost:${port}`);
    console.log(`  Dấu vân tay chứng chỉ (so khi trình duyệt cảnh báo):\n  SHA-256 ${fingerprint}`);
  });

  const shutdown = () => {
    runner.stopAll();
    for (const h of hubs) h.stop();
    server.closeAllConnections();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch(e => {
  console.error((e as Error).message);
  process.exit(1);
});
