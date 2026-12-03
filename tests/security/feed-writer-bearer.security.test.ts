// Proof: the FeedWriter's error logs mask an RPC api-key query parameter but NOT a Bearer token,
// so G7 ("Secrets (RPC api keys, Bearer tokens) never appear in logs") is broken at its four catch sites
// (src/lean/feed-keeper.ts:280, 284, 360, 364), which roll their own /api-key=.../ replace instead of the
// repo's maskPythSecrets (every other secret-carrying module wraps its log: pyth-keeper.ts:90 and :218,
// pyth-stream.ts:84). The trigger is the audit's "hostile RPC responder" role: a Bearer-authenticated RPC
// endpoint whose error text echoes the request's Authorization header.
//
//   marked (green while the flaw is open):
//     corepack pnpm exec tsx --test tests/security/feed-writer-bearer.security.test.ts
//   bare (fails on its assertion until the fix):
//     LYBER_RAW=1 corepack pnpm exec tsx --test tests/security/feed-writer-bearer.security.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { FeedWriter } from "../../src/lean/feed-keeper.js";

const proof = (title: string, body: (t: any) => Promise<void> | void) =>
  test(title, async (t) => {
    const outcome = await Promise.resolve().then(() => body(t)).then(() => "passed", (error: unknown) => error);
    if (outcome !== "passed" && (process.env.LYBER_RAW || !(outcome instanceof assert.AssertionError))) throw outcome;
    if (process.env.LYBER_RAW) return;
    assert.notEqual(outcome, "passed", `${title}: the flaw is fixed. Replace proof( with test( and keep it.`);
  });

proof("security: a FeedWriter error log masks a Bearer token like it masks an RPC api key", async () => {
  const BEARER = "lyber-audit-fake-feed-bearer-9f3a2c1d4e5f";
  const APIKEY = "lyber-audit-fake-feed-apikey-77aa0011";
  const lines: string[] = [];
  // a hostile RPC responder echoing the request's own auth into the error text it returns
  const conn = {
    getAccountInfoAndContext: async () => {
      throw new Error(`RPC error -32000: Authorization: Bearer ${BEARER} rejected for https://rpc.example/mainnet?api-key=${APIKEY}`);
    },
  } as any;
  const w = new FeedWriter({ conn, feedProgram: Keypair.generate().publicKey, feed: Keypair.generate().publicKey,
    authority: Keypair.generate(), payer: Keypair.generate(), maxFeedAge: 150n, floorBps: 20n, live: false, log: (l) => lines.push(l) });
  await w.afterTick({ mark: 60_000_000_000n, maxMoveBps: 100n, spot: null, hold: null, slot: 100n, pushed: false });
  assert.equal(lines.length, 1, "the failing tick is logged exactly once");
  const line = lines[0];
  // control: the site's own mask does cover an api-key query parameter today, so the log path is really exercised
  assert.ok(line.includes("api-key=***") && !line.includes(APIKEY), `the api key must be masked: ${line}`);
  // the flaw: G7 names Bearer tokens too; the same message carries one through unmasked
  assert.ok(!line.includes(BEARER), `a Bearer token must not reach the log: ${line}`);
  assert.ok(line.includes("Bearer ***"), `the Bearer token must be masked in place: ${line}`);
});
