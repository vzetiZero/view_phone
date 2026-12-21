/**
 * Adds or updates a login in viewphone.config.json.
 *   npm run add-user -- <name> <operator|viewer>
 * The password is asked for without showing it, and stored only as a scrypt hash.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hashPassword } from '../src/auth.ts';

function ask(prompt: string): Promise<string> {
  return new Promise((done, fail) => {
    const input = process.stdin;
    process.stdout.write(prompt);
    if (!input.isTTY) {
      let data = '';
      input.setEncoding('utf8');
      input.on('data', c => { data += c; });
      input.on('end', () => done(data.split(/\r?\n/)[0] ?? ''));
      return;
    }
    let value = '';
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    const onData = (s: string) => {
      for (const ch of s) {
        if (ch === '\r' || ch === '\n') {
          input.setRawMode(false); input.pause(); input.off('data', onData);
          process.stdout.write('\n');
          done(value);
          return;
        }
        if (ch === '\u0003') { input.setRawMode(false); fail(new Error('Đã hủy')); return; }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    input.on('data', onData);
  });
}

async function main() {
  const [name, role] = process.argv.slice(2);
  if (!name || (role !== 'operator' && role !== 'viewer')) {
    console.error('Cách dùng: npm run add-user -- <tên> <operator|viewer>\n  operator: xem và điều khiển · viewer: chỉ xem');
    process.exit(1);
  }
  const path = resolve(process.env.VIEWPHONE_CONFIG ?? 'viewphone.config.json');
  let config: any;
  try { config = JSON.parse(readFileSync(path, 'utf8')); } catch {
    console.error(`Không đọc được ${path}. Chép viewphone.config.example.json thành viewphone.config.json trước.`);
    process.exit(1);
  }
  const pw = await ask(`Mật khẩu cho ${name}: `);
  if (pw.length < 8) { console.error('Mật khẩu cần ít nhất 8 ký tự.'); process.exit(1); }
  if (process.stdin.isTTY) {
    const again = await ask('Nhập lại: ');
    if (again !== pw) { console.error('Hai lần nhập không khớp.'); process.exit(1); }
  }
  config.users = (Array.isArray(config.users) ? config.users : []).filter((u: any) => u?.name !== name);
  config.users.push({ name, role, password: hashPassword(pw) });
  writeFileSync(path, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  console.log(`Đã lưu tài khoản ${name} (${role}) vào ${path}. Khởi động lại View Phone để áp dụng.`);
}

main().catch(e => { console.error((e as Error).message); process.exit(1); });
