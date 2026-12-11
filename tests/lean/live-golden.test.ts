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

test("abi: LEAN_CODE is the round-11 code (f55ecf6 vault; the other five unchanged from round 10) as the devnet migration rehearsal upgraded to it in place; the program ids are the live ones; the manifest is of this ABI", () => {
  // The client speaks the round-11 build. Until the round-11 migration has written lean-mainnet-v8.json the pins are
  // checked against the devnet rehearsal's manifest (upgraded in place to the pinned ELF, hashes read back from chain); the
  // live round-10 manifest (lean-mainnet-v7.json) still names the same program ids, and its five unchanged programs the same code.
  const v8 = path.join(HERE, "../../lean-mainnet-v8.json"), mani = JSON.parse(fs.readFileSync(path.join(HERE, "../../lean-mainnet-v7.json"), "utf8"));
  const r11 = JSON.parse(fs.readFileSync(fs.existsSync(v8) ? v8 : path.join(HERE, "../../lean-devnet/f55ecf6/manifest-v8-devnet.json"), "utf8"));
  assert.equal(r11.commit, LEAN_REV);
  for (const p of LEAN_PROGRAMS) {
    assert.equal(r11.programs[p].sha256, LEAN_CODE[p].sha256, `${p} sha256`);
    assert.equal(r11.programs[p].len, LEAN_CODE[p].len, `${p} length`);
    // round 10 -> 11 changes ONLY the vault
    if (p !== "percolator_vault") assert.deepEqual([mani.programs[p].sha256, mani.programs[p].len], [LEAN_CODE[p].sha256, LEAN_CODE[p].len], `${p}: unchanged since round 10`);
  }
  assert.notEqual(mani.programs.percolator_vault.sha256, LEAN_CODE.percolator_vault.sha256, "the round-10 vault is the 296 B build");
  assert.deepEqual([LEAN_REV, LEAN_CODE.percolator_vault.len, LEAN_CODE.percolator_vault.sha256], ["f55ecf6", 45_088, "0540bf83f3cb6eef6d61ac1b7d996e31f36f10970facc004f21a49c1114332ed"]);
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
