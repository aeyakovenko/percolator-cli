/**
 * percolator-lean 8b17ebc (instant veto): the governance client (governance-module.ts) and the incentives client's
 * VetoPendingActivation, byte-exact against accounts and instructions captured on DEVNET by scripts/_gov-veto-devnet.ts.
 * Governance accounts / instructions: tests/lean/fixtures/gov-veto-8b17ebc.json (governance CanbFWMB…, whose ELF fe3ad04
 * left byte-identical). Incentives accounts / instructions: tests/lean/fixtures/gov-veto-fe3ad04.json (the same flow
 * re-run against the fe3ad04 incentives BJo1TfY4…: 208 B cfg with weightReserve, per-target pools).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import { PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import {
  GOV_PROP_SIZE, GOV_REALM_SIZE, GOV_IX, GOV_ACTION, govVetoProposal, govCreateVetoProposal, govCreateProposal, govCloseProposal, govFinalizeProposal, parseGovProposal, parseGovRealm,
  govVetoFloor, govVetoPasses, govMajority, govVetoStatus, deriveGovVoteRecord, govCastVote,
  INC_CFG_SIZE, INC_TARGET_SIZE, INC_IX, parseIncentiveConfig, parseIncentiveTarget, parseIncEpochPool, incVetoPendingActivation, incProposalTarget, incVetoableChanges, incApplyGovProposal, deriveIncApplied, deriveIncTarget,
  explainLeanError,
} from "../../src/lean/index.js";

const FX = JSON.parse(fs.readFileSync(new URL("./fixtures/gov-veto-8b17ebc.json", import.meta.url), "utf8"));
const FXI = JSON.parse(fs.readFileSync(new URL("./fixtures/gov-veto-fe3ad04.json", import.meta.url), "utf8"));
const GOV = new PublicKey(FX.governance), INC = new PublicKey(FXI.incentives);
const bytes = (x: any) => (typeof x === "string" ? Buffer.from(x, "base64") : Buffer.from(x?.data ?? x));
const accOf = (fx: any) => (n: string) => { const a = fx.accounts[n]; assert.ok(a, `fixture account ${n}`); return { key: new PublicKey(a.key), data: bytes(a.data), a }; };
/** governance records (8b17ebc run; the governance ELF is unchanged) / incentives records (fe3ad04 run) */
const acc = accOf(FX), iacc = accOf(FXI);
interface CapIx { programId: string; keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: any }
const txIxs = (n: string, fx: any = FX): CapIx[] => { const t = fx.txs[n]; assert.ok(t, `fixture tx ${n}`); return t.ixs; };
/** the builder's instruction == the one that landed: program, account order, data bytes, signer flags exactly; a
 *  writable meta of the builder is writable in the compiled message (which merges flags across the tx's instructions) */
function sameIx(built: TransactionInstruction, cap: CapIx, exactWritable: boolean) {
  assert.equal(built.programId.toBase58(), cap.programId);
  assert.deepEqual(built.keys.map((k) => k.pubkey.toBase58()), cap.keys.map((k) => k.pubkey));
  assert.equal(built.data.toString("hex"), bytes(cap.data).toString("hex"));
  built.keys.forEach((k, i) => {
    assert.equal(k.isSigner, cap.keys[i].isSigner, `signer flag of key ${i}`);
    if (exactWritable) assert.equal(k.isWritable, cap.keys[i].isWritable, `writable flag of key ${i}`);
    else if (k.isWritable) assert.ok(cap.keys[i].isWritable, `key ${i} writable`);
  });
}

test("fe3ad04 layouts on devnet: IncentiveConfig 208 B (pendingMintPropId @192, weightReserve @200), IncentiveTarget 144 B (pendingPropId @136); GovProposal unchanged 144 B", () => {
  assert.equal(INC_CFG_SIZE, 208); assert.equal(INC_TARGET_SIZE, 144); assert.equal(GOV_PROP_SIZE, 144); assert.equal(GOV_REALM_SIZE, 88);
  const g = iacc("cfg-genesis"); assert.equal(g.data.length, 208);
  const c0 = parseIncentiveConfig(g.data);
  assert.equal(c0.targetCount, 2n); assert.equal(c0.pendingMintPropId, 0n); assert.equal(c0.activeMintBps, 10_000n); assert.equal(c0.weightReserve, 7_000n, "genesis 5000 + 2000");
  const pm = iacc("cfg-pending-mint"), c1 = parseIncentiveConfig(pm.data);
  assert.equal(c1.pendingMintBps, 5000n); assert.equal(c1.pendingMintPropId, BigInt(pm.a.pmId)); assert.equal(pm.data.readBigUInt64LE(192), BigInt(pm.a.pmId));
  assert.equal(c1.weightReserve, 10_000n, "after Pw 6000, Pa 1500, Pb 500");
  assert.ok(c1.pendingMintPropId !== 0n, "the captured mint-rate proposal is not #0");
  const c2 = parseIncentiveConfig(iacc("cfg-after-veto").data);
  assert.deepEqual([c2.pendingMintBps, c2.pendingMintActivateEpoch, c2.pendingMintPropId, c2.activeMintBps, c2.weightReserve], [0n, 0n, 0n, 10_000n, 10_000n]);
  assert.equal(parseIncentiveConfig(iacc("cfg-after-veto-weight").data).weightReserve, 9_000n, "the weight veto frees 6000 - 5000");
  const tw = iacc("target-pending-weight"), t1 = parseIncentiveTarget(tw.data);
  assert.equal(tw.data.length, 144); assert.equal(t1.activeWeight, 5000n); assert.equal(t1.pendingWeight, 6000n); assert.equal(t1.pendingPropId, BigInt(tw.a.pwId));
  const t2 = parseIncentiveTarget(iacc("target-after-veto-weight").data);
  assert.deepEqual([t2.activeWeight, t2.pendingWeight, t2.pendingActivateEpoch, t2.pendingPropId], [5000n, 0n, 0n, 0n]);
  const ta = iacc("target-pending-add"), t3 = parseIncentiveTarget(ta.data);
  assert.equal(t3.activeWeight, 0n); assert.equal(t3.pendingWeight, 1500n); assert.equal(t3.pendingPropId, BigInt(ta.a.paId)); assert.equal(t3.targetIndex, 2n);
  // a vetoed AddTarget: still allocated (144 B), magic 0 -> not a target any more
  const tv = iacc("target-after-veto-add");
  assert.equal(tv.data.length, 144); assert.equal(tv.data.readUInt32LE(0), 0); assert.throws(() => parseIncentiveTarget(tv.data), /bad magic/);
  // the zero-cap pool (target X opened in the epoch its AddTarget was applied: weight 0)
  const pz = parseIncEpochPool(iacc("pool-zero-cap").data); assert.equal(pz.epochMintCap, 0n);
});

test("GovProposal: a landed veto proposal (actionKind 3, passed 1, targetKey = the original) and a vetoed original (passed 2)", () => {
  const v = parseGovProposal(acc("veto-proposal-landed").data), o = acc("orig-vetoed"), op = parseGovProposal(o.data);
  assert.equal(v.actionKind, GOV_ACTION.Veto); assert.equal(v.passed, 1); assert.ok(v.targetKey.equals(o.key));
  assert.equal(op.passed, 2); assert.equal(op.actionKind, GOV_ACTION.SetMintRateBps);
  const open = parseGovProposal(acc("veto-proposal-open").data); assert.equal(open.passed, 0); assert.equal(open.yesVotes, 502n);
  const vm = parseGovProposal(acc("veto-landed-mint").data), om = acc("orig-vetoed-mint");
  assert.ok(vm.targetKey.equals(om.key)); assert.equal(parseGovProposal(om.data).passed, 2);
  const r = parseGovRealm(acc("realm-g1").data); assert.equal(r.votingPeriodSlots, 20n);
});

test("VetoProposal (op 10) builder == the devnet instruction (a stranger-signed tx)", () => {
  const [ix] = txIxs("VetoProposal"), realm = acc("realm-g1");
  const veto = acc("veto-proposal-landed"), orig = acc("orig-vetoed"), mint = parseGovRealm(realm.data).mint;
  sameIx(govVetoProposal(GOV, { vetoProp: veto.key, origProp: orig.key, realm: realm.key, mint }), ix, true);
  assert.deepEqual([...Buffer.from(ix.data, "base64")], [GOV_IX.VetoProposal]);
});

test("VetoPendingActivation (op 8) builders == the devnet instructions: mint rate, target weight, AddTarget", () => {
  const cfg = iacc("cfg-genesis").key;
  // mint rate: [VetoProposal, VetoPendingActivation] in one tx; the target slot is the System program (read-only)
  const [vm, vpaM] = txIxs("VetoProposal+VetoPendingActivation(mint)", FXI), om = iacc("orig-vetoed-mint"), pm = parseGovProposal(om.data);
  assert.equal(vm.programId, GOV.toBase58());
  const bm = incVetoPendingActivation(INC, { cfg, origProp: om.key, prop: pm });
  sameIx(bm, vpaM, false); assert.ok(bm.keys[2].pubkey.equals(SystemProgram.programId)); assert.deepEqual([...bm.data], [INC_IX.VetoPendingActivation]);
  // weight: alone in its tx -> flags exact; targetKey of a SetTargetWeight proposal IS the target record
  const [vpaW] = txIxs("VetoPendingActivation(weight)", FXI), tw = iacc("target-pending-weight");
  sameIx(incVetoPendingActivation(INC, { cfg, origProp: new PublicKey(vpaW.keys[1].pubkey), prop: { actionKind: 1, targetKey: tw.key } }), vpaW, true);
  // AddTarget: the target is ["inct", cfg, targetKey]
  const [, vpaA] = txIxs("VetoProposal+VetoPendingActivation(add)", FXI), ta = iacc("target-pending-add"), vaultKey = parseIncentiveTarget(ta.data).targetKey;
  assert.ok(deriveIncTarget(INC, cfg, vaultKey).equals(ta.key));
  sameIx(incVetoPendingActivation(INC, { cfg, origProp: new PublicKey(vpaA.keys[1].pubkey), prop: { actionKind: 0, targetKey: vaultKey } }), vpaA, false);
  assert.ok(incProposalTarget(INC, cfg, { actionKind: 2, targetKey: vaultKey }) === null);
  assert.throws(() => incVetoPendingActivation(INC, { cfg, origProp: om.key, prop: { actionKind: 3, targetKey: om.key } }), /schedules nothing/);
});

test("other builders: veto CreateProposal data, CastVote record PDA, ApplyGovProposal / CloseProposal / Finalize account order", () => {
  const realm = new PublicKey(Buffer.alloc(32, 1)), prop = new PublicKey(Buffer.alloc(32, 2)), mint = new PublicKey(Buffer.alloc(32, 3)), orig = new PublicKey(Buffer.alloc(32, 4)), voter = new PublicKey(Buffer.alloc(32, 5));
  const c = govCreateVetoProposal(GOV, { realm, prop, mint, origProp: orig });
  assert.equal(c.data.length, 75); assert.deepEqual([...c.data.subarray(0, 3)], [GOV_IX.CreateProposal, 3, 0]); assert.equal(c.data.readBigUInt64LE(3), 0n);
  assert.ok(new PublicKey(c.data.subarray(11, 43)).equals(orig)); assert.ok(new PublicKey(c.data.subarray(43, 75)).equals(PublicKey.default));
  // 1429313 (#95-A): the fresh proposal account signs
  assert.deepEqual(c.keys.map((k) => [k.isWritable, k.isSigner]), [[true, false], [true, true], [false, false]]);
  const p = govCreateProposal(GOV, { realm, prop, mint, actionKind: 1, targetKind: 2, newValue: 9000n, targetKey: orig, receiptProgram: voter });
  assert.equal(p.data.readBigUInt64LE(3), 9000n);
  const v = govCastVote(GOV, { prop, escrow: orig, voter }); assert.ok(v.keys[2].pubkey.equals(deriveGovVoteRecord(GOV, prop, voter))); assert.ok(v.keys[3].isSigner);
  assert.deepEqual([...govCloseProposal(GOV, { prop, realm, dest: voter }).data], [9]); assert.deepEqual([...govFinalizeProposal(GOV, { prop, realm, mint }).data], [5]);
  const ap = incApplyGovProposal(INC, { cfg: realm, prop, target: null }); assert.ok(ap.keys[2].pubkey.equals(deriveIncApplied(INC, realm, prop))); assert.ok(ap.keys[3].pubkey.equals(SystemProgram.programId));
});

test("strictVetoMajority: the client floor matches every devnet outcome (706 below / at the floor, landed above)", () => {
  // [vetoYes, snapshot, live, origYes, landed on devnet]
  const cases: [bigint, bigint, bigint, bigint, boolean][] = [
    [500n, 1000n, 1000n, 501n, false], [501n, 1000n, 1000n, 501n, false], [502n, 1000n, 1000n, 501n, true],       // 3a: 50%+1 original
    [999n, 1000n, 1000n, 1000n, false], [1000n, 1000n, 1000n, 1000n, true],                                       // 3b: unanimous original
    [501n, 1200n, 1200n, 501n, false], [600n, 1200n, 1200n, 501n, false], [601n, 1200n, 1200n, 501n, true],       // 3c: supply grew
  ];
  for (const [y, s, l, o, landed] of cases) assert.equal(govVetoPasses(y, s, l, o), landed, `veto ${y} of ${s}/${l}, orig ${o}`);
  assert.equal(govVetoFloor(1000n, 1000n), 999n); assert.equal(govVetoFloor(0n, 5n), 0n); assert.equal(govVetoPasses(1n, 0n, 0n, 0n), false);
  assert.equal(govMajority(501n, 1000n, 1000n), true); assert.equal(govMajority(500n, 1000n, 1000n), false); assert.equal(govMajority(501n, 1000n, 1200n), false);
});

test("govVetoStatus / incVetoableChanges: what a token holder is told", () => {
  const veto = parseGovProposal(acc("veto-proposal-open").data), orig = { ...parseGovProposal(acc("orig-vetoed").data), passed: 1 };
  const s1 = govVetoStatus({ veto, orig, live: 1000n, votingPeriodSlots: 20n, slot: veto.votingEndSlot - 5n });
  assert.equal(s1.state, "can-land"); assert.equal(s1.vetoEndSlot, veto.votingEndSlot + 20n); assert.equal(s1.needed, 502n);
  const s2 = govVetoStatus({ veto: { ...veto, yesVotes: 500n }, orig, live: 1000n, votingPeriodSlots: 20n, slot: veto.votingEndSlot + 1n });
  assert.equal(s2.state, "needs-votes"); assert.equal(s2.missing, 2n); assert.match(s2.text, /voting is CLOSED/);
  assert.equal(govVetoStatus({ veto, orig, live: 1000n, votingPeriodSlots: 20n, slot: veto.votingEndSlot + 20n }).state, "too-late");
  assert.equal(govVetoStatus({ veto, orig: { ...orig, passed: 0 }, live: 1000n, votingPeriodSlots: 20n, slot: 0n }).state, "original-not-passed");
  // the distributor right after the applies: a pending mint rate, a pending weight, a pending AddTarget
  const c = parseIncentiveConfig(iacc("cfg-pending-mint").data), tw = iacc("target-pending-weight"), ta = iacc("target-pending-add");
  const slot = c.genesisSlot + c.epochLenSlots * (c.pendingMintActivateEpoch - 1n) + 10n;
  const v = incVetoableChanges(c, [[tw.key, parseIncentiveTarget(tw.data)], [ta.key, parseIncentiveTarget(ta.data)]], slot);
  assert.deepEqual(v.map((x) => x.what).sort(), ["add-target", "mint-rate", "set-weight"]);
  for (const x of v) assert.equal(x.deadlineSlot, c.genesisSlot + c.epochLenSlots * x.activateEpoch);
  assert.equal(incVetoableChanges(c, [], c.genesisSlot + c.epochLenSlots * c.pendingMintActivateEpoch).length, 0, "nothing is vetoable from the activation epoch on");
});

test("error text: IncentivesModule's shared record checks (701) are named, governance codes have help", () => {
  const inc = INC.toBase58(), gov = GOV.toBase58();
  const e1 = explainLeanError({ [inc]: "incentives" }, [`Program ${inc} failed: custom program error: 0x2bd`]);
  assert.equal(e1.name, "inc.badMagic"); assert.match(e1.help, /not an initialized/);
  const e2 = explainLeanError({ [gov]: "governance" }, [`Program ${gov} failed: custom program error: 0x2c2`]);
  assert.equal(e2.name, "gov.noMajority"); assert.match(e2.help, /VETO needs/);
});
