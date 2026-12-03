// Proof (G8): a mainnet signing tool verifies which cluster it is talking to before it signs.
//
//   marked (green while the flaw is open):
//     corepack pnpm exec tsx --test tests/security/mainnet-cluster-guard.security.test.ts
//   bare (fails on its assertion until the fix):
//     LYBER_RAW=1 corepack pnpm exec tsx --test tests/security/mainnet-cluster-guard.security.test.ts
//
// G8: "mainnet tools target mainnet explicitly (assert the mainnet genesis / pinned mainnet RPC)
// and never mix clusters". A mainnet tool is a script that signs and sends and targets mainnet
// (reads a lean-mainnet*.json manifest, imports LEAN_MAINNET program ids, hardcodes the mainnet
// USDC mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v or the round-3 program id, or says
// mainnet in its header) — excluding devnet-bound scripts (their own default endpoint is devnet, or
// their only genesis check compares against GENESIS.devnet) and libraries imported by other
// scripts. Thirteen such tools take the endpoint from a required SOLANA_RPC_URL (or LEAN_RPC_URL)
// and send with no cluster verification at all: no genesis assertion, no pinned mainnet URL literal,
// not even an endpoint substring check — a mistyped or hostile URL receives the mainnet funder's
// and oracle keypair signatures. The repo's own convention for mainnet senders (10 controls):
// branch on the fetched genesis and refuse unknown clusters (lean-mainnet-r4-amm-b8208ca.ts:151),
// a pinned mainnet Helius URL literal (_lean-crank.ts:8), or an endpoint mainnet check before the
// first send (_jup-swap.ts:18, lean-mainnet-bounty.ts:46). The scripts run against live clusters
// with the operator's real keypair, so they cannot be executed in a proof; this asserts the property
// on the repository's own sources instead.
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

const SENDS = /sendAndConfirmTransaction|sendRawTransaction|conn\.sendTransaction|signTransaction\(|sendTx\(/;
const DEVNET_DEFAULT = /api\.devnet\.solana\.com/;
const MN_MARKER = /lean-mainnet[^"']*\.json|LEAN_MAINNET|EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v|6NeT5VYzF2DAj8RcUJtLfgv21CR8WiehNpABFV1t4M3Q/;
const MN_TARGET = /GENESIS\.mainnet|mainnet\.helius-rpc\.com|api\.mainnet-beta\.solana\.com|rpcEndpoint\.includes\("mainnet"\)/;

proof("security: every mainnet signing tool verifies the cluster before it sends", () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts");
  const files = fs.readdirSync(dir).filter((x) => x.endsWith(".ts")).sort();
  const libs = new Set<string>();
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    for (const g of files) if (g !== f && src.includes(`from "./${g.slice(0, -3)}.js"`)) libs.add(g);
  }
  const viol: string[] = [], ctrl: string[] = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    if (!SENDS.test(src) || !MN_MARKER.test(src)) continue;
    if (DEVNET_DEFAULT.test(src) || libs.has(f)) continue;
    // a script whose only genesis check is a devnet comparison is devnet-bound, not a mainnet tool
    const devnetGuard = /assertDevnet\(|guard\(\)|DEVNET_GENESIS/.test(src) || (/getGenesisHash/.test(src) && !/GENESIS\.mainnet/.test(src));
    if (devnetGuard) continue;
    (MN_TARGET.test(src) ? ctrl : viol).push(f);
  }
  for (const f of viol) assert.fail(`${f}: sends mainnet-program transactions to a required-env RPC URL (SOLANA_RPC_URL / LEAN_RPC_URL) with no cluster verification — no mainnet genesis assertion, no pinned mainnet URL literal, no endpoint mainnet check; verify the genesis (as lean-mainnet-r4-amm-b8208ca.ts:151 does) or pin the mainnet RPC (as _lean-crank.ts:8 does) before the first send`);
  assert.ok(ctrl.length >= 10, `control: at least 10 mainnet senders must already verify the cluster (the check is not vacuous), found ${ctrl.length}`);
  assert.ok(viol.length >= 10, `expected at least 10 unverified mainnet senders, found ${viol.length}`);
});
