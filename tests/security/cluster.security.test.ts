// Proof: the cluster guard's refusal message prints the RPC endpoint with its api key in the clear.
//
//   marked (green while the flaw is open):
//     corepack pnpm exec tsx --test tests/security/cluster.security.test.ts
//   bare (fails on its assertion until the fix):
//     LYBER_RAW=1 corepack pnpm exec tsx --test tests/security/cluster.security.test.ts
//
// The guard runs on every signing lean script (src/lean/cluster.ts is called before any send), so its
// error message is the one place a keyed endpoint (Helius: ?api-key=...) reaches logs. The code's own
// rule (QuoteKeeper header, src/lean/quote-keeper.ts:9 "secrets masked") and maskSecrets/maskPythSecrets
// exist for exactly this; assertDevnet builds its message without them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertDevnet, GENESIS } from "../../src/lean/cluster.js";
import type { Connection } from "@solana/web3.js";

const proof = (title: string, body: (t: any) => Promise<void> | void) =>
  test(title, async (t) => {
    const outcome = await Promise.resolve().then(() => body(t)).then(() => "passed", (error: unknown) => error);
    if (outcome !== "passed" && (process.env.LYBER_RAW || !(outcome instanceof assert.AssertionError))) throw outcome;
    if (process.env.LYBER_RAW) return;
    assert.notEqual(outcome, "passed", `${title}: the flaw is fixed. Replace proof( with test( and keep it.`);
  });

const conn = (endpoint: string, genesis: string) =>
  ({ rpcEndpoint: endpoint, getGenesisHash: async () => genesis }) as unknown as Connection;

proof("security: assertDevnet refuses a mainnet RPC without printing its api key", async () => {
  const KEY = "lyber-audit-fake-helius-key-0123456789abcdef";
  // the attack: a keyed endpoint on the WRONG cluster, the exact shape the guard exists to catch
  let msg = "";
  try {
    await assertDevnet(conn(`https://api.mainnet.helius-rpc.com/?api-key=${KEY}`, GENESIS.mainnet));
  } catch (e) {
    msg = String((e as Error).message);
  }
  assert.ok(msg.includes("refusing to sign"), `the guard must refuse a mainnet RPC, got: ${msg}`);
  assert.ok(!msg.includes(KEY), `the refusal prints the api key in the clear: ${msg}`);
  assert.ok(!/[?&]api-key=[^&*\s]+/.test(msg), `the refusal prints a raw api-key= query: ${msg}`);
});

test("control: assertDevnet still accepts devnet (the guard itself works)", async () => {
  await assertDevnet(conn("https://api.devnet.solana.com", GENESIS.devnet)); // must not throw
});

test("control: a keyless wrong-cluster refusal still names the endpoint (nothing to mask)", async () => {
  let msg = "";
  try {
    await assertDevnet(conn("https://api.mainnet.solana.com", GENESIS.mainnet));
  } catch (e) {
    msg = String((e as Error).message);
  }
  assert.ok(msg.includes("refusing to sign") && msg.includes("api.mainnet.solana.com"), `the refusal must still name the endpoint: ${msg}`);
});
