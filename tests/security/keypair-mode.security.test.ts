// Proof: a signing keypair persisted by a script is written with an explicit mode 0600, not the umask default.
//
//   marked (green while the flaw is open):
//     corepack pnpm exec tsx --test tests/security/keypair-mode.security.test.ts
//   bare (fails on its assertion until the fix):
//     LYBER_RAW=1 corepack pnpm exec tsx --test tests/security/keypair-mode.security.test.ts
//
// The repository's own rule, applied at every other keypair write (lean-mainnet-r4-bounty.ts:36,
// lean-mainnet-r4-eth.ts:271/664, lean-mainnet-r4-scale.ts:618, lean-mainnet-r4-amm-b8208ca.ts:365,
// _lean-round5-setup.ts:106, _lean-upgrade-lib.ts:37, _lean-upgrade-funding124.ts:128,
// _lean-keeper-resume-test.ts:87, _lean-quote-keeper-devnet.ts:262, the four _r4-amm-* taker keys):
// fs.writeFileSync(..., { mode: 0o600 }). Two writes omit it, so under the common umask 022 the file
// lands 0644 - world-readable - and any local user of the keeper host can read the oracle-authority
// keypair of a live market (scripts/lean-mainnet-r3-bounty.ts:47, mainnet round 3 still holds user
// positions; scripts/_lean-clamp-devnet.ts:55, devnet rehearsal).
//
// The scripts run against live clusters with the operator's real keypair, so they cannot be executed
// in a proof; this asserts the property on the repository's own sources instead (the write call
// carries the explicit mode, exactly like the ten calls that already do).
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

/** every fs.writeFileSync(<...>) call expression of a source file, parens balanced */
function writeCalls(src: string): string[] {
  const out: string[] = [];
  let i = 0;
  while ((i = src.indexOf("writeFileSync(", i)) !== -1) {
    let depth = 0, j = i + "writeFileSync".length;
    for (; j < src.length; j++) {
      if (src[j] === "(") depth++;
      else if (src[j] === ")") { depth--; if (depth === 0) break; }
    }
    out.push(src.slice(i, j + 1));
    i = j + 1;
  }
  return out;
}

proof("security: every script keypair write sets mode 0o600 explicitly", () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts");
  let checked = 0, good = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    if (!src.includes("secretKey")) continue;
    for (const c of writeCalls(src)) {
      if (!c.includes("secretKey")) continue;
      checked++;
      if (c.includes("mode: 0o600")) good++;
      else assert.fail(`${f}: keypair write without an explicit mode (umask default, typically 0644):\n${c.slice(0, 220)}`);
    }
  }
  assert.ok(checked >= 10, `expected to check at least 10 keypair writes across scripts/, checked ${checked}`);
  assert.ok(good >= 10, `control: at least 10 writes must already carry mode 0o600 (the check is not vacuous), found ${good}`);
});
