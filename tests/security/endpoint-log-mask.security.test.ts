// Proof (G7): an RPC endpoint — or an error that embeds one — is masked before it reaches the console.
//
//   marked (green while the flaw is open):
//     corepack pnpm exec tsx --test tests/security/endpoint-log-mask.security.test.ts
//   bare (fails on its assertion until the fix):
//     LYBER_RAW=1 corepack pnpm exec tsx --test tests/security/endpoint-log-mask.security.test.ts
//
// G7: RPC api keys never appear in logs, errors or events. Two print sites break it:
//  - lean-attack.ts:83 logs the operator-controlled endpoint itself (${RPC}, taken from
//    SOLANA_RPC_URL) raw, on every run. The repo's own devnet wrappers export exactly this form of
//    URL — https://devnet.helius-rpc.com/?api-key=<key> (lean-r4-eth-devnet-run.sh:15) — so a keyed
//    endpoint prints its key in the banner line.
//  - Nine scripts print error strings unmasked while their endpoint carries (or their guard error
//    embeds) the api-key. assertDevnet's refusal message interpolates conn.rpcEndpoint
//    (src/lean/cluster.ts:17) and the repo documents that web3.js errors embed the endpoint URL
//    (the comment on maskSecrets, src/lean/quote-keeper.ts:24), so any RPC error printed raw by
//    _lean-crank.ts:47/53 and _lean-r3-crank.ts:36 (whose pinned Helius endpoint is ALWAYS keyed,
//    the key read from ~/.helius) or by the seven assertDevnet callers' terminal catches leaks the
//    key of the keyed endpoint the operator supplied.
// The convention exists and is applied at 16 other keyed/guarded scripts' print sites
// (_lean-r4-crank.ts:110, _lean-quote-keeper.ts:426, _lean-round5-setup.ts:264, ...): every error
// print passes maskSecrets / maskPythSecrets / the api-key=*** replace first. The scripts run
// against live clusters with the operator's real keypair, so they cannot be executed in a proof;
// this asserts the property on the repository's own sources instead.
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

/** console.* sites that print an error value or an endpoint variable, with file:line */
function secretPrintSites(src: string, f: string): string[] {
  const out: string[] = [];
  src.split("\n").forEach((l, i) => {
    if (!/console\.(error|log|warn)\(/.test(l)) return;
    const printsError = /\(\s*e\s*\)|String\(e|\(e as Error|\.message \?\? e|\$\{e\}|\$\{String\(e\)|JSON\.stringify\(e\)|"ERR", e/.test(l);
    const printsEndpoint = /\$\{(RPC|rpc|rpcUrl|endpoint)\}/.test(l);
    if ((printsError || printsEndpoint) && !/mask|api-key=\*\*\*/.test(l)) out.push(`${f}:${i + 1}`);
  });
  return out;
}

proof("security: an RPC endpoint or an error that embeds one is masked before it is printed", () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts");
  // only scripts whose endpoint carries an api-key by construction, or whose guard refusal error
  // embeds the endpoint (assertDevnet, src/lean/cluster.ts:17), can leak a key here
  const viol: string[] = [], maskedSites: string[] = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".ts")).sort()) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    if (!/api-key=\${/.test(src) && !/assertDevnet\(/.test(src)) continue;
    const bad = secretPrintSites(src, f);
    if (bad.length) viol.push(...bad);
    else if (/mask|api-key=\*\*\*/.test(src)) maskedSites.push(f);
  }
  for (const s of viol) assert.fail(`${s}: prints an error (or the RPC endpoint) without masking the api-key — route it through maskSecrets/mask/ the api-key=*** replace first, as _lean-r4-crank.ts:110 and _lean-quote-keeper.ts:426 do`);
  assert.ok(maskedSites.length >= 12, `control: at least 12 keyed/guarded scripts must already mask every error print (the check is not vacuous), found ${maskedSites.length}`);
});
