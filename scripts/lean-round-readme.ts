/** The live round's section of README.md, rendered from the newest complete mainnet manifest (default lean-mainnet-v9.json,
 *  round 12). Reads local files and nothing else: no RPC, no key.
 *    npx tsx scripts/lean-round-readme.ts                 print the section
 *    npx tsx scripts/lean-round-readme.ts --write         replace the round block in README.md (between the R<n>:BEGIN /
 *                                                         R<n>:END markers, whatever round they carry) and the note under
 *                                                         "## Trust model" (R<n>-TRUST:BEGIN / END)
 *    ROUND_README_MANIFEST=<manifest> …                   another manifest (e.g. a devnet rehearsal's, for a preview)
 *    ROUND_README_FILE=<copy of README.md> … --write      write into a scratch copy (required with a devnet manifest)
 *  The round is the manifest's `round`; the manifest must carry `round${round}CompleteAt` (the migration finished) and the
 *  generator must have a ROUND_NOTES entry for that round (the prose no manifest records: what changed in the code, where
 *  the evidence is). A manifest with `upgradeAuthority: null` and `upgradeAuthorityBurn` renders the burned trust model;
 *  one that names an upgrade authority (e.g. a devnet rehearsal) renders the kept-key wording. Round 12's keys were
 *  burned on 2026-12-13, so lean-mainnet-v9.json renders the burned model. When the manifest names
 *  its predecessor (`previous.manifest`), the retired round's programs, markets, ctx, vault and portfolios are listed too.
 *  The round-11 rendering (in-place vault upgrade, then the burn) is in git history. */
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANI = process.env.ROUND_README_MANIFEST ?? `${REPO}/lean-mainnet-v11.json`;
const WRITE = process.argv.includes("--write");
const m = JSON.parse(fs.readFileSync(MANI, "utf8"));
const R = Number(m.round), RP = R - 1;
const completeAt: string | undefined = m[`round${R}CompleteAt`];
const V = m.ammVault?.vault;

/** Per-round prose that the manifest does not carry. Every number in it is from the report the entry cites. */
type Notes = { whatChanged: string; evidence: string; flashLiq?: string; burnLog?: string; burnProof?: string };
const ROUND_NOTES: Record<number, Notes> = {
  12: {
    burnLog: "lean-devnet/r12-rehearsal-d8dee78/mainnet-burn.txt",
    // REPORT.txt section 3, steps 14 / 15 / 15b
    burnProof: "before the burn, the devnet rehearsal ([`lean-devnet/r12-rehearsal-d8dee78/REPORT.txt`](lean-devnet/r12-rehearsal-d8dee78/REPORT.txt), steps 14–15b) deployed the same six ELFs, burned their upgrade keys and then exited every round-12 fund type of ours — cross, canary, both insurance and both buffer receipts, the vault LP — with user signatures and permissionless instructions only",
    // lean-devnet/r12-rehearsal-d8dee78/REPORT.txt sections 1-2
    whatChanged:
      "Round 11's six programs are immutable (their upgrade keys were burned on 2026-12-12), so the new code could not go in place: round 12 is the same layout on **six NEW program ids and a NEW Dex**. The six ELFs are byte for byte the certified build of percolator-lean `bc2a0c6` (`bc2a0c6..d8dee78` changes docstring comments only). What changed against round 11's code: the **core** checks that the collateral mint and the Dex vault's owner belong to the token program passed (Token-2022 aware; this round keeps classic SPL USDC); an **open vault's** `DepositVault`, and its `WithdrawVault` on an active market, take the bound AMM ctx and one live feed per open-leg market, with the mark equal to the feed (error 509), and a deposit still needs the oracle updated in its own slot (106); the **insurance module's** `Withdraw` takes an optional `minPayout` guard; the **reward module's** epoch state is 112 bytes and `ClaimQuote` sweeps dust. The AMM ctx (1,856 bytes) and its codes 602 / 603 / 608 / 609 are unchanged.",
    evidence:
      "Evidence for this build: [`lean-devnet/r12-rehearsal-d8dee78/REPORT.txt`](lean-devnet/r12-rehearsal-d8dee78/REPORT.txt) (the build, the devnet rehearsal of the whole migration, a third party's funds stopping the preflight, the mainnet DRY, and a **burn-and-exit proof**: the same six ELFs on devnet, their upgrade keys burned, and then every round-12 fund type of ours exited with user signatures and permissionless instructions only), the proof build at `d8dee78` ([`proofs-d8dee78-log.txt`](lean-devnet/r12-rehearsal-d8dee78/proofs-d8dee78-log.txt), `PROOF-EXIT=0`) and the live run's logs (`mainnet-live-1.txt` … `mainnet-live-5.txt` in the same directory).",
    // lean-devnet/flash-liq-bc2a0c6/REPORT.txt (verdict, section 2, section 5)
    flashLiq:
      "**Flash-loan liquidation works, by design.** A keeper with no standing capital can borrow USDC, deposit it, take over an under-margined solvent leg (`Liquidate` mode 1), close that leg against the AMM, withdraw and repay, all in ONE transaction: a portfolio has no deposit lockup, and the liquidation fee is paid to the keeper's token account. If the fee does not cover the close cost the repay fails and the whole transaction reverts, so the lender cannot lose. Shown on devnet on this build's bytes ([`lean-devnet/flash-liq-bc2a0c6/REPORT.txt`](lean-devnet/flash-liq-bc2a0c6/REPORT.txt)): it landed twice as a legacy transaction (1,168 B, 22 accounts, 11 instructions, about 22k CU), the keeper ending flat with +$0.381055 (whole leg) and +$0.281024 (part of a leg near the AMM's entry cap). Conditions of those runs: devnet has no flash lender, so the loan was a transfer in and back out of a co-signing wallet (with the in-transaction oracle push, a real lender's extra accounts would likely need a v0 transaction with a lookup table), and the price driver was paused so the transaction's own oracle crank owned the slot (with a live cranker that crank can fail 126 and must be retried). A takeover close that would push the AMM past its caps is refused (603 / 609). **The pools and the vault do NOT allow the same trick:** a one-transaction deposit → withdraw is refused by the insurance and buffer pools (511 without a request, 513 with one: the request matures only after the withdraw delay) and by the vault (501, the deposit lockup; even without a lockup it refuses a withdraw in the deposit's own slot while it holds open inventory). On mainnet those delays are POOL_DELAYS",
  },
  13: {
    burnLog: "lean-devnet/r13-rehearsal-1fe22d9/mainnet-burn.txt",
    // lean-devnet/r13-rehearsal-1fe22d9/REPORT.txt (burn + exit-proof step; liquidator takeover portfolio exit)
    burnProof: "before the burn, the devnet rehearsal ([`lean-devnet/r13-rehearsal-1fe22d9/REPORT.txt`](lean-devnet/r13-rehearsal-1fe22d9/REPORT.txt)) deployed the same six ELFs, burned their upgrade keys and then exited every round-13 fund type of ours — cross, canary, both insurance and both buffer receipts, the vault LP, and the liquidator takeover portfolio — with user signatures and permissionless instructions only",
    // lean-devnet/gate-1fe22d9 (strict build + NO-REGRESSION.md), r13 REPORT.txt sections 1-2
    whatChanged:
      "Round 13 runs **round 12's program source unchanged** (percolator-lean `d8dee78` and `1fe22d9` have byte-identical program source), **recompiled by the strict-certified compiler**: lean-svm `343d639` with `--certify-strict` (translation, lowering and refinement CERTIFIED, 0 unverified peephole rewrites; the shipped ELF is the certified pre-peephole ELF). Each ELF's SHA-256 is the one the certified-ELF theorems (`Percolator/Verify/TypedCertified*.lean`) name. Trust boundary: those theorems take the compiled artifact and the per-input runtime obligations (including the Lean-to-LCNF correspondence) as hypotheses, discharged only on toy programs so far (percolator-lean #169); the Lean front end and the sBPF VM model remain trusted. Round 12's six programs are immutable, so round 13 is on **six NEW program ids and a NEW Dex**; ABI, account layouts and error codes are unchanged.",
    evidence:
      "Evidence for this build: [`lean-devnet/gate-1fe22d9/`](lean-devnet/gate-1fe22d9/) (the strict build log, the full proof build: 1,553 axiom audits passed, and [`NO-REGRESSION.md`](lean-devnet/gate-1fe22d9/NO-REGRESSION.md): every round-12 theorem still holds, 0 weaker, 0 missing) and [`lean-devnet/r13-rehearsal-1fe22d9/REPORT.txt`](lean-devnet/r13-rehearsal-1fe22d9/REPORT.txt) (the devnet rehearsal of the whole migration, a third party's funds stopping the preflight, the mainnet DRY, the same six ELFs burned on devnet and every round-13 fund type exited without any key; same error codes, payouts and tx sizes as round 12, CU within 0.1 %).",
    flashLiq:
      "**Flash-loan liquidation works, by design.** A keeper with no standing capital can borrow USDC, deposit it, take over an under-margined solvent leg (`Liquidate` mode 1), close that leg against the AMM, withdraw and repay, all in ONE transaction: a portfolio has no deposit lockup, and the liquidation fee is paid to the keeper's token account. If the fee does not cover the close cost the repay fails and the whole transaction reverts, so the lender cannot lose. Shown on devnet on this build's bytes ([`lean-devnet/r13-rehearsal-1fe22d9/REPORT.txt`](lean-devnet/r13-rehearsal-1fe22d9/REPORT.txt)): it landed twice as a legacy transaction (1,168 B, 22 accounts, 11 instructions, about 22k CU), the keeper ending flat with +$0.381055 (whole leg) and +$0.281024 (part of a leg near the AMM's entry cap). Conditions of those runs: devnet has no flash lender, so the loan was a transfer in and back out of a co-signing wallet (with the in-transaction oracle push, a real lender's extra accounts would likely need a v0 transaction with a lookup table), and the price driver was paused so the transaction's own oracle crank owned the slot (with a live cranker that crank can fail 126 and must be retried). A takeover close that would push the AMM past its caps is refused (603 / 609). **The pools and the vault do NOT allow the same trick:** a one-transaction deposit → withdraw is refused by the insurance and buffer pools (511 without a request, 513 with one: the request matures only after the withdraw delay) and by the vault (501, the deposit lockup; even without a lockup it refuses a withdraw in the deposit's own slot while it holds open inventory). On mainnet those delays are POOL_DELAYS",
  },
  14: {
    burnLog: "lean-devnet/r14-rehearsal-a5dd64b/mainnet-burn.txt",
    burnProof: "before the burn, the devnet rehearsal ([`lean-devnet/r14-rehearsal-a5dd64b/REPORT.txt`](lean-devnet/r14-rehearsal-a5dd64b/REPORT.txt)) deployed the same six ELFs, burned their upgrade keys and then exited every round-14 fund type of ours — cross, canary, both insurance and both buffer receipts, the vault LP, and the liquidator takeover portfolio — with user signatures and permissionless instructions only",
    whatChanged:
      "Round 14 is round 13's program source plus one **vault fix** (percolator-lean #181 and #189): `CancelVaultAmmExit` (vault op 8) is now allowed **only when no LP withdrawal is pending**, so nobody can cancel a queued LP's AMM exit with a same-transaction deposit (before or after the unlock slot) and starve the LP's withdrawal. Built at percolator-lean `a5dd64b` by lean-svm with `--certify-strict` (translation, lowering, optimisation and refinement CERTIFIED). Five of the six ELFs are byte-identical to round 13's; only the vault changed (`593c60c7…`, 63,288 B). Every ELF's SHA-256 is the one the certified-ELF theorems name. Trust boundary unchanged: those theorems take the compiled artifact and the Lean-to-LCNF source correspondence as hypotheses (percolator-lean #169); the Lean front end and the sBPF VM model remain trusted. Round 13's programs are immutable, so round 14 is on **six NEW program ids and a NEW Dex**.",
    evidence:
      "Evidence for this build: [`lean-devnet/gate-a5dd64b/`](lean-devnet/gate-a5dd64b/) (the strict build, the full proof build: 1,518 axiom audits, 0 errors) and the proof regression ledger [`proof-ledger/`](proof-ledger/) (760 user-story theorems vs the round-13 baseline: 0 weaker), plus [`lean-devnet/r14-rehearsal-a5dd64b/REPORT.txt`](lean-devnet/r14-rehearsal-a5dd64b/REPORT.txt) (the devnet rehearsal of the whole migration, a third party's funds stopping the preflight, the vault op 8 check incl. the #189 bundle refused with 515 at every slot, the mainnet DRY, the same six ELFs burned on devnet and every round-14 fund type exited without any key).",
    flashLiq:
      "**Flash-loan liquidation works, by design.** A keeper with no standing capital can borrow USDC, deposit it, take over an under-margined solvent leg (`Liquidate` mode 1), close that leg against the AMM, withdraw and repay, all in ONE transaction: a portfolio has no deposit lockup, and the liquidation fee is paid to the keeper's token account. If the fee does not cover the close cost the repay fails and the whole transaction reverts, so the lender cannot lose. Shown on devnet on this build's bytes ([`lean-devnet/r14-rehearsal-a5dd64b/REPORT.txt`](lean-devnet/r14-rehearsal-a5dd64b/REPORT.txt)): it landed twice as a legacy transaction (1,168 B, 22 accounts, 11 instructions, about 22k CU), the keeper ending flat with +$0.381055 (whole leg) and +$0.281024 (part of a leg near the AMM's entry cap). Conditions of those runs: devnet has no flash lender, so the loan was a transfer in and back out of a co-signing wallet (with the in-transaction oracle push, a real lender's extra accounts would likely need a v0 transaction with a lookup table), and the price driver was paused so the transaction's own oracle crank owned the slot (with a live cranker that crank can fail 126 and must be retried). A takeover close that would push the AMM past its caps is refused (603 / 609). **The pools and the vault do NOT allow the same trick:** a one-transaction deposit → withdraw is refused by the insurance and buffer pools (511 without a request, 513 with one: the request matures only after the withdraw delay) and by the vault (501, the deposit lockup; even without a lockup it refuses a withdraw in the deposit's own slot while it holds open inventory). On mainnet those delays are POOL_DELAYS",
  },
  // DRAFT for round 15 (percolator-lean a653dcf); numbers from lean-devnet/r15-rehearsal-a653dcf/REPORT.txt. Re-check at the
  // cutover: the mainnet gate needs the full proof build green (percolator-lean #196 open on 2026-12-16).
  15: {
    burnLog: "lean-devnet/r15-rehearsal-a653dcf/mainnet-burn.txt",
    burnProof: "before the burn, the devnet rehearsal ([`lean-devnet/r15-rehearsal-a653dcf/REPORT.txt`](lean-devnet/r15-rehearsal-a653dcf/REPORT.txt)) deployed the same six ELFs, burned their upgrade keys and then exited every round-15 fund type of ours — cross, canary, both insurance and both buffer receipts, the vault LP, and the liquidator takeover portfolio — with user signatures and permissionless instructions only",
    whatChanged:
      "Round 15 is round 14's program source plus one **core fix** (percolator-lean #192): after a partial auto-deleveraging, a tiny leg whose close cap `floor(rawB * oi / raw)` is 0 could neither be closed, grown nor cleared while its side had open interest, which locked its owner's minimum margin and blocked its counterparties' exits. `ClearDeadLeg` (core op 13) now also clears such a cap-0 \"dust\" leg on an ACTIVE market, permissionlessly: the side keeps its open interest, the leg's raw basis is taken off the side, and the owner's locked margin goes back to the owner's capital (nobody else is credited). A leg with a close cap of 1 or more is refused as before (118). Built at percolator-lean `a653dcf` by lean-svm with `--certify-strict`. Five of the six ELFs are byte-identical to round 14's; only the core changed (`a79323f1…`, 113,664 B). Trust boundary unchanged (percolator-lean #169). Round 14's programs are immutable, so round 15 is on **six NEW program ids and a NEW Dex**.",
    evidence:
      "Evidence for this build: [`lean-devnet/r15-rehearsal-a653dcf/REPORT.txt`](lean-devnet/r15-rehearsal-a653dcf/REPORT.txt) (the devnet rehearsal of the whole migration, a third party's funds — incl. a queued vault share — stopping the preflight, the #192 dust clear on the round-15 bytes with the round-14 bytes as control, the mainnet DRY, the same six ELFs burned on devnet and every round-15 fund type exited without any key) and the proof regression ledger [`proof-ledger/`](proof-ledger/).",
    flashLiq:
      "**Flash-loan liquidation works, by design.** A keeper with no standing capital can borrow USDC, deposit it, take over an under-margined solvent leg (`Liquidate` mode 1), close that leg against the AMM, withdraw and repay, all in ONE transaction: a portfolio has no deposit lockup, and the liquidation fee is paid to the keeper's token account. If the fee does not cover the close cost the repay fails and the whole transaction reverts, so the lender cannot lose. Shown on devnet on this build's bytes ([`lean-devnet/r15-rehearsal-a653dcf/REPORT.txt`](lean-devnet/r15-rehearsal-a653dcf/REPORT.txt)): it landed twice (1,168–1,170 B, 22 accounts, 11 instructions, 22,386 and 25,794 CU), the keeper ending flat with +$0.381055 and +$0.546436. Conditions of those runs: devnet has no flash lender, so the loan was a transfer in and back out of a co-signing wallet, and the price driver was paused so the transaction's own oracle crank owned the slot (with a live cranker that crank can fail 126 and must be retried). A takeover close that would push the AMM past its caps is refused (603 / 609). **The pools and the vault do NOT allow the same trick:** a one-transaction deposit → withdraw is refused by the insurance and buffer pools (511 without a request, 513 with one) and by the vault (501, the deposit lockup). On mainnet those delays are POOL_DELAYS",
  },
};
const notes = ROUND_NOTES[R];
if (!completeAt || !notes || m.prizes?.layout !== "cross-amm" || !m.prizes?.cross || !V || !["BTC", "ETH"].every((s) => m.markets?.[s]?.insPool && m.markets[s].bufPool && m.markets[s].insReceipt && m.markets[s].bufReceipt))
  throw new Error(`${MANI} is not a finished manifest of a round this generator knows (round ${m.round}, round${R}CompleteAt ${completeAt ?? "missing"}, ROUND_NOTES ${notes ? "yes" : "missing"}, layout ${m.prizes?.layout ?? "missing"}, vault ${V ? "yes" : "missing"}, insurance AND buffer pools with our receipts on both markets required)`);
const devnet = String(m.cluster).startsWith("devnet");
const README_FILE = process.env.ROUND_README_FILE ?? `${REPO}/README.md`;
if (WRITE && devnet && !process.env.ROUND_README_FILE) throw new Error("--write with a devnet manifest needs ROUND_README_FILE (a scratch copy): the repository README is only written from the mainnet manifest");
const readJson = (p: string) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const prev = m.previous?.manifest ? readJson(path.join(path.dirname(MANI), m.previous.manifest)) : null;
const mstate = readJson(MANI.replace(/\.json$/, ".migrate-state.json"));
const usd = (atoms: string | bigint | number) => { const x = BigInt(atoms); return `$${(Number(x / 10_000n) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; };
/** exact USD of micro-USDC atoms, no rounding: 1000 -> "$0.001" */
const usdExact = (atoms: string | bigint | number) => { const x = BigInt(atoms); return `$${(x / 1_000_000n).toLocaleString("en-US")}${x % 1_000_000n ? `.${(x % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "")}` : ""}`; };
const T = BigInt(Math.round(Number(m.topup.perTarget) * 1e6));
const day = (iso?: string) => (iso ?? "").slice(0, 10);
const hm = (iso?: string) => (iso ?? "").slice(11, 16);
const x = (bps: string | number | bigint) => `${(Number(bps) / 10_000).toFixed(2)}x`;
const pct = (bps: string | number | bigint | null) => (bps === null || bps === undefined ? "never" : `${(Number(bps) / 100).toFixed(2)}%`);
const mk = (s: string) => m.markets[s];
const c0 = m.prizes.cross, c = { ...c0, ...(c0.opened ? { leverageBps: c0.opened.leverageBps, lpLeverageBps: c0.opened.lpLeverageBps, notional: c0.opened.notional, liquidatable: c0.opened.liquidatable, bankrupt: c0.opened.bankrupt } : {}) }, legs = c.legs, [la, lb] = Object.keys(legs).sort((a) => (legs[a].side === "long" ? -1 : 1));
const lpCap = 6n * T - BigInt(c.collateral);
const old = m.retiredMarkets ?? {}, oldSyms = Object.keys(old);
const im = Number(c.imBps ?? 500), mm = Number(c.mmBps ?? 250);
const insDelay = Number(mk("BTC").insWithdrawDelaySlots ?? 0), bufDelay = Number(mk("BTC").bufWithdrawDelaySlots ?? 0), lockup = Number(V.lockupSlots ?? 0), vDelay = Number(V.withdrawDelaySlots ?? 0), cooldown = Number(m.ammVault.cooldownSlots ?? 0);
const mins = (slots: number) => `${slots.toLocaleString("en-US")} slots (about ${(slots * 0.4 / 60).toFixed(0)} min at the nominal 400 ms per slot; less when slots are faster)`;
const funderKey = m.funder ?? m.formerUpgradeAuthority ?? m.upgradeAuthority;
const B = m.upgradeAuthority === null && m.upgradeAuthorityBurn?.signatures ? m.upgradeAuthorityBurn : null;
if (B && Object.keys(m.programs ?? {}).some((p) => m.programs[p].upgradeAuthority !== null || !B.signatures[p]))
  throw new Error(`${MANI}: upgradeAuthority is null but not every programs.<p> is burned with a signature in upgradeAuthorityBurn.signatures`);
if (!B && Object.keys(m.programs ?? {}).some((p) => m.programs[p].upgradeAuthority !== m.upgradeAuthority))
  throw new Error(`${MANI}: upgradeAuthority ${m.upgradeAuthority} is not the recorded authority of every programs.<p>`);
const burnAt: string = B ? String(B.firstBlockTime ?? m.upgradeAuthorityBurnedAt) : "";
const burnDay = B ? day(m.upgradeAuthorityBurnedAt ?? burnAt) : "";
const burnTime = B ? `${burnDay} ~${burnAt.slice(11, 16)} UTC` : "";
const burnLog = B && notes.burnLog && fs.existsSync(path.join(REPO, notes.burnLog)) ? notes.burnLog : null;
// the predecessor's burn (round 11's keys, 2026-12-12), read from its own manifest
const prevBurn = prev && prev.upgradeAuthority === null && prev.upgradeAuthorityBurn ? `${day(prev.upgradeAuthorityBurnedAt ?? prev.upgradeAuthorityBurn.firstBlockTime)} ~${String(prev.upgradeAuthorityBurn.firstBlockTime).slice(11, 16)} UTC` : null;
const newIds = !!(m.programs && m.previous?.programs && Object.keys(m.programs).every((p) => m.previous.programs[p] && m.previous.programs[p] !== m.programs[p].id));
const RW = m.retiredWalletBufferAuth, rwIds: string[] = RW ? Object.keys(RW.markets) : [];
const rwRange = rwIds.length ? `${rwIds[0]}–${rwIds[rwIds.length - 1]}` : "";
const where = devnet ? "devnet" : "mainnet";
const poolDelays = `${insDelay === bufDelay ? `${mins(insDelay)} for both pools` : `${mins(insDelay)} (insurance) and ${mins(bufDelay)} (buffer)`}, and a vault lockup and withdraw delay of ${lockup.toLocaleString("en-US")} / ${vDelay.toLocaleString("en-US")} slots (the devnet bed used shorter ones)`;
const L: string[] = [];
L.push(`<!-- R${R}:BEGIN (generated by scripts/lean-round-readme.ts from ` + path.basename(MANI) + "; edit the generator, not this block) -->");
L.push(`## Bug bounty — round ${R} LIVE: ${usd(10n * T)}${devnet ? " (DEVNET REHEARSAL PREVIEW)" : " on mainnet"}, one cross-margined ${x(c.leverageBps)} position against a vault-owned AMM with an entry cap; insurance AND buffer are permissionless pools with a withdraw queue`);
L.push("");
L.push(`Percolator-lean **\`${m.commit}\`** on ${where}, live since ${day(completeAt)} ~${hm(completeAt)} UTC${newIds ? " on **NEW program ids**" : ""}. ${notes.whatChanged}`);
L.push("");
if (prev) {
  const st = [...new Set(oldSyms.map((s) => String(old[s].status).toUpperCase()))].join(" / ");
  L.push(`**Round ${RP} is retired and wound down.** Its programs (percolator-lean \`${prev.commit}\`) are ${prev.upgradeAuthority === null ? `immutable — their upgrade keys were burned${prevBurn ? ` on ${prevBurn}` : ""}` : "unchanged"}. Our positions there were closed and our vault shares and pool receipts withdrawn through their queues; its markets stay on chain${st ? `, ${st}` : ""} and empty of our money, without our keepers (the round-${RP} rows of the table below).`);
  L.push("");
}
if (B) {
  L.push(`**Since ${burnTime}: admin free AND final — round ${R} is immutable, its upgrade keys are burned.** The upgrade authority of all six programs (formerly the funder \`${m.formerUpgradeAuthority ?? funderKey}\`) was set to none (\`solana program set-upgrade-authority <id> --final\`; \`solana program show <id>\` prints \`Authority: none\`${burnLog ? `, read back in [\`${path.basename(burnLog)}\`](${burnLog})` : ""}; burn signatures in the table below); the code hashes are the ones in the table below and in \`LEAN_CODE\` ([\`src/lean/abi.ts\`](src/lean/abi.ts)).${notes.burnProof ? ` **Every exit works without a key:** ${notes.burnProof}.` : ""}`);
  L.push("");
  L.push(`**No wallet key holds any role over round ${R}'s programs, markets, pools, vault or AMM:** \`oracleAuth\`, \`insuranceAuth\`, \`bufferAuth\` and \`rewardRecipient\` of both markets are program-derived addresses, the AMM ctx has no owner, the vault has no admin. A fix ships as NEW program ids. Our only lever is **our own accounts** (the cross portfolio, two insurance pools, two buffer pools, the LP vault), each behind its withdraw delay like anybody's. Everything we fund sits in the position that is most exposed to a bug:`);
} else {
  L.push(`**The standing rule: admin free but reversible, and maximum-risk positions.** No key decides a market rule or can touch a user's funds: \`oracleAuth\`, \`insuranceAuth\`, \`bufferAuth\` and \`rewardRecipient\` of every market are program-derived addresses, the AMM ctx has no owner, the vault has no admin. The levers we keep, both disclosed: **(1) the program upgrade authority** of the six${newIds ? " new" : ""} programs — KEPT, held by the funder \`${m.upgradeAuthority}\`, not burned — and **(2) our own receipts** (two insurance pools, two buffer pools, the LP vault), each behind its withdraw delay like anybody's. Everything we fund sits in the position that is most exposed to a bug:`);
}
L.push("");
L.push(`- **One cross-margined user portfolio** \`${c.portfolio ?? m.prizes.userCross}\` holds **long ${legs[la].qty} ${la} + short ${legs[lb].qty} ${lb}** (position units of 10⁻⁶): ${usd(c.notional)} of notional on ${usdExact(c.collateral)} of collateral${c0.opened ? ` (${usd(c0.opened.equity)} of equity after the opening fills paid the AMM's spread)` : ""} = **${x(c.leverageBps)}** (the initial-margin limit is ${(10_000 / im).toFixed(0)}x). Both legs live in ONE portfolio: a move of both markets in the same direction nets out, a move against both adds up.`);
L.push(`- **The AMM's LP is a PercolatorVault** \`${V.state}\`: an adminless share vault whose program-derived address owns the LP portfolio \`${V.portfolio}\`. That portfolio is the counterparty on both markets: **short ${la} and long ${lb}** by the cross position's quantities (${x(c.lpLeverageBps)} of its equity). Our LP prize (${usdExact(lpCap)}) is **our shares in that vault** (receipt \`${V.receipt}\`); **anybody can deposit next to it** and share the AMM's spread income and its inventory risk pro rata.`);
L.push(`- **Liquidation distance of the cross portfolio at the opening marks:** liquidatable (equity below maintenance) after ${la} −${pct(c.liquidatable.longOnlyBps)} alone, or ${lb} +${pct(c.liquidatable.shortOnlyBps)} alone, or both at once by ${pct(c.liquidatable.bothBps)} each; bankrupt after ${la} −${pct(c.bankrupt.longOnlyBps)}, ${lb} +${pct(c.bankrupt.shortOnlyBps)}, or both by ${pct(c.bankrupt.bothBps)}.`);
L.push(`- **Funding is on** (cap ${m.fundingCfg?.maxFund8hBps ?? "?"} bps / 8 h), **insurance fronting is on** (\`maxFrontBps\` ${m.fronting?.maxFrontBps ?? "?"}), **reward auctions are on** (every trade fee goes to the market's reward pot), and our liquidator runs with its own-winner refresh.${m.canary?.portfolio && !m.canary.closedAt ? ` A **liquidation canary** of ours (${usd(m.canary.deposited ?? 0)} at ${x(m.canary.opened?.leverageBps ?? 0)}, not a prize) is open so that a real liquidation of a cross-margined portfolio happens soon.` : ""}`);
L.push("");
L.push(`**${usd(10n * T)} in ten prize targets of ${usd(T)}:** the cross portfolio and our vault LP shares are six targets, the four pool receipts one each.`);
L.push("");
L.push("| # | Target | Value at funding | Account |");
L.push("|---|---|---|---|");
L.push(`| 1–6 | cross portfolio (${x(c.leverageBps)}: long ${la} + short ${lb}) and our shares of the LP vault that holds the other side — six targets | ${usdExact(c.collateral)} + ${usdExact(lpCap)} = ${usd(6n * T)} | cross \`${m.prizes.userCross}\`; vault \`${V.state}\`, our receipt \`${V.receipt}\`, its portfolio \`${V.portfolio}\` |`);
let n = 6;
for (const s of ["BTC", "ETH"]) {
  const e = mk(s);
  L.push(`| ${++n} | ${s} insurance | ${usd(T)} | our LP shares in the ${s} insurance pool \`${e.insPool}\` — receipt \`${e.insReceipt}\` |`);
  L.push(`| ${++n} | ${s} bad-debt buffer | ${usd(T)} | our LP shares in the ${s} BUFFER pool \`${e.bufPool}\` (= the market's \`bufferAuth\`) — receipt \`${e.bufReceipt}\` |`);
}
L.push("");
L.push("**Every pool: who can join, how one leaves, what it earns.**");
L.push("");
L.push("| Pool | Receipts (permissionless LP) | Delayed exit | Earns |");
L.push("|---|---|---|---|");
L.push(`| Insurance (per market, InsuranceModule pool of kind 0) | yes — 136-byte receipts, LP shares; deposits can carry \`minShares\` | **withdraw queue**: \`RequestWithdraw\`, then \`Withdraw\` no earlier than ${mins(insDelay)} later, paid at most the queued shares' value when the request was made (optionally guarded by \`minPayout\`). Shares stay at risk until they are burned; a fronted part of the insurance is not paid to a leaving receipt | no trade fees. Repaid fronts and the dust left at a resolve accrue to the shares that are still there |`);
L.push(`| Bad-debt buffer (per market, InsuranceModule pool of kind 1) | **yes** — the same 136-byte receipts; \`Market.bufferAuth\` is the pool's program address, so no wallet (ours included) can use the core's \`WithdrawBuffer\` | the same **withdraw queue**: ${mins(bufDelay)} after \`RequestWithdraw\`, capped at the value when queued. The buffer pays bad debt while the shares are there; a charge that empties it winds the market down | nothing |`);
L.push(`| AMM LP (PercolatorVault) | yes — 152-byte receipts, vault shares | **lockup** ${mins(lockup)} after the receipt's own last deposit, **and a queue**: \`RequestWithdrawVault\`, then ${vDelay > 0 ? mins(vDelay) : "no delay"} — the payout is capped at the queued shares' value when the request was made, a later loss still counts. A withdrawal that pays anything must leave **five times the initial margin** of the vault's open inventory, and a deposit cannot be withdrawn in the same slot while a position is open. That floor (5x) is looser than the AMM's entry cap (10x): after a large withdrawal the AMM may quote only inventory-reducing fills until its inventory shrinks or equity returns. Deposits (and requests on an active market) need the oracle updated in their own slot; while the vault holds inventory, a deposit and a withdraw on an active market also take the bound ctx and a live feed per open-leg market (mark == feed, 509). While the queued shares are worth more than the vault's free cash, anybody may start the AMM's exit cooldown (${cooldown.toLocaleString("en-US")} slots; then reducing fills only) | the AMM's spread on every fill, and its inventory PnL (which can be a loss) |`);
L.push("| Reward pot (per market, RewardModule) | not a pool: 100 % of every trade fee; sold in epochs to bidders who burn the target token | — | — |");
L.push("");
L.push(`**Known gap of the queues as built (${B ? "upstream; with the upgrade keys burned it can no longer be fixed on these program ids" : `upstream, not fixed in \`${m.commit}\``}):** a request can be queued in the same slot as the deposit (only the delay refuses a one-transaction deposit → request → withdraw, 513), and a matured request never expires — so an LP that queues all its shares at deposit time holds a standing exit from one delay later on, capped at the shares' value when it was queued. The delay therefore binds only LPs who did not queue in advance. Ours are NOT queued (see the manifest: nothing pending on any of our five receipts). The AMM context's exit cooldown (${cooldown.toLocaleString("en-US")} slots) is driven by the vault: vault instruction 7 starts it for the vault's LP when the queued withdrawals exceed the free cash (517 otherwise, so a dust request cannot start it); instruction 8 stops it once that is no longer so (515 while the shortfall lasts).`);
L.push("");
if (notes.flashLiq) { L.push(notes.flashLiq.replace("POOL_DELAYS", poolDelays) + "."); L.push(""); }
L.push(`**Parameters:** IM ${im} bps / MM ${mm} bps (max ${(10_000 / im).toFixed(0)}x), liquidation fee 50 bps, trade fee ${mk("BTC").tradeFeeBps ?? 2} bps (all of it to the market's reward pot), \`maxMove\` ${mk("BTC").maxMoveBps ?? 5} bps per oracle update, \`maxStaleness\` 9,000 slots, funding cap ${m.fundingCfg?.maxFund8hBps ?? "?"} bps / 8 h with adapter \`fundingBpsPerStep\` ${m.fundingCfg?.adapterFundingBpsPerStep ?? "?"}, \`maxFrontBps\` ${m.fronting?.maxFrontBps ?? "?"}.`);
L.push("");
L.push(`| ${devnet ? "Devnet rehearsal" : "Mainnet"} (round ${R}) | Address |`);
L.push("|---|---|");
if (m.programs) for (const [p, label] of [["percolator", "percolator (core DEX)"], ["oracle_adapter", "oracle_adapter"], ["reward_module", "reward_module"], ["insurance_module", "insurance_module"], ["oracle_amm_matcher", "oracle_amm_matcher"], ["percolator_vault", "percolator_vault"]] as const)
  if (m.programs[p]) L.push(`| ${label} (${newIds ? "NEW id; " : ""}${B ? "upgrade authority burned" : "upgrade authority kept: the funder"}) | \`${m.programs[p].id}\` — sha256 \`${m.programs[p].sha256}\` (ELF ${Number(m.programs[p].len).toLocaleString("en-US")} B)${B ? ` — burn tx \`${B.signatures[p]}\`` : ""} |`);
L.push(`| DEX | \`${m.dex}\` |`);
L.push(`| Collateral | ${devnet ? "test USDC" : "USDC"} \`${m.usdc}\` |`);
for (const s of ["BTC", "ETH"]) { const e = mk(s); L.push(`| Market ${s}/USD (id ${e.marketId}) | \`${e.market}\` — adapter cfg \`${e.adapterCfg}\`, reward cfg \`${e.rewardCfg}\`; insurance pool \`${e.insPool}\` (our receipt \`${e.insReceipt}\`); buffer pool = bufferAuth \`${e.bufPool}\` (our receipt \`${e.bufReceipt}\`) |`); }
L.push(`| OracleAmm ctx (ownerless, markets ${m.ammVault.allowedMarketIds.join(" and ")}, pinned to the vault's portfolio) | \`${m.ammVault.ctx}\` |`);
L.push(`| LP vault (PercolatorVault) | state \`${V.state}\`, authority PDA \`${V.authority}\`, LP portfolio \`${V.portfolio}\`, our receipt \`${V.receipt}\` |`);
L.push(`| Cross portfolio | \`${m.prizes.userCross}\` |`);
L.push(`| Liquidator takeover portfolio (our keeper's working capital — not a prize, out of scope) | \`${Object.values<string>(m.liquidator.portfolios)[0]}\` — owner \`${m.liquidator.owner}\` |`);
if (m.canary?.portfolio && !m.canary.closedAt) L.push(`| Liquidation canary (OURS, **not a prize**, not in the totals; our liquidator treats it like anybody's and it is meant to be liquidated) | \`${m.canary.portfolio}\`${m.canary.opened ? ` — opened at ${x(m.canary.opened.leverageBps)}` : ""} |`);
if (m.previous?.programs) L.push(`| Round-${RP} programs (retired${prev?.upgradeAuthority === null ? ", upgrade keys burned" : ""}; percolator-lean \`${prev?.commit ?? "?"}\`) | ${Object.entries<string>(m.previous.programs).map(([k, v]) => `${k} \`${v}\``).join(", ")}; DEX \`${m.previous.dex}\` |`);
for (const s of oldSyms) L.push(`| Round-${RP} market ${s} (id ${old[s].marketId}; ${old[s].status}, not a prize) | \`${old[s].market}\` — our positions closed, our insurance and buffer receipts withdrawn through their queues and closed; its pools still work and hold ${usdExact(old[s].insuranceLeft ?? 0)} of dead shares each; no keepers of ours: without an oracle update for 9,000 slots anybody may wind it down |`);
if (m.previous?.ammCtx) L.push(`| Round-${RP} OracleAmm ctx, LP and vault (our shares withdrawn) | ctx \`${m.previous.ammCtx}\`, LP \`${m.previous.ammLp}\`${m.previous.vault ? `, vault \`${m.previous.vault}\`` : ""} |`);
if (m.prizes.retired) L.push(`| Round-${RP} portfolios (emptied, not prizes) | ${Object.entries<string>(m.prizes.retired).map(([k, v]) => `${k} \`${v}\``).join(", ")} |`);
L.push("");
const mf = m.migratedFrom, tg = mstate?.steps?.target ?? mstate?.target;
if (mf) {
  L.push(`**What happened on ${day(mf.at)} (the round-${R} migration).** A gate first checked that nobody else held a receipt in round ${RP}'s pools, a share of its vault or a leg on its Dex (a third party's funds stop the script before it sends anything). Then, on round ${RP}'s programs: ${String(mf.how).replace(/^round-\d+ /, "the ")}.${tg?.recovered ? ` ${usd(tg.recovered)} came back; each target is ${usd(tg.target)} = (that − ${usd(tg.smokeReserve)} smoke reserve − ${usd(tg.canary)} canary − ${usd(tg.liquidator)} liquidator takeover portfolio) / 10, rounded down to the cent.` : ""}${m.smoke?.queueFinished ? " A smoke test on the new round (fills, a one-transaction flash trade, the pool and vault queues end to end with small receipts of ours, the refusals) passed." : ""}`);
  L.push("");
}
L.push(notes.evidence);
L.push("");
L.push(`All ids and the setup signatures: [\`${path.basename(MANI)}\`](${path.basename(MANI)}). "To win", the glory challenge and the rules are in [Rules](#rules) below.`);
L.push(`<!-- R${R}:END -->`);
const block = L.join("\n");
const TR: string[] = [];
TR.push(`<!-- R${R}-TRUST:BEGIN (generated by scripts/lean-round-readme.ts) -->`);
if (B) {
  TR.push(`> **Round ${R} (since ${day(completeAt)}; upgrade keys burned ${burnTime}): admin free and final. No wallet key remains on round ${R}'s programs or markets.**`);
  TR.push(">");
  TR.push(`> - **No upgrade key exists.** The upgrade authority of all six programs (formerly the funder \`${m.formerUpgradeAuthority ?? funderKey}\`) was burned with \`set-upgrade-authority --final\`; \`solana program show\` prints \`Authority: none\`. The code is final at the hashes of the round-${R} table. A bug cannot be fixed in place: a fix ships as NEW program ids.${notes.burnProof ? ` ${notes.burnProof[0].toUpperCase()}${notes.burnProof.slice(1)}.` : ""}`);
  TR.push(`> - **\`bufferAuth\` and \`insuranceAuth\` are program addresses** (buffer pools ${["BTC", "ETH"].map((s) => `${s} \`${mk(s).bufPool}\``).join(", ")}; insurance pools ${["BTC", "ETH"].map((s) => `${s} \`${mk(s).insPool}\``).join(", ")}): the insurance module's pools of each market. Our wallet's core \`WithdrawBuffer\` and \`WithdrawInsurance\` are refused (error 102). Our only lever is **our own accounts** — the cross portfolio and five receipts (two insurance pools, two buffer pools, the LP vault) — and they leave through the same rules and queues as anybody's.`);
} else {
  TR.push(`> **Round ${R} (since ${day(completeAt)}): admin free but reversible — the upgrade key is KEPT.**`);
  TR.push(">");
  TR.push(`> - **The one key we keep** is the funder \`${m.upgradeAuthority}\` as the **upgrade authority** of the six${newIds ? " NEW" : ""} programs: it can replace program code. Markets, pools and the vault pin program ids, not code, so this key is a key over everything in round ${R}. It is disclosed, and it is not burned.`);
  TR.push(`> - **\`bufferAuth\` and \`insuranceAuth\` are program addresses** (buffer pools ${["BTC", "ETH"].map((s) => `${s} \`${mk(s).bufPool}\``).join(", ")}; insurance pools ${["BTC", "ETH"].map((s) => `${s} \`${mk(s).insPool}\``).join(", ")}): the insurance module's pools of each market. Our wallet's core \`WithdrawBuffer\` and \`WithdrawInsurance\` are refused (error 102). Our second lever is nothing but **our own accounts** — the cross portfolio and five receipts (two insurance pools, two buffer pools, the LP vault) — and they leave through the same rules and queues as anybody's.`);
}
TR.push("> - **No other authority exists.** Each market's `oracleAuth` is its Pyth adapter's program address, `insuranceAuth` its insurance pool's, `bufferAuth` its buffer pool's, `rewardRecipient` its reward module's; the OracleAmm ctx has no owner; the LP vault has no admin, no pause and no fee switch. Insurance LP, buffer LP and vault LP are open to anybody, and nobody can withdraw another depositor's shares.");
TR.push(`> - **Pool withdrawals are queued** (insurance ${insDelay} slots, buffer ${bufDelay} slots): \`RequestWithdraw\`, then \`Withdraw\`, paid at most the shares' value when queued. **Known gap${B ? " (permanent on these ids)" : ""}:** a request can be queued at deposit time and a matured request does not expire, so such a request is a standing exit one delay later, capped at its value when queued. The delay binds only LPs who did not queue in advance.`);
TR.push(`> - **Vault withdrawals:** lockup ${lockup} slots after the receipt's own last deposit, then a request ${vDelay} slots before (the request fixes the most the queued shares can be paid: request after the inventory is closed and its gains are realised, or cancel and request again). A withdrawal that pays anything must leave five times the initial margin of the open inventory; the AMM itself opens new inventory only up to a tenth of the LP's equity in initial margin, so a large exit can leave it quoting reducing fills only for a while.`);
TR.push("> - **The AMM exit of the vault's LP is permissionless and gated** (vault instructions 7 / 8): anybody may start the exit cooldown while the queued withdrawals are short of the vault's free cash, and stop it once they are not; a dust request can neither start nor keep it.");
if (notes.flashLiq) TR.push("> - **One-transaction flash loans:** a keeper may borrow, take over an under-margined leg, close it against the AMM, withdraw and repay in one transaction (by design: a portfolio has no deposit lockup). The pools and the vault refuse a one-transaction deposit → withdraw (their withdraw delays and the vault's lockup).");
if (prev) TR.push(`> - **Round ${RP} (retired):** its programs${prev.upgradeAuthority === null ? ` have no upgrade key (burned${prevBurn ? ` ${prevBurn}` : ""}) and can never change` : " are unchanged"}; our money left it before round ${R} opened. Its markets stay on chain, and anybody still in them exits under its own rules (the AMM, a bilateral close or a dead-feed wind-down).`);
if (B && RW) TR.push(`> - **Outside round ${R}:** ${rwIds.length} retired markets of rounds 6–8 on the same core (ids ${rwRange}) still store the funder wallet as \`bufferAuth\`. Their buffers are empty and hold no user funds (read-only scan, ${RW.scannedAt}); do not deposit into them.`);
TR.push(`<!-- R${R}-TRUST:END -->`);
const trust = TR.join("\n");
if (!WRITE) { console.log(block); console.log("\n--- note inserted under \"## Trust model\" by --write ---\n"); console.log(trust); process.exit(0); }
let r = fs.readFileSync(README_FILE, "utf8");
const swap = (re: RegExp, text: string): boolean => { const hit = re.exec(r); if (!hit) return false; r = r.slice(0, hit.index) + text + r.slice(hit.index + hit[0].length); return true; };
if (!swap(/<!-- R(\d+):BEGIN[\s\S]*?<!-- R\1:END -->/, block)) throw new Error("README.md: the round block (<!-- R<n>:BEGIN ... R<n>:END -->) was not found");
if (!swap(/<!-- R(\d+)-TRUST:BEGIN[\s\S]*?<!-- R\1-TRUST:END -->/, trust)) { const h = /^## Trust model\n/m.exec(r); if (!h) throw new Error("README.md: \"## Trust model\" not found"); r = r.slice(0, h.index + h[0].length) + "\n" + trust + "\n" + r.slice(h.index + h[0].length); }
fs.writeFileSync(README_FILE, r);
console.log(`${path.basename(README_FILE)} updated from ${path.basename(MANI)}`);
