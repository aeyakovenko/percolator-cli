// Proof (G7): the round-3 reward-bid cron wrapper must not leak the Helius api key into a log.
//
//   marked (green while the flaw is open):
//     corepack pnpm exec tsx --test tests/security/cron-xtrace-key.security.test.ts
//   bare (fails on its assertion until the fix):
//     LYBER_RAW=1 corepack pnpm exec tsx --test tests/security/cron-xtrace-key.security.test.ts
//
// scripts/lean-r3-reward-bid-cron.sh reads ~/.helius into KEY and builds a keyed
// SOLANA_RPC_URL without first turning xtrace off. Its sibling wrapper does exactly that
// (scripts/lean-quote-keeper-run.sh:16 `set +x`, with the comment "Loads the Helius key into the
// environment WITHOUT printing it"), because `bash -x script` (or an exported SHELLOPTS=xtrace)
// traces every assignment: `+ KEY=<key>` and `+ export SOLANA_RPC_URL=...?api-key=<key>` land in
// the terminal/CI log. G7 says RPC api keys never appear in logs. The fix is the sibling's one
// line: `set +x` before the key is read.
//
// Hermetic: a temp HOME with a sentinel key, a stub `npx`, and a `cd` function that redirects the
// wrapper's hard-coded /home/ubuntu/percolator-cli to the temp dir. The real wrapper is sourced
// unmodified; nothing outside the temp dir is touched, and no network is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";

const proof = (title: string, body: (t: any) => Promise<void> | void) =>
  test(title, async (t) => {
    const outcome = await Promise.resolve().then(() => body(t)).then(() => "passed", (error: unknown) => error);
    if (outcome !== "passed" && (process.env.LYBER_RAW || !(outcome instanceof assert.AssertionError))) throw outcome;
    if (process.env.LYBER_RAW) return;
    assert.notEqual(outcome, "passed", `${title}: the flaw is fixed. Replace proof( with test( and keep it.`);
  });

const SCRIPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts");
const KEY = "lyber-test-helius-key-0001";

/** Run one real wrapper in an xtrace shell with a temp HOME, a sentinel key and a stub npx. */
function xtraceRun(script: string): { status: number | null; out: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cron-xtrace-"));
  try {
    const home = path.join(dir, "home");
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, ".helius"), `${KEY}\n`);
    const keyFile = path.join(dir, "helius-key");
    fs.writeFileSync(keyFile, `${KEY}\n`);
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "npx"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    // The only adaptation is the hard-coded cd target: a function of the same name sends it to
    // the temp dir, so the test needs no /home/ubuntu. The wrapper itself is sourced unmodified.
    const runner = `cd() { builtin cd ${JSON.stringify(dir)}; }; source ${JSON.stringify(path.join(SCRIPTS, script))}`;
    const r = spawnSync("bash", ["-x", "-c", runner], {
      env: { ...process.env, HOME: home, HELIUS_KEY_FILE: keyFile, PATH: `${bin}:${process.env.PATH ?? ""}` },
      encoding: "utf8",
    });
    return { status: r.status, out: `${r.stderr ?? ""}${r.stdout ?? ""}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

proof("security: the r3 reward-bid cron wrapper does not expose the Helius key in an xtrace log", () => {
  const { status, out } = xtraceRun("lean-r3-reward-bid-cron.sh");
  assert.equal(status, 0, `control: the wrapper must run to completion, got status ${status}: ${out.slice(0, 400)}`);
  assert.ok(out.includes("r3-reward-bid"), "control: the wrapper's banner must be in the captured output");
  assert.match(out, /\+ KEY=/, "control: xtrace must actually be active (the KEY assignment is traced)");
  assert.ok(
    !out.includes(KEY),
    `the Helius key must not appear in the xtrace log; found: ${out.split("\n").filter((l) => l.includes(KEY)).join(" | ")}`,
  );
});

test("control: the quote-keeper wrapper reads the same key under xtrace without printing it", () => {
  const { status, out } = xtraceRun("lean-quote-keeper-run.sh");
  assert.equal(status, 0, `control: the wrapper must run to completion, got status ${status}: ${out.slice(0, 400)}`);
  assert.ok(!out.includes(KEY), `the sibling wrapper guards the key with set +x, so the trace must not contain it: ${out.slice(0, 400)}`);
});