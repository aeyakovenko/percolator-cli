/**
 * GOLDEN test of the code the live keepers run (parsers, the liquidator's arithmetic and planners, the adapter crank
 * predictor, every instruction builder): tests/lean/fixtures/_live-snapshot.ts evaluated on the round-7 mainnet
 * accounts as they were at one slot, compared entry by entry with fixtures/mainnet-r7-golden.json.
 *
 * The golden was recorded when the client was collapsed to the one live ABI, AFTER a superset of this snapshot had
 * been shown byte-identical between the multi-revision client and the collapsed one; regenerated for round 8 (the
 * insurance module of percolator-lean 1bcb95f: new builders, and the state's 152 B / 88 B insurance accounts are no
 * longer accounts this client parses). The state is still the round-7 one: core, adapter, matcher and reward module
 * are byte-identical in round 8. The insurance accounts of the new module are tested on the devnet rehearsal's
 * (fixtures/devnet-r8-ins.json). A difference here means the
 * client's picture of the deployed programs changed: only ever regenerate (UPDATE_GOLDEN=1 npx tsx --test
 * tests/lean/live-golden.test.ts) for a change of the ON-CHAIN programs or of the snapshot itself, and read the diff.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { PublicKey } from "@solana/web3.js";
import { liveSnapshot, type LiveState } from "./fixtures/_live-snapshot.js";
import { LEAN_CODE, LEAN_PROGRAMS, LEAN_REV, LEAN_MAINNET, manifestAbi, assertManifestAbi, DEX_SIZE, parseMarket, decodeBountySnapshot } from "../../src/lean/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const state: LiveState = JSON.parse(fs.readFileSync(path.join(HERE, "fixtures/mainnet-r7-state.json"), "utf8"));
const GOLDEN = path.join(HERE, "fixtures/mainnet-r7-golden.json");
const digest = (v: unknown) => crypto.createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);

test("live golden: every entry of the snapshot equals the recorded digest", () => {
  const snap = liveSnapshot(state);
  const now = Object.fromEntries(Object.entries(snap).map(([k, v]) => [k, digest(v)]));
  if (process.env.UPDATE_GOLDEN === "1") { fs.writeFileSync(GOLDEN, JSON.stringify(now, null, 0).replace(/","/g, "\",\n\"") + "\n"); return; }
  const want: Record<string, string> = JSON.parse(fs.readFileSync(GOLDEN, "utf8"));
  const diff = [...new Set([...Object.keys(want), ...Object.keys(now)])].filter((k) => want[k] !== now[k]);
  assert.deepEqual(diff, [], `${diff.length} entries differ from the golden, e.g. ${diff.slice(0, 5).join(" | ")}`);
  assert.ok(Object.keys(now).length > 400, "the snapshot is not empty");
});

test("live golden: the snapshot exercises the paths that matter (not a golden of failures)", () => {
  const snap = liveSnapshot(state);
  const throws = Object.entries(snap).filter(([, v]) => typeof v === "string" && v.startsWith("THROWS"));
  assert.deepEqual(throws.map(([k]) => k), [], "no entry may throw");
  const plans = Object.entries(snap).filter(([k]) => k.includes("planTick takeover=true")).map(([, v]) => v as { liquidations: { decision: { mode: number; reason: string } }[]; refreshes: unknown[] });
  assert.ok(plans.some((p) => p.liquidations.some((x) => x.decision.mode === 1)), "a shifted mark makes a solvent leg a mode-1 takeover");
  assert.ok(plans.some((p) => p.liquidations.some((x) => x.decision.mode === 0 && x.decision.reason === "bankrupt")), "a large shift makes a leg bankrupt (mode 0)");
  assert.ok(plans.some((p) => p.refreshes.length > 0), "a refresh is planned");
  const bundles = Object.entries(snap).filter(([k]) => k.includes("simLiquidationBundle")).map(([, v]) => v as { liq: { ok: boolean; err?: string; settle: { windDownTriggered: boolean; bufferPaid: string } }; markets: [string, { status: number }][] });
  assert.ok(bundles.some((b) => b.liq.ok && b.liq.settle.bufferPaid !== "0n"), "the buffer pays a bad debt");
  assert.ok(bundles.some((b) => b.liq.ok && b.markets.some(([, m]) => m.status === 1)), "a liquidation winds a market down");
  assert.ok(bundles.some((b) => !b.liq.ok && b.liq.err === "invalidParams"), "mode 0 on a solvent leg is refused");
});

test("abi: LEAN_CODE is the code the live manifest records, the manifest is of this ABI", () => {
  // lean-mainnet-v5.json (round 8) once the migration has written it; until then the round-7 manifest, whose
  // insurance_module entry is the ELF the migration replaces in place (every other program is unchanged)
  const v5 = path.join(HERE, "../../lean-mainnet-v5.json"), round8 = fs.existsSync(v5) && !!JSON.parse(fs.readFileSync(v5, "utf8")).round8CompleteAt;
  const mani = JSON.parse(fs.readFileSync(round8 ? v5 : path.join(HERE, "../../lean-mainnet-v4.json"), "utf8"));
  if (round8) assert.equal(mani.commit, LEAN_REV);
  for (const p of LEAN_PROGRAMS) {
    if (!mani.programs[p] || (!round8 && p === "insurance_module")) continue;
    assert.equal(mani.programs[p].sha256, LEAN_CODE[p].sha256, `${p} sha256`);
    assert.equal(mani.programs[p].len, LEAN_CODE[p].len, `${p} length`);
  }
  assert.deepEqual([LEAN_REV, LEAN_CODE.insurance_module.len, LEAN_CODE.insurance_module.sha256], ["2bb0aa2", 19_120, "0eb4e2422a8e90fa056d8fa65466776aeac2dd150bd9ea051fcfc5972e2c97a3"]);
  assert.equal(mani.percolator, LEAN_MAINNET.percolator.toBase58());
  assert.equal(mani.oracleAdapter, LEAN_MAINNET.oracleAdapter.toBase58());
  assert.equal(mani.rewardModule, LEAN_MAINNET.rewardModule.toBase58());
  assert.equal(mani.insuranceModule, LEAN_MAINNET.insuranceModule.toBase58());
  assert.equal(mani.oracleAmmMatcher, LEAN_MAINNET.oracleAmmMatcher.toBase58());
  assert.equal(manifestAbi(mani), "v2");
  assert.doesNotThrow(() => assertManifestAbi(mani, DEX_SIZE));
  // fail closed: another ABI's manifest (no tag = the round-4 manifests, or any other tag) and another Dex size
  assert.throws(() => manifestAbi({}), /not "v2"/);
  assert.throws(() => manifestAbi({ abi: "r4" }), /not "v2"/);
  assert.throws(() => assertManifestAbi(mani, 208), /208 B/);
  assert.equal(state.ids.percolator, mani.percolator);
});

test("monitor: the line of the live deployment (decodeBountySnapshot on the fixture)", () => {
  const ids = state.ids, raw = (k: string) => ({ owner: new PublicKey(state.accounts[k].owner), data: Buffer.from(state.accounts[k].data, "base64") });
  const mani = JSON.parse(fs.readFileSync(path.join(HERE, "../../lean-mainnet-v4.json"), "utf8"));
  const syms = ["BTC", "ETH"], mk = syms.map((s) => mani.markets[s]);
  const s = decodeBountySnapshot(new PublicKey(ids.percolator),
    syms.map((sym, i) => ({ symbol: sym, key: new PublicKey(mk[i].market), insuranceAuth: new PublicKey(mk[i].insuranceAuth), bufferAuth: new PublicKey(mk[i].bufferAuth), initPrice: BigInt(mk[i].initPrice) })),
    [{ name: "userCross" }, { name: "ammLp" }],
    [...mk.map((e) => raw(e.market)), raw(ids.userCross), raw(ids.ammLp), raw(mani.ammVault.ctx), ...mk.map((e) => raw(e.rewardCfg))],
    { amm: { program: new PublicKey(ids.oracleAmmMatcher) }, rewards: syms.map((sym, i) => ({ symbol: sym, program: new PublicKey(ids.rewardModule), market: new PublicKey(mk[i].market) })) });
  assert.deepEqual(s.problems, []);
  const btc = parseMarket(raw(mk[0].market).data);
  assert.match(s.line, /^BTC ins=\$693\.42 buf=\$693\.42 status=Active mark=\$[0-9.]+ oi=\d+\/\d+ fund=cap5bps\/8h net=[+-][0-9.]+bps\((longs|shorts)\) \| ETH ins=\$693\.42 buf=\$693\.42 status=Active /);
  assert.match(s.line, / \| userCross=\$[0-9.]+ \[BTC L 69455 \+ ETH S 2307369 [0-9.]+x; collateral \$[0-9.]+\] \| ammLp=\$[0-9.]+ \[BTC S \d+ \+ ETH L \d+ [0-9.]+x; collateral \$[0-9.]+\] \| amm=live spread=3\/3bps \| rewardPot=BTC:\$[0-9.]+,ETH:\$[0-9.]+$/);
  assert.equal(s.markets[0].mark, btc.markPrice);
  // a wrong expected key is an ALERT and a new change key
  const bad = decodeBountySnapshot(new PublicKey(ids.percolator), [{ symbol: "BTC", key: new PublicKey(mk[0].market), bufferAuth: null }], [], [raw(mk[0].market)]);
  assert.match(bad.line, /ALERT=BTC market: bufferAuth .* != expected ZERO/);
  // an account of the wrong program is reported, not decoded
  const wrong = decodeBountySnapshot(new PublicKey(ids.oracleAdapter), [{ symbol: "BTC", key: new PublicKey(mk[0].market) }], [{ name: "userCross" }], [raw(mk[0].market), null]);
  assert.match(wrong.line, /^BTC INVALID \| userCross=\$CLOSED \| ALERT=BTC market: owner /);
});
