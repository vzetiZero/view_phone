// Stands in for `openssl pkeyutl -verify -rawin -pubin -keyform DER -inkey K -in M -sigfile S`,
// the one OpenSSL 3 command the iphone-control installer needs. macOS ships LibreSSL, which has
// no Ed25519, and Homebrew no longer installs on Intel Macs. Same check, done with Node's crypto.
// Exit 0 = valid signature, 1 = invalid, 2 = unsupported arguments.
import { readFileSync } from 'node:fs';
import { createPublicKey, verify } from 'node:crypto';

const args = process.argv.slice(2);
const value = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
const need = ['pkeyutl', '-verify', '-rawin', '-pubin'];
const inkey = value('-inkey'), input = value('-in'), sigfile = value('-sigfile');
if (!need.every(a => args.includes(a)) || value('-keyform') !== 'DER' || !inkey || !input || !sigfile) {
  console.error('ed25519-verify: only "pkeyutl -verify -rawin -pubin -keyform DER" is supported');
  process.exit(2);
}
try {
  const key = createPublicKey({ key: readFileSync(inkey), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('not an Ed25519 key');
  const ok = verify(null, readFileSync(input), key, readFileSync(sigfile));
  console.log(ok ? 'Signature Verified Successfully' : 'Signature Verification Failure');
  process.exit(ok ? 0 : 1);
} catch (e) {
  console.error(`ed25519-verify: ${e.message}`);
  process.exit(1);
}
