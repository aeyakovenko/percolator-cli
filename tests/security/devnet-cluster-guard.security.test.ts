// Proof (G8): a devnet signing script asserts the devnet genesis before it signs and sends.
//
//   marked (green while the flaw is open):
//     corepack pnpm exec tsx --test tests/security/devnet-cluster-guard.security.test.ts
//   bare (fails on its assertion until the fix):
//     LYBER_RAW=1 corepack pnpm exec tsx --test tests/security/devnet-cluster-guard.security.test.ts
//
// src/lean/cluster.ts:3 states the repository's own rule: "Every signing lean script must call
// assertDevnet before sending", and G8 makes it a guarantee. A devnet script is one whose own
// default endpoint is devnet (the api.devnet.solana.com literal) and that signs and sends
// (sendAndConfirmTransaction / sendRawTransaction / conn.sendTransaction / signTransaction).
// Twelve such scripts send with no genesis assertion anywhere in the file: with SOLANA_RPC_URL in
// the environment (the override their own headers document, and the one the lean-upgrade battery
// wrappers export), the script signs with the operator keypair and sends to whatever cluster that
// URL names — exactly the confusion the guard exists to stop (cluster.ts:1-4: the operator wallet
// holds mainnet SOL and the lean programs are devnet-only). The guard is the repo's own convention
// at 13 other devnet senders: assertDevnet (lean-attack.ts:79), the inline genesis comparison
// (_r4-eth-devnet-setup.ts:30 and the other _r4-* rehearsals), guard() from _lean-upgrade-lib.ts:47
// (which also refuses the shared/live program ids), and the DEVNET_GENESIS check
// (_lean-keeper-resume-test.ts:51). The scripts run against live clusters with the operator's real
// keypair, so they cannot be executed in a proof; this asserts the property on the repository's own
// sources instead (the file names the cluster it is about to sign for, like the 13 controls do).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const proof = (title: string, body: (t: any) => Promise<void> | void) =>
  test(title, async (t) => {
    const outcome = await Promise.resolve().then(() => body(t)).then(() => "passed", (error: unknown) => error);
    if (outcome !== "passed" && (process.env.LYBER_RAW || !(outcome instanceof assert.AssertionError))) throw outcome;
    if (process.env.LYBER_RAW) return;
    assert.notEqual(outcome, "passed", `${title}: the flaw is fixed. Replace proof( with test( and keep it.`);
  });

const SENDS = /sendAndConfirmTransaction|sendRawTransaction|conn\.sendTransaction|signTransaction\(/;
const DEVNET_DEFAULT = /api\.devnet\.solana\.com/;
const DEVNET_GUARD = /assertDevnet\(|getGenesisHash\(\)|guard\(\)/;

proof("security: every devnet signing script asserts the devnet genesis before sending", () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts");
  const viol: string[] = [], ctrl: string[] = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".ts")).sort()) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    if (!SENDS.test(src) || !DEVNET_DEFAULT.test(src)) continue;
    (DEVNET_GUARD.test(src) ? ctrl : viol).push(f);
  }
  for (const f of viol) assert.fail(`${f}: signs and sends on devnet (default endpoint api.devnet.solana.com, SOLANA_RPC_URL override) with no devnet genesis assertion (assertDevnet / getGenesisHash / guard()) anywhere — add the cluster guard, as the 13 controls do`);
  assert.ok(ctrl.length >= 13, `control: at least 13 devnet senders must already assert the devnet genesis (the check is not vacuous), found ${ctrl.length}`);
  assert.ok(viol.length >= 10, `expected at least 10 unguarded devnet senders, found ${viol.length}`);
});
