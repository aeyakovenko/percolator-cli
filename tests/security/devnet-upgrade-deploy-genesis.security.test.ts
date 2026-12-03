// Proof (G8): the devnet upgrade deploy wrapper asserts the devnet genesis before it signs.
//
//   marked (green while the flaw is open):
//     node_modules/.bin/tsx --test tests/security/devnet-upgrade-deploy-genesis.security.test.ts
//   bare (fails on its assertion until the fix):
//     LYBER_RAW=1 node_modules/.bin/tsx --test tests/security/devnet-upgrade-deploy-genesis.security.test.ts
//
// scripts/lean-upgrade-deploy.sh builds an RPC URL for devnet Helius and runs
// `solana program deploy ... -k ~/.config/solana/id.json --upgrade-authority
// ~/.config/solana/id.json` (lines 9-14): it signs and sends with the operator's
// real default keypair. Nothing in the wrapper fetches the cluster's genesis, so
// the cluster is never positively identified before the signature — the exact
// property G8 requires of every signing devnet script, and the one its sibling
// scripts/lean-r4-eth-devnet-deploy.sh:17 already implements by comparing
// `solana genesis-hash -u "$RPC"` to the devnet genesis literal. A wrong or
// hostile RPC answering at the configured URL (DNS, proxy, or an operator
// override of the RPC source in a future edit) receives the operator's signature
// and the upgrade authority without the wrapper ever checking which cluster it
// is. The wrapper cannot be run against a live cluster in a proof, so this
// asserts the property on the repository's own source, as the other
// cluster-guard proofs do.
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

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

proof("security: the devnet upgrade deploy wrapper verifies the devnet genesis before it signs", () => {
  const deploy = fs.readFileSync(path.join(root, "scripts", "lean-upgrade-deploy.sh"), "utf8");

  // controls: this really is a signing devnet deploy — it sends `solana program deploy`
  // with the operator's default keypair as fee payer and upgrade authority.
  assert.match(deploy, /program deploy/, "control: the wrapper must invoke `solana program deploy`");
  assert.match(deploy, /-k "\$HOME\/\.config\/solana\/id\.json"/, "control: the deploy must be signed by the operator's default keypair");
  assert.match(deploy, /--upgrade-authority "\$HOME\/\.config\/solana\/id\.json"/, "control: the operator key is also the upgrade authority");

  // the rule: before signing, positively identify devnet by fetching the genesis
  // hash and comparing it to the devnet genesis (as the sibling wrapper does).
  assert.match(
    deploy,
    /genesis-hash/,
    "lean-upgrade-deploy.sh never fetches the cluster genesis: it signs `solana program deploy` with the operator key against whatever answers at the configured URL — fetch the genesis (solana genesis-hash) and compare it to the devnet genesis before deploying, as scripts/lean-r4-eth-devnet-deploy.sh:17 does",
  );
  assert.match(
    deploy,
    new RegExp(DEVNET_GENESIS),
    "lean-upgrade-deploy.sh pins no devnet genesis to compare the fetched hash against",
  );

  // control: the convention is real and already applied by the sibling wrapper.
  const sibling = fs.readFileSync(path.join(root, "scripts", "lean-r4-eth-devnet-deploy.sh"), "utf8");
  assert.match(sibling, /genesis-hash/, "control: the ETH devnet deploy wrapper must fetch the genesis");
  assert.match(sibling, new RegExp(DEVNET_GENESIS), "control: the ETH devnet deploy wrapper must pin the devnet genesis");
});