/**
 * percolator-lean fe3ad04 (#94: per-target EpochPool + global weightReserve): the incentives client's layouts, PDAs,
 * instruction builders and cap / reserve math, byte-exact against accounts and instructions captured on DEVNET by
 * scripts/_inc-94-devnet.ts (tests/lean/fixtures/inc-fe3ad04.json: incentives BJo1TfY4…, the drained-buffer bed of
 * lean-devnet/incentives-fe3ad04), plus the pure planner rules the fix adds (zero-cap pools, reserve refusals).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  INC_CFG_SIZE, INC_POOL_SIZE, INC_TARGET_SIZE, INC_CHECKPOINT_SIZE, INC_IX, INC_RECORD, MAGIC_INC_CFG, MAGIC_INC_TARGET, MAGIC_INC_POOL, MAGIC_INC_CHECKPOINT,
  deriveIncPool, deriveIncPoolFor, deriveIncTarget, deriveIncCheckpoint, deriveIncMintAuthority,
  parseIncentiveConfig, parseIncentiveTarget, parseIncEpochPool, parseIncReceiptCheckpoint,
  incInitIncentives, incAllocPool, incInitEpochPool, incSubmitReceipt, incClaimEpoch, incClaimIxs, incTargetCap, incWeightBound, incWeightReserveAfter, incBaseEpochMint,
  incSubmitFirst, incRewardStatus, incReceiptView, explainLeanError, type IncReader, type IncentiveTarget,
  MODULE_INS_RECEIPT_SIZE, MAGIC_INS_RECEIPT,
} from "../../src/lean/index.js";

const FX = JSON.parse(fs.readFileSync(new URL("./fixtures/inc-fe3ad04.json", import.meta.url), "utf8"));
const INC = new PublicKey(FX.incentives), CFG = new PublicKey(FX.cfg), MINT = new PublicKey(FX.mint), INSP = new PublicKey(FX.ethInsPool), BUFP = new PublicKey(FX.btcBufPool), INSM = new PublicKey(FX.insuranceModule);
const TR = { ins: deriveIncTarget(INC, CFG, INSP), buf: deriveIncTarget(INC, CFG, BUFP) };
const bytes = (x: any) => Buffer.from(x?.data ?? x);
const acc = (n: string) => { const a = FX.accounts[n]; assert.ok(a, `fixture account ${n}`); return { key: new PublicKey(a.key), data: bytes(a.data) }; };
interface CapIx { programId: string; keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: any }
const txIxs = (n: string): CapIx[] => { const t = FX.txs[n]; assert.ok(t, `fixture tx ${n}`); return t.ixs; };
const ofNew = (ixs: CapIx[]) => ixs.filter((i) => i.programId === INC.toBase58());
function sameIx(built: TransactionInstruction, cap: CapIx) {
  assert.equal(built.programId.toBase58(), cap.programId);
  assert.deepEqual(built.keys.map((k) => k.pubkey.toBase58()), cap.keys.map((k) => k.pubkey));
  assert.equal(built.data.toString("hex"), bytes(cap.data).toString("hex"));
  built.keys.forEach((k, i) => { assert.equal(k.isSigner, cap.keys[i].isSigner, `signer flag of key ${i}`); if (k.isWritable) assert.ok(cap.keys[i].isWritable, `key ${i} writable`); });
}

test("fe3ad04 layouts on devnet: IncentiveConfig 208 B (weightReserve @200), EpochPool 104 B (target @72) at ['incp', target RECORD, epoch]", () => {
  assert.equal(INC_CFG_SIZE, 208); assert.equal(INC_POOL_SIZE, 104); assert.equal(INC_TARGET_SIZE, 144); assert.equal(INC_CHECKPOINT_SIZE, 160);
  const c = acc("cfg-new-genesis"); assert.equal(c.data.length, 208); assert.equal(c.data.readUInt32LE(0), MAGIC_INC_CFG);
  const cfg = parseIncentiveConfig(c.data);
  assert.equal(cfg.weightReserve, 10_000n); assert.equal(c.data.readBigUInt64LE(200), 10_000n, "genesis 5000 + 5000");
  assert.equal(cfg.targetCount, 2n); assert.equal(cfg.initEpochMint, 1_000_000n); assert.equal(cfg.epochLenSlots, BigInt(FX.epochLenSlots));
  assert.ok(acc("target-new-ethins").key.equals(TR.ins) && acc("target-new-btcbuf").key.equals(TR.buf));
  for (const [e, n, tr] of [[1n, "ins", TR.ins], [1n, "buf", TR.buf], [2n, "ins", TR.ins], [2n, "buf", TR.buf]] as [bigint, string, PublicKey][]) {
    const p = acc(`pool-new-${n}-e${e}`);
    assert.equal(p.data.length, 104); assert.equal(p.data.readUInt32LE(0), MAGIC_INC_POOL);
    assert.ok(p.key.equals(deriveIncPool(INC, tr, e)), `pool ${n} e${e}: ["incp", target record, epoch]`);
    assert.ok(p.key.equals(deriveIncPoolFor(INC, CFG, n === "ins" ? INSP : BUFP, e)));
    assert.ok(!p.key.equals(PublicKey.findProgramAddressSync([Buffer.from("incp"), CFG.toBuffer(), Buffer.from(new BigUint64Array([e]).buffer)], INC)[0]), "not the 8b17ebc cfg-keyed address");
    const pool = parseIncEpochPool(p.data);
    assert.ok(pool.target.equals(tr) && pool.cfg.equals(CFG)); assert.equal(pool.epoch, e);
    assert.equal(pool.epochMintCap, 500_000n, "floor(1,000,000 x 5000 / 10000): the target's own slice");
  }
});

test("incTargetCap == the cap InitEpochPool froze on devnet; incBaseEpochMint ramps / clamps exactly", () => {
  const cfg = parseIncentiveConfig(acc("cfg-new-genesis").data);
  for (const n of ["ethins", "btcbuf"]) assert.equal(incTargetCap(cfg, parseIncentiveTarget(acc(`target-new-${n}`).data), 1n), parseIncEpochPool(acc(`pool-new-${n === "ethins" ? "ins" : "buf"}-e1`).data).epochMintCap);
  const c = { initEpochMint: 10_000_000n, rampStep: 1_000_000n, terminalEpochMint: 12_000_000n };
  assert.deepEqual([0n, 1n, 2n, 3n, 99n].map((e) => incBaseEpochMint(c, e)), [10_000_000n, 11_000_000n, 12_000_000n, 12_000_000n, 12_000_000n]);
  const r = { ...c, activeMintBps: 10_000n, pendingMintBps: 5_000n, pendingMintActivateEpoch: 2n };
  const t = { activeWeight: 6_000n, pendingWeight: 2_000n, pendingActivateEpoch: 3n };
  assert.equal(incTargetCap(r, t, 1n), 6_600_000n);      // 11,000,000 x 10000 bps x 6000
  assert.equal(incTargetCap(r, t, 2n), 3_600_000n);      // 12,000,000 x 5000 bps x 6000
  assert.equal(incTargetCap(r, t, 3n), 1_200_000n);      // the decrease is in force
  assert.equal(incTargetCap({ ...r, initEpochMint: 1n, terminalEpochMint: 1n, rampStep: 0n }, { activeWeight: 5_000n, pendingWeight: 0n, pendingActivateEpoch: 0n }, 0n), 0n, "rounds to 0");
});

test("checkpoints keep target = the target RECORD; SubmitReceipt scores raw share-time (devnet: 100,000,000 shares x 200 / 200 slots)", () => {
  for (const [n, tr, sh] of [["alice-e2", TR.ins, 100_000_000n], ["bob-e2", TR.buf, 5_000_000n], ["mallory-e2", TR.buf, 338_009_126n]] as [string, PublicKey, bigint][]) {
    const k = parseIncReceiptCheckpoint(acc(`chk-new-${n}`).data);
    assert.ok(k.target.equals(tr), `${n}: checkpoint.target`); assert.equal(k.lastEpoch, 2n); assert.equal(k.epochScore, sh, "full epoch, no weight factor");
  }
});

test("InitEpochPool / AllocRecord(Pool) / SubmitReceipt / ClaimEpoch builders == the devnet instructions", () => {
  // epoch 1: [AllocRecord pool, InitEpochPool] for the ETH-insurance target, then for the BTC-buffer target
  const [aIns, iIns, aBuf, iBuf] = ofNew(txIxs("InitEpochPool(1)"));
  const lam = bytes(aIns.data).readBigUInt64LE(2), payer = new PublicKey(aIns.keys[0].pubkey);
  sameIx(incAllocPool(INC, { payer, cfg: CFG, targetKey: INSP, epoch: 1n, lamports: lam }), aIns);
  assert.equal(bytes(aIns.data)[1], INC_RECORD.Pool); assert.ok(bytes(aIns.data).subarray(10, 42).equals(TR.ins.toBuffer()), "AllocRecord kind Pool: k1 = the target record");
  sameIx(incInitEpochPool(INC, { cfg: CFG, targetKey: INSP, epoch: 1n }), iIns);
  assert.deepEqual(iIns.keys.map((k) => k.pubkey), [CFG, TR.ins, deriveIncPool(INC, TR.ins, 1n)].map((k) => k.toBase58()), "[cfg, target record, pool]");
  sameIx(incAllocPool(INC, { payer, cfg: CFG, targetKey: BUFP, epoch: 1n, lamports: lam }), aBuf);
  sameIx(incInitEpochPool(INC, { cfg: CFG, targetKey: BUFP, epoch: 1n }), iBuf);
  // SubmitReceipt(2) of alice (ETH insurance) and bob (BTC buffer): the pool is the receipt's target's
  for (const [n, tk] of [["alice", INSP], ["bob", BUFP]] as [string, PublicKey][]) {
    const [s] = ofNew(txIxs(`SubmitReceipt(${n})`)), receipt = new PublicKey(s.keys[4].pubkey);
    // 14ab47d appends the receipt owner (signer, read-only) as a 6th account; the first five are the fe3ad04 capture
    const owner = PublicKey.unique(), b = incSubmitReceipt(INC, { cfg: CFG, targetKey: tk, epoch: 2n, receipt, owner });
    assert.equal(s.keys.length, 5, "fe3ad04 capture: 5 accounts");
    sameIx(Object.assign(Object.create(Object.getPrototypeOf(b)), b, { keys: b.keys.slice(0, 5) }), s);
    assert.equal(b.keys.length, 6); assert.ok(b.keys[5].pubkey.equals(owner) && b.keys[5].isSigner && !b.keys[5].isWritable);
    assert.ok(new PublicKey(s.keys[2].pubkey).equals(deriveIncPoolFor(INC, CFG, tk, 2n)));
  }
  // ClaimEpoch(2) of alice: account list unchanged (8), the pool derived from checkpoint.target
  const [c] = ofNew(txIxs("ClaimEpoch(alice)")), receipt = new PublicKey(c.keys[2].pubkey), owner = new PublicKey(c.keys[3].pubkey);
  assert.ok(deriveIncCheckpoint(INC, CFG, receipt).equals(acc("chk-new-alice-e2").key) || new PublicKey(c.keys[2].pubkey).equals(acc("chk-new-alice-e2").key));
  const chk = parseIncReceiptCheckpoint(acc("chk-new-alice-e2").data), rcKey = chk.receiptKey;
  sameIx(incClaimEpoch(INC, { cfg: CFG, targetRecord: chk.target, epoch: 2n, receipt: rcKey, owner, mint: MINT, destToken: new PublicKey(c.keys[5].pubkey) }), c);
  const [, viaIxs] = incClaimIxs(INC, { cfg: CFG, targetRecord: chk.target, mint: MINT, epoch: 2n, receipt: rcKey, owner });
  sameIx(viaIxs, c);
  assert.ok(new PublicKey(c.keys[6].pubkey).equals(deriveIncMintAuthority(INC, CFG)));
});

test("InitIncentives (genesis tail) builder == the devnet instruction; the genesis rounding guard is enforced client-side", () => {
  const [, ix] = txIxs("InitIncentives(old+new)"), d = bytes(ix.data);
  assert.equal(ix.programId, INC.toBase58());
  const realm = new PublicKey(d.subarray(81, 113)), gov = new PublicKey(d.subarray(49, 81));
  const g = [{ kind: 1 as const, targetKey: INSP, receiptProgram: INSM, weight: 5_000n }, { kind: 2 as const, targetKey: BUFP, receiptProgram: INSM, weight: 5_000n }];
  const a = { cfg: CFG, mint: MINT, initEpochMint: 1_000_000n, rampStep: 0n, terminalEpochMint: 1_000_000n, epochLenSlots: BigInt(FX.epochLenSlots), activationDelayEpochs: 1n, maxTargets: 2n, govProgram: gov, govRealm: realm, genesisTargets: g };
  sameIx(incInitIncentives(INC, a), ix);
  assert.throws(() => incInitIncentives(INC, { ...a, initEpochMint: 1n, terminalEpochMint: 1n }), /= 0 — its slice of the first epoch would be 0/);
  assert.doesNotThrow(() => incInitIncentives(INC, { ...a, initEpochMint: 2n, terminalEpochMint: 2n, genesisTargets: [g[0]] }));
  assert.throws(() => incInitIncentives(INC, { ...a, genesisTargets: [g[0], { ...g[1], weight: 5_001n }] }), /sum to 10001/);
});

test("weightReserve rules (targetWeightBound / applyAddTarget / applySetWeight), as measured on devnet", () => {
  const T = (active: bigint, pending: bigint, act: bigint): Pick<IncentiveTarget, "activeWeight" | "pendingWeight" | "pendingActivateEpoch"> => ({ activeWeight: active, pendingWeight: pending, pendingActivateEpoch: act });
  assert.equal(incWeightBound(T(5000n, 6000n, 3n)), 6000n, "a scheduled raise reserves the raise");
  assert.equal(incWeightBound(T(6000n, 2000n, 3n)), 6000n, "a scheduled (or ACTIVATED) decrease keeps the old weight");
  assert.equal(incWeightBound(T(0n, 1500n, 3n)), 1500n, "a pending AddTarget reserves its weight");
  assert.equal(incWeightBound(T(5000n, 0n, 0n)), 5000n);
  // bed 2 of the veto smoke: 7000 -> Pw 6000 -> 8000; Pa +1500 -> 9500; Pb +500 -> 10000; Px +1000 / Py 2001 refused
  assert.deepEqual(incWeightReserveAfter({ weightReserve: 7_000n }, { actionKind: 1, newValue: 6_000n }, T(5000n, 0n, 0n), 1n), { ok: true, reserve: 8_000n });
  assert.deepEqual(incWeightReserveAfter({ weightReserve: 8_000n }, { actionKind: 0, newValue: 1_500n }, null, 1n), { ok: true, reserve: 9_500n });
  const x = incWeightReserveAfter({ weightReserve: 10_000n }, { actionKind: 0, newValue: 1_000n }, null, 1n); assert.ok(!x.ok && x.reserve === 11_000n && /> 10000 \(800\)/.test(x.why));
  const y = incWeightReserveAfter({ weightReserve: 10_000n }, { actionKind: 1, newValue: 2_001n }, T(2000n, 0n, 0n), 1n); assert.ok(!y.ok && y.reserve === 10_001n);
  // the decrease: 6000 -> 2000 keeps 10000; after activation an AddTarget 1000 is refused; the same 2000 again frees 4000
  assert.deepEqual(incWeightReserveAfter({ weightReserve: 10_000n }, { actionKind: 1, newValue: 2_000n }, T(6000n, 0n, 0n), 1n), { ok: true, reserve: 10_000n });
  assert.ok(!incWeightReserveAfter({ weightReserve: 10_000n }, { actionKind: 0, newValue: 1_000n }, null, 3n).ok);
  assert.deepEqual(incWeightReserveAfter({ weightReserve: 10_000n }, { actionKind: 1, newValue: 2_000n }, T(6000n, 2000n, 2n), 3n), { ok: true, reserve: 6_000n });
  // a mint-rate proposal reserves nothing
  assert.deepEqual(incWeightReserveAfter({ weightReserve: 10_000n }, { actionKind: 2, newValue: 5_000n }, null, 1n), { ok: true, reserve: 10_000n });
});

// ---------------------------------------------------------------- the planner with per-target pools and zero caps
const K = (i: number) => new PublicKey(Buffer.alloc(32, i + 1));
const I = K(50), C = K(51), OWNER = K(56), RECEIPT = K(58), POOLK = K(60), MNT = K(55);
const TP = deriveIncTarget(I, C, POOLK);
const GEN = 1_000n, LEN = 40n;
const cfgB = (initMint = 12_000_000n) => { const b = Buffer.alloc(INC_CFG_SIZE); b.writeUInt32LE(MAGIC_INC_CFG, 0); MNT.toBuffer().copy(b, 8); b.writeBigUInt64LE(initMint, 104); b.writeBigUInt64LE(initMint, 120); b.writeBigUInt64LE(LEN, 128); b.writeBigUInt64LE(GEN, 136); b.writeBigUInt64LE(1n, 144); b.writeBigUInt64LE(10_000n, 160); b.writeBigUInt64LE(10_000n, 200); return b; };
const tgtB = (w: bigint, pending = 0n, act = 0n) => { const b = Buffer.alloc(INC_TARGET_SIZE); b.writeUInt32LE(MAGIC_INC_TARGET, 0); C.toBuffer().copy(b, 8); POOLK.toBuffer().copy(b, 40); INSM.toBuffer().copy(b, 72); b.writeBigUInt64LE(w, 104); b.writeBigUInt64LE(pending, 112); b.writeBigUInt64LE(act, 120); return b; };
const poolB = (e: bigint, cap: bigint) => { const b = Buffer.alloc(INC_POOL_SIZE); b.writeUInt32LE(MAGIC_INC_POOL, 0); C.toBuffer().copy(b, 8); b.writeBigUInt64LE(e, 40); b.writeBigUInt64LE(cap, 48); TP.toBuffer().copy(b, 72); return b; };
const rcB = () => { const b = Buffer.alloc(MODULE_INS_RECEIPT_SIZE); b.writeUInt32LE(MAGIC_INS_RECEIPT, 0); b.writeBigUInt64LE(4_000n, 8); POOLK.toBuffer().copy(b, 16); OWNER.toBuffer().copy(b, 48); b.writeBigUInt64LE(900n, 104); return b; };
const chain = (a: [PublicKey, Buffer][], slot: bigint): IncReader => { const m = new Map(a.map(([k, v]) => [k.toBase58(), v])); return { getAccounts: async (ks) => ks.map((k) => m.get(k.toBase58()) ?? null), getSlot: async () => slot, getRent: async (n) => 1_000 + n }; };
const bind = { program: I, cfg: C };

test("planner: the first submit of an epoch opens THIS target's pool ([cfg, target record, pool]); a zero-cap pool sends nothing", async () => {
  const slot = GEN + 2n * LEN + 30n;
  const open = await incSubmitFirst(chain([[C, cfgB()], [TP, tgtB(5_000n)], [RECEIPT, rcB()]], slot), bind, { receipt: RECEIPT, targetKey: POOLK, owner: OWNER, standalone: true });
  assert.equal(open.status, "submit");
  const [allocChk, allocPool, init, sub] = open.ixs;
  assert.equal(allocChk.data[1], INC_RECORD.Checkpoint); assert.equal(allocPool.data[1], INC_RECORD.Pool);
  assert.ok(allocPool.keys[1].pubkey.equals(deriveIncPool(I, TP, 2n)) && allocPool.data.subarray(10, 42).equals(TP.toBuffer()));
  assert.equal(allocPool.data.readBigUInt64LE(2), BigInt(1_000 + INC_POOL_SIZE), "rent of 104 B");
  assert.equal(init.data[0], INC_IX.InitEpochPool); assert.deepEqual(init.keys.map((k) => k.pubkey.toBase58()), [C, TP, deriveIncPool(I, TP, 2n)].map((k) => k.toBase58()));
  assert.ok(sub.keys[2].pubkey.equals(deriveIncPool(I, TP, 2n)));
  // the pool exists with cap 0 (opened while the weight / rate made it 0): SubmitReceipt would be 800 -> nothing sent
  const z = await incSubmitFirst(chain([[C, cfgB()], [TP, tgtB(5_000n)], [RECEIPT, rcB()], [deriveIncPool(I, TP, 2n), poolB(2n, 0n)]], slot), bind, { receipt: RECEIPT, targetKey: POOLK, owner: OWNER, standalone: true });
  assert.equal(z.status, "zero-cap"); assert.equal(z.ixs.length, 0);
  // not opened yet, but budget x weight rounds to 0 (initEpochMint 1, weight 5000): no rent for a pool that cannot score
  const r = await incSubmitFirst(chain([[C, cfgB(1n)], [TP, tgtB(5_000n)], [RECEIPT, rcB()]], slot), bind, { receipt: RECEIPT, targetKey: POOLK, owner: OWNER, standalone: true });
  assert.equal(r.status, "zero-cap"); assert.equal(r.ixs.length, 0);
});

test("status: the target's slice of the current epoch and the record a claim needs (also for a closed receipt)", () => {
  const cfg = parseIncentiveConfig(cfgB()), target = parseIncentiveTarget(tgtB(5_000n));
  const chk = Buffer.alloc(INC_CHECKPOINT_SIZE); chk.writeUInt32LE(MAGIC_INC_CHECKPOINT, 0); C.toBuffer().copy(chk, 8); TP.toBuffer().copy(chk, 40); RECEIPT.toBuffer().copy(chk, 72); OWNER.toBuffer().copy(chk, 104); chk.writeBigUInt64LE(1n, 136); chk.writeBigUInt64LE(2_000n, 152);
  const p1 = parseIncEpochPool(poolB(1n, 6_000_000n)); const pools = new Map([[1n, { ...p1, totalScore: 4_000n }]]);
  const s = incRewardStatus({ cfg, target, slot: GEN + 2n * LEN + 21n, chk: parseIncReceiptCheckpoint(chk), receipt: incReceiptView(rcB()), pools });
  assert.equal(s.next, "claim"); assert.equal(s.payout!.amount, 3_000_000n); assert.ok(s.targetRecord!.equals(TP)); assert.equal(s.targetCapNow, 6_000_000n);
  const gone = incRewardStatus({ cfg, target: null, slot: GEN + 2n * LEN + 21n, chk: parseIncReceiptCheckpoint(chk), receipt: null, pools });
  assert.ok(gone.targetRecord!.equals(TP), "a closed receipt's claim still finds its pool through checkpoint.target");
});

test("error text: 802 names the other target's pool, 800 names the reserve / rounding / zero-cap cases", () => {
  const inc = INC.toBase58();
  const e802 = explainLeanError({ [inc]: "incentives" }, [`Program ${inc} failed: custom program error: 0x322`]);
  assert.equal(e802.name, "inc.cfgMismatch"); assert.match(e802.line, /another target's/);
  const e800 = explainLeanError({ [inc]: "incentives" }, [`Program ${inc} failed: custom program error: 0x320`]);
  assert.match(e800.line, /more than 10000 bps/); assert.match(e800.line, /cap is 0/);
});
