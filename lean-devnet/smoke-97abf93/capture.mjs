// DEVNET ONLY. Preloaded by run.sh (NODE_OPTIONS --import): every Keypair.generate() secret is appended to $CAPTURE_FILE (mode 600,
// one JSON byte array per line) so teardown can sign as the throwaway owners / authorities the kit suites create. Nothing is printed.
// Both the ESM and the CJS instance of @solana/web3.js are patched (a suite may load either).
import fs from "fs";
import { createRequire } from "module";
const F = process.env.CAPTURE_FILE;
if (F) {
  const req = createRequire(`${process.cwd()}/package.json`);
  const patch = (Keypair) => {
    if (!Keypair || Keypair.__captured) return;
    const orig = Keypair.generate.bind(Keypair);
    Keypair.generate = () => { const k = orig(); fs.appendFileSync(F, JSON.stringify(Array.from(k.secretKey)) + "\n", { mode: 0o600 }); return k; };
    Keypair.__captured = true;
  };
  try { patch((await import("@solana/web3.js")).Keypair); } catch { /* not resolvable from here */ }
  try { patch(req("@solana/web3.js").Keypair); } catch { /* no CJS build */ }
}
