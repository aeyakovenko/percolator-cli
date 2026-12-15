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

test("abi: LEAN_CODE is the round-14 build (a5dd64b: round 13's bytes except the #181/#189 vault); lean-mainnet-v10.json (round 13) is still on the ids LEAN_MAINNET names; rounds 12 and 11 are retired; every manifest is of this ABI", () => {
  // Round 13 (lean-mainnet-v10.json, hashes read back from chain, upgrade keys burned) runs five of the six pinned ELFs
  // byte for byte; only its vault (1fe22d9 bytes, the pre-#181 op 8 gate) differs from the pin.
  // Round 12 (lean-mainnet-v9.json) ran the same source with the earlier compiler: its ELFs differ byte for byte.
  const mani = JSON.parse(fs.readFileSync(path.join(HERE, "../../lean-mainnet-v8.json"), "utf8"));
  const r12 = JSON.parse(fs.readFileSync(path.join(HERE, "../../lean-mainnet-v9.json"), "utf8"));
  const r13 = JSON.parse(fs.readFileSync(path.join(HERE, "../../lean-mainnet-v10.json"), "utf8"));
  assert.equal(r12.round, 12);
  assert.equal(r12.commit, "d8dee78");
  assert.equal(r13.round, 13);
  assert.equal(r13.commit, "1fe22d9");
  assert.ok(r13.round13CompleteAt, "round 13 migration finished");
  assert.equal(r13.upgradeAuthority, null, "round 13 upgrade keys burned");
  for (const p of LEAN_PROGRAMS) {
    const same = p !== "percolator_vault";
    assert.equal(r13.programs[p].sha256 === LEAN_CODE[p].sha256, same, `${p}: round 13 runs the pinned bytes iff it is not the vault`);
    assert.equal(Number(r13.programs[p].len) === LEAN_CODE[p].len, same, `${p}: round 13 code length`);
    assert.notEqual(r12.programs[p].sha256, LEAN_CODE[p].sha256, `${p}: round 12 ran the earlier compiler's bytes`);
    assert.notEqual(r13.programs[p].id, r12.programs[p].id, `${p}: round 13 is on NEW program ids`);
    assert.notEqual(r12.programs[p].id, mani.programs[p].id, `${p}: round 12 was on NEW program ids`);
    assert.ok(r13.upgradeAuthorityBurn.signatures[p], `${p}: burn signature recorded`);
    assert.equal(LEAN_CODE[p].since, same ? "d2f1f65" : "a5dd64b");
  }
  assert.deepEqual([LEAN_REV, LEAN_CODE.percolator.len, LEAN_CODE.percolator.sha256], ["a5dd64b", 113_504, "f42021c413162f962fd0ceacae23ec896f4015c9d5ca2a0d28739383f7d7e0b0"]);
  assert.deepEqual([LEAN_CODE.percolator_vault.len, LEAN_CODE.percolator_vault.sha256], [63_288, "593c60c71659f3d562efa83f6765a81bb02de784a616705c823cc99bdb4d1066"]);
  assert.deepEqual([Number(r13.programs.percolator_vault.len), r13.programs.percolator_vault.sha256], [63_656, "9c1b3cec992cd3fa4996f08edbbc8988b0bc9501c98a9958c7112cb1e8dc097a"]);
  assert.deepEqual([r12.programs.percolator.len, r12.programs.percolator.sha256], [113_544, "8187a2072369415613387df204da5ffc5cd05d18c297ff702f09a13a802ccef4"]);
  for (const [k, p] of [["percolator", "percolator"], ["oracleAdapter", "oracle_adapter"], ["rewardModule", "reward_module"], ["insuranceModule", "insurance_module"], ["oracleAmmMatcher", "oracle_amm_matcher"]] as const) {
    assert.equal(r13.programs[p].id, LEAN_MAINNET[k].toBase58(), `LEAN_MAINNET.${k} == round 13 programs.${p}.id`);
    assert.notEqual(r12.programs[p].id, LEAN_MAINNET[k].toBase58(), `LEAN_MAINNET.${k} no longer names round 12's id`);
  }
  for (const x of [mani, r12, r13]) {
    assert.equal(manifestAbi(x), "v2");
    assert.doesNotThrow(() => assertManifestAbi(x, DEX_SIZE));
  }
  // fail closed: another ABI's manifest (no tag = the round-4 manifests, or any other tag) and another Dex size
  assert.throws(() => manifestAbi({}), /not "v2"/);
  assert.throws(() => manifestAbi({ abi: "r4" }), /not "v2"/);
  assert.throws(() => assertManifestAbi(mani, 208), /208 B/);
  // the golden fixture is round-7 state on the core id that rounds 5-11 shared (round 11's manifest), not round 12's
  assert.equal(state.ids.percolator, mani.percolator);
});

test("monitor: the line of the live deployment (decodeBountySnapshot on the fixture)", () => {
  const ids = state.ids, raw = (k: string) => ({ owner: new PublicKey(state.accounts[k].owner), data: Buffer.from(state.accounts[k].data, "base64") });
  const mani = JSON.parse(fs.readFileSync(path.join(HERE, "../../lean-mainnet-v4.json"), "utf8"));
  const syms = ["BTC", "ETH"], mk = syms.map((s) => mani.markets[s]);
  const s = decodeBountySnapshot(new PublicKey(ids.percolator),
    syms.map((sym, i) => ({ symbol: sym, key: new PublicKey(mk[i].market), insuranceAuth: new PublicKey(mk[i].insuranceAuth), bufferAuth: new PublicKey(mk[i].bufferAuth), initPrice: BigInt(mk[i].initPrice) })),
    [{ name: "userCross" }, { name: "ammLp" }],
    [...mk.map((e) => raw(e.market)), raw(ids.userCross), raw(ids.ammLp), ...mk.map((e) => raw(e.rewardCfg))],
    { rewards: syms.map((sym, i) => ({ symbol: sym, program: new PublicKey(ids.rewardModule), market: new PublicKey(mk[i].market) })) });
  assert.deepEqual(s.problems, []);
  const btc = parseMarket(raw(mk[0].market).data);
  assert.match(s.line, /^BTC ins=\$693\.42 buf=\$693\.42 status=Active mark=\$[0-9.]+ oi=\d+\/\d+ fund=cap5bps\/8h net=[+-][0-9.]+bps\((longs|shorts)\) \| ETH ins=\$693\.42 buf=\$693\.42 status=Active /);
  assert.match(s.line, / \| userCross=\$[0-9.]+ \[BTC L 69455 \+ ETH S 2307369 [0-9.]+x; collateral \$[0-9.]+\] \| ammLp=\$[0-9.]+ \[BTC S \d+ \+ ETH L \d+ [0-9.]+x; collateral \$[0-9.]+\] \| rewardPot=BTC:\$[0-9.]+,ETH:\$[0-9.]+$/);
  assert.equal(s.markets[0].mark, btc.markPrice);
  // the OracleAmm ctx is a 1,856 B account since 9db4c10: decoded on a devnet 9db4c10 deployment (fixtures/
  // devnet-r10-vault-accounts.json); the 1,712 B ctx of the r7 state is another ABI and is reported, never decoded
  const vx = JSON.parse(fs.readFileSync(path.join(HERE, "fixtures/devnet-r10-vault-accounts.json"), "utf8"));
  const vraw = (n: string) => ({ owner: new PublicKey(vx.accounts[n].owner), data: Buffer.from(vx.accounts[n].data, "base64") });
  const a = decodeBountySnapshot(new PublicKey(vx.ids.percolator), [{ symbol: "BTC", key: new PublicKey(vx.keys.btcMarket) }], [{ name: "ammLp" }], [vraw("btcMarket"), vraw("vaultPortfolio"), vraw("ctx")], { amm: { program: new PublicKey(vx.ids.oracleAmmMatcher) } });
  assert.deepEqual(a.problems.filter((p) => !/buffer EMPTY/.test(p)), [], "the fixture market has no buffer: that one alert is expected");
  assert.match(a.line, / \| ammLp=\$[0-9.]+ \[BTC S 20 [0-9.]+x; collateral \$[0-9.]+\] \| amm=live spread=3\/3bps( \| ALERT=BTC market: buffer EMPTY[^|]*)?$/);
  assert.deepEqual([a.amm!.cooldownSlots, a.amm!.exitRequestSlot], [BigInt(vx.ids.ammCooldownSlots), 0n]);
  const exiting = Buffer.from(vraw("ctx").data); exiting.writeBigUInt64LE(77n, 320); exiting.writeBigUInt64LE(377n, 328);
  assert.match(decodeBountySnapshot(new PublicKey(vx.ids.percolator), [], [], [{ owner: vraw("ctx").owner, data: exiting }], { amm: { program: new PublicKey(vx.ids.oracleAmmMatcher) } }).line, /ALERT=ammCtx: an exit was requested at slot 77: inventory-increasing quotes stop at slot 377/);
  const old = decodeBountySnapshot(new PublicKey(ids.percolator), [], [], [raw(mani.ammVault.ctx)], { amm: { program: new PublicKey(ids.oracleAmmMatcher) } });
  assert.match(old.line, /amm=INVALID \| ALERT=ammCtx: size 1712 != 1856/);
  // a wrong expected key is an ALERT and a new change key
  const bad = decodeBountySnapshot(new PublicKey(ids.percolator), [{ symbol: "BTC", key: new PublicKey(mk[0].market), bufferAuth: null }], [], [raw(mk[0].market)]);
  assert.match(bad.line, /ALERT=BTC market: bufferAuth .* != expected ZERO/);
  // an account of the wrong program is reported, not decoded
  const wrong = decodeBountySnapshot(new PublicKey(ids.oracleAdapter), [{ symbol: "BTC", key: new PublicKey(mk[0].market) }], [{ name: "userCross" }], [raw(mk[0].market), null]);
  assert.match(wrong.line, /^BTC INVALID \| userCross=\$CLOSED \| ALERT=BTC market: owner /);
});
