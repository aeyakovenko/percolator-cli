// Proof (G8): the devnet chain runner asserts the devnet genesis before it signs and sends.
//
//   marked (green while the flaw is open):
//     corepack pnpm exec tsx --test tests/security/devnet-runner-cluster-guard.security.test.ts
//   bare (fails on its assertion until the fix):
//     LYBER_RAW=1 corepack pnpm exec tsx --test tests/security/devnet-runner-cluster-guard.security.test.ts
//
// lean-devnet/runner/src/chain.rs:77-95 builds the runner's endpoint from SOLANA_RPC_URL (default
// devnet), signs every suite transaction with the funder keypair (FUNDER_KEYPAIR env, default
// ~/.config/solana/id.json — the operator's real wallet, chain.rs:84-85) and sends it
// (chain.rs:179-222). Its ONLY cluster check is chain.rs:79-83: a refusal when the URL string
// contains "mainnet". That is not the devnet genesis assertion G8 requires: a testnet URL, a local
// validator, or a hostile RPC whose URL simply does not spell "mainnet" passes the guard, and the
// suite signs and sends against it. The positive check the repo uses everywhere else — fetch the
// genesis hash and compare it to the devnet genesis EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG —
// is already the convention in this repository's own devnet tooling: the deploy wrapper checks it
// literally (scripts/lean-r4-eth-devnet-deploy.sh:18-19) and 30+ signing TS scripts assert it
// (assertDevnet / getGenesisHash / guard()). The runner cannot be executed against a live cluster
// in a proof, so this asserts the property on the repository's own source instead.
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

proof("security: the devnet runner verifies the devnet genesis hash before it sends", () => {
  const chain = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "lean-devnet", "runner", "src", "chain.rs"), "utf8");
  // the guard must positively identify devnet: fetch the genesis hash and compare it to the devnet genesis
  assert.ok(/get_genesis_hash/.test(chain), "chain.rs never fetches the genesis hash: its only cluster check is the !url.contains(\"mainnet\") substring refusal (chain.rs:79-83), so a testnet, localhost or hostile URL that does not spell \"mainnet\" is signed and sent against — fetch the genesis hash and compare it to the devnet genesis EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG, as scripts/lean-r4-eth-devnet-deploy.sh:18-19 does");
  assert.ok(/EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG|GENESIS_DEVNET|devnet_genesis/.test(chain), "chain.rs pins no devnet genesis constant to compare the fetched hash against");
  // control: the rule is the repo's convention on the TS side — 25+ signing scripts verify the genesis
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts");
  const guarded = fs.readdirSync(dir).filter((x) => x.endsWith(".ts")).filter((f) => /assertDevnet\(|getGenesisHash\(\)|guard\(\)/.test(fs.readFileSync(path.join(dir, f), "utf8")));
  assert.ok(guarded.length >= 25, `control: at least 25 signing TS scripts must already verify the genesis hash (the check is not vacuous), found ${guarded.length}`);
});
