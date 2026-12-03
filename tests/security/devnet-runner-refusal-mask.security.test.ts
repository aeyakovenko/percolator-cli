// Proof (G7): the devnet runner's refusal message masks the api-key of the URL it prints.
//
//   marked (green while the flaw is open):
//     corepack pnpm exec tsx --test tests/security/devnet-runner-refusal-mask.security.test.ts
//   bare (fails on its assertion until the fix):
//     LYBER_RAW=1 corepack pnpm exec tsx --test tests/security/devnet-runner-refusal-mask.security.test.ts
//
// lean-devnet/runner/src/chain.rs:79-83 refuses a mainnet-named RPC URL by panicking with the raw
// URL formatted into the message: assert!(!url.contains("mainnet"), "refusing to run the lean
// devnet suite against a mainnet RPC: {}", url). The plausible trigger is exactly a keyed mainnet
// Helius URL — the form every cron wrapper in this repository exports
// (scripts/lean-r3-reward-bid-cron.sh:14, scripts/lean-r4-eth-devnet-run.sh:15) — so the guard
// meant to protect the operator prints the api key it was protecting, into the terminal/CI log.
// The repository's convention for any output that can carry a keyed URL is to mask the api-key
// segment first: 15 shell wrappers pipe every line through sed -E 's/api-key=[^ "&]*/api-key=***/g'
// (lean-upgrade-run.sh:24, lean-r4-eth-devnet-deploy.sh:26, ...), and the TS side has
// maskSecrets/maskPythSecrets for the same purpose (src/lean/quote-keeper.ts:24, src/lean/pyth.ts:46).
// The runner is a local binary that cannot be run against a live cluster in a proof, so this
// asserts the property on the repository's own source instead.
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

proof("security: the runner's refusal message masks the api-key of the URL it prints", () => {
  const chain = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "lean-devnet", "runner", "src", "chain.rs"), "utf8");
  // (1) the source must contain an api-key masking at all ...
  assert.ok(
    /replace\([^)]*api-key|api-key=\*\*\*|fn mask[_a-z]*/.test(chain),
    "chain.rs has no api-key masking anywhere — add one (a replace of the api-key=<value> segment, as the shell wrappers' sed filter does) before the refusal message can print a keyed URL"
  );
  // (2) ... and the refusal message must not format the bare url identifier
  assert.ok(
    !/RPC: \{\}",\s*url\s*\)/.test(chain),
    "chain.rs:82 formats the bare url into the refusal panic — the keyed endpoint the operator handed the runner is printed raw; format a masked copy of the url instead"
  );
  // control: the masking convention is real and applied at 15 shell wrappers in this repository
  const shDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts");
  const maskedSh = fs.readdirSync(shDir).filter((x) => x.endsWith(".sh")).filter((f) => /api-key=\*\*\*|api-key=\*/.test(fs.readFileSync(path.join(shDir, f), "utf8")));
  assert.ok(maskedSh.length >= 10, `control: at least 10 shell wrappers must already mask api-key in all output (the check is not vacuous), found ${maskedSh.length}`);
});
