#!/usr/bin/env python3
"""Map every WEAKER row of proof-ledger/replacements.tsv onto one generic-restore batch (B1..B6).

  python3 proof-ledger/generic-restore/make_rows.py

Reads replacements.tsv (verdicts, re-pinned at ae2be8a) and ledger.tsv (old statements). Writes
B{1..6}-rows.tsv next to this script and prints per-batch / per-group / per-shape counts.
Read-only on the ledger: it never edits replacements.tsv or make_replacements.py.

Each row gets
  group    the instantiation it shares with other rows (see GROUPS: batch, ops, instance text);
  shape    what kind of old statement it is (step-iff / forward / backward / frame / trace / chain /
           nv-witness / math / helper), which fixes the corollary used;
  dup      the duplicate-account class of the ops it rests on (see OP_DUP);
  exception  non-empty only if the row cannot be an instance of the batch generic (why).
The script asserts that all 529 WEAKER rows land in exactly one batch.
"""
import os
import re
import sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
BLOB = 'https://github.com/aeyakovenko/percolator-cli/blob/master/proof-ledger/generic-restore/'
PL = os.path.dirname(HERE)

# ---------------------------------------------------------------- duplicate-account class per op
# From the per-op parser sweep at ae2be8a (DUP-TABLE.md). Classes:
# N  = the parser rejects a duplicate on every account the op reads (strict prefix / requireNonDup /
#      key-ne checks, error 109 / GErr.aliased / IErr.*): `StrictInput.Prefix n` + the
#      `parsePrefixStrict_reject_alias` arm replace `LocalTxSetup` with nothing lost.
# T  = N on the prefix; duplicate *trailing* extras are skipped unread (Core/Kernels.lean:352-354), so
#      `LocalTxSetup` drops those txs although they behave like the deduplicated call: state the
#      generic over `StrictInput.Prefix n` (trailing unconstrained) plus a skip lemma.
# M:<pair> = a duplicate is accepted *and used*: the generic must take the op's `DupRole`s and its
#      iff must cover the aliased layout.
OP_DUP = {
    'core0': 'N', 'core2': 'N', 'core4': 'N', 'core5': 'N', 'core6': 'N', 'core8': 'N', 'core9': 'N',
    'core10': 'N', 'core14': 'N', 'core16': 'N', 'core17': 'N', 'core21': 'N', 'core22': 'N',
    'core24': 'N', 'core25': 'N',
    'core7': 'T', 'core12': 'T', 'core13': 'T', 'core23': 'T',
    'core11': 'M:Core Op 11 (ownerL, ownerS): ownerS = dupOf 3, TradeDsl.lean:169',
    'core19': 'M:Core Op 19 (authority, dest): dest dup_of 1 = rent to self, SimpleOps.lean:88-91',
    'vlt0': 'N', 'vlt1': 'N', 'vlt2': 'N', 'vlt3': 'N', 'vlt4': 'N', 'vlt5': 'N', 'vlt6': 'N', 'vlt7': 'N',
    'vlt8': 'N', 'vlt9': 'N',
    'ins0': 'N', 'ins1': 'N', 'ins2': 'N', 'ins3': 'N', 'ins4': 'N', 'ins5': 'N',
    'rw0': 'M:Reward Op 0 (quoteMint, targetMint) and (quoteTokProg, targetTokProg): dupOf 6 / dupOf 8, RewardModule.lean:673-680',
    'rw1': 'N', 'rw2': 'N', 'rw3': 'N', 'rw4': 'N',
    'gov0': 'N', 'gov1': 'N', 'gov2': 'N', 'gov3': 'N', 'gov4': 'N', 'gov5': 'N', 'gov6': 'N', 'gov9': 'N', 'gov10': 'N',
    'gov7': 'M:Gov Op 7 (owner, dest): dest dupOf 1 via resolveDrainDest, GovernanceModule.lean:400',
    'gov8': 'M:Gov Op 8 (voter, dest): dest dupOf 2, GovernanceModule.lean:439',
    'inc0': 'N', 'inc1': 'N', 'inc2': 'N', 'inc3': 'N', 'inc4': 'N', 'inc5': 'N', 'inc7': 'N', 'inc8': 'N',
    'inc6': 'M:Incentives Op 6 (owner, dest): dest dupOf 2, IncentivesModule.lean:798',
    'match': 'N', 'oracle': 'N',
    'lim1': 'N', 'lim2': 'N', 'pamm2': 'N', 'amm2': 'N', 'amm3': 'N', 'amm4': 'N', 'ewma0': 'N', 'ewma1': 'N',
}
FAMILY = {
    'core*': ['core%d' % i for i in (0, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 22, 23, 24, 25)],
    'vlt*': ['vlt%d' % i for i in range(10)], 'ins*': ['ins%d' % i for i in range(6)],
    'rw*': ['rw%d' % i for i in range(5)], 'gov*': ['gov%d' % i for i in range(11)],
    'inc*': ['inc%d' % i for i in range(9)],
}

# per-row op overrides (regex on short name -> ops), checked before the group's ops
ROW_OPS = [
    (r'TypedCompanionStrengthened\.placeOrder_clears_triggered_flag', ['lim1']),
    (r'TypedCompanionStrengthened\.matcher_match_binds', ['pamm2']),
    (r'TypedCompanionStrengthened\.oracleAmm_match_enforces', ['amm2']),
    (r'TypedCompanionStrengthened\.ewmaOracle_init', ['ewma0']),
    (r'TypedTokenOwnerPin\.core_deposit_ownerPin', ['core6']),
    (r'TypedTokenOwnerPin\.core_depositInsurance', ['core8']),
    (r'TypedTokenOwnerPin\.core_withdrawInsurance', ['core9']),
    (r'TypedTokenOwnerPin\.core_depositBuffer', ['core24']),
    (r'TypedTokenOwnerPin\.core_withdrawBuffer', ['core25']),
    (r'TypedTokenOwnerPin\.core_withdraw_ownerPin', ['core7']),
    (r'TypedTokenOwnerPin\.core_claimReward', ['core21']),
    (r'TypedTokenOwnerPin\.core_liquidate', ['core12']),
    (r'TypedTokenOwnerPin\.(core_spl_transfer|checkDexVaultAndMint|InvocationOwnerPin|OwnerPin|initializedTokenAccount)', ['core6', 'core7', 'core8', 'core9', 'core21', 'core24', 'core25']),
    (r'TypedTokenOwnerPin\.reward_init', ['rw0']),
    (r'TypedTokenOwnerPin\.reward_startEpoch', ['rw1']),
    (r'TypedTokenOwnerPin\.reward_submitBid', ['rw2']),
    (r'TypedTokenOwnerPin\.reward_settleEpoch', ['rw3']),
    (r'TypedTokenOwnerPin\.reward_claimQuote', ['rw4']),
    (r'TypedTokenOwnerPin\.(companion_|percolatorVault_|core_and_companion)', ['vlt2', 'vlt3', 'vlt9', 'ins1', 'ins2', 'rw1', 'core6', 'core7', 'core8', 'core9', 'core21', 'core24', 'core25']),
    (r'TypedWinnerPayoutChain', ['core6', 'core11', 'core10', 'core7']),
    (r'(Op23|op23|oracleAmm|OracleAmm|TradeWithMatcher|matcher_reducing|dispatch_matcher)', ['core23']),
    (r'TypedCloseAccountExists|closeAccount_pres', ['core19']),
    (r'TypedGovUnlockStory', ['gov1', 'gov4', 'gov2']),
    (r'TypedIncClaim|incentives_genesis_sole', ['inc2', 'inc3']),
    (r'TypedRewardExitLiveness\.reward_resolved_submin|TypedRewardSettleAndTrace|settleEpoch_liveness', ['rw3']),
]

# ---------------------------------------------------------------- what proves an instance, per op
# D  = the op is a DSL declaration at the pin 81e160f: the instance proof comes from the declaration
#      (verify_prefix / Outcome, verify_cpi_state(_distinct), *_selfAuth_iff); no per-op proof.
# 37 = Core split / header-only op: Core adoption of DslPostStage + DslStageRunKit (aeyakovenko/lean-svm#128 items 37 / 38,
#      already at the pin 81e160f, lean-svm fbb20ea) under percolator-lean #270; no lean-svm dependency.
# H  = hand-written companion op (#271-#277): one per-op handler-level instance proof (allowed, per op,
#      never per row); free only after a port onto the DSL, and a port changes bytes = new program ids.
OP_SRC = {o: 'D' for o in ('core4', 'core5', 'core6', 'core8', 'core9', 'core14', 'core16', 'core19',
                            'core21', 'core22', 'core24', 'core25', 'gov5', 'gov10', 'vlt6', 'ins3', 'ins5')}
OP_SRC.update({o: '37' for o in ('core0', 'core2', 'core7', 'core10', 'core11', 'core12', 'core13', 'core17', 'core23')})
SRC_ISSUE = {'vlt': '#271', 'ins': '#272', 'rw': '#273', 'gov': '#274', 'inc': '#275', 'oracle': '#276', 'ewma': '#276',
             'match': '#277', 'lim': '#277', 'pamm': '#277', 'amm': '#277'}


HAND_OPS = set()


def op_key(o):
    m = re.match(r'([a-z]+)(\d*)', o)
    return (m.group(1), int(m.group(2) or 0))


def src_of(ops, gid):
    if not ops:
        return '-'
    mem = []
    for o in ops:
        mem.extend(FAMILY.get(o, [o]))
    tags = set()
    for o in mem:
        t = OP_SRC.get(o)
        if t == 'D':
            continue
        if t == '37':
            tags.add('Core adoption of DslPostStage (#270)')
            continue
        fam = re.match(r'[a-z]+', o).group(0)
        HAND_OPS.add(o)
        tags.add(f'hand-written op {SRC_ISSUE.get(fam, "?")}')
    if gid.startswith('B3.'):
        tags.add('needs aeyakovenko/lean-svm#COMPOSED (aeyakovenko/lean-svm#128 item 3)')
    if gid in ('B5.frame-buf', 'B5.frame-oracle', 'B5.ni', 'B1.core7-ni') or gid.startswith('B2.t22'):
        tags.add('pin bump (DslFootprintFrame, aeyakovenko/lean-svm#150)')
    return '; '.join(sorted(tags)) if tags else 'declared at pin'


OP_NAME = {
    'vlt0': 'Vault 0 InitVault', 'vlt1': 'Vault 1 SetVaultMatcher', 'vlt2': 'Vault 2 DepositVault',
    'vlt3': 'Vault 3 WithdrawVault', 'vlt4': 'Vault 4 TakeoverLiquidate', 'vlt5': 'Vault 5 RequestWithdraw',
    'vlt7': 'Vault 7 RequestVaultAmmExit', 'vlt8': 'Vault 8 CancelVaultAmmExit', 'vlt9': 'Vault 9 SettleMatured',
    'ins0': 'Insurance 0 InitPool', 'ins1': 'Insurance 1 Deposit', 'ins2': 'Insurance 2 Withdraw',
    'ins4': 'Insurance 4 RequestWithdraw',
    'rw0': 'Reward 0 InitReward', 'rw1': 'Reward 1 StartEpoch', 'rw2': 'Reward 2 SubmitBid',
    'rw3': 'Reward 3 SettleEpoch', 'rw4': 'Reward 4 ClaimQuote',
    'gov0': 'Gov 0 InitGovRealm', 'gov1': 'Gov 1 Lock', 'gov2': 'Gov 2 Unlock', 'gov3': 'Gov 3 CreateProposal',
    'gov4': 'Gov 4 CastVote', 'gov6': 'Gov 6 AllocVoteRecord', 'gov7': 'Gov 7 CloseVoteEscrow',
    'gov8': 'Gov 8 CloseVoteRecord', 'gov9': 'Gov 9 CloseProposal',
    'inc0': 'Incentives 0 InitWithGenesisTargets', 'inc1': 'Incentives 1 InitEpochPool', 'inc2': 'Incentives 2 SubmitReceipt',
    'inc3': 'Incentives 3 ClaimEpoch', 'inc4': 'Incentives 4 ApplyGov', 'inc5': 'Incentives 5 AllocRecord',
    'inc6': 'Incentives 6 CloseReceiptCheckpoint', 'inc7': 'Incentives 7 CloseAppliedProposal', 'inc8': 'Incentives 8 VetoPending',
    'lim1': 'LimitMatcher 1 PlaceOrder', 'lim2': 'LimitMatcher 2 FillOrders', 'pamm2': 'PropAMM matcher 2 Quote',
    'amm2': 'OracleAmm 2 Quote', 'amm3': 'OracleAmm 3 exit control', 'amm4': 'OracleAmm 4 exit control',
    'ewma0': 'EWMA oracle 0 Init', 'ewma1': 'EWMA oracle 1 Crank',
}
GENERIC = {'B1': '`ExitStepIff`', 'B2': '`ExitStepIff` / C13 at `tok := t22`', 'B3': '`ComposedStep` + `twoProg_trace` / `twoProg_liveness`',
           'B4': '`RiskGatedLegOp`', 'B5': '`OpOutcome` with a field footprint', 'B6': '`ProgramContract`'}
DEPENDS = {
    'B1': 'no open lean-svm issue (percolator-lean: #270 Core adoption of `DslPostStage`, the per-op proofs under #271 / #272 / #273, a lean-svm pin bump for `DslFootprintFrame`)',
    'B2': 'B1; no open lean-svm issue (a lean-svm pin bump for `token2022CpiIsolated`)',
    'B3': 'aeyakovenko/lean-svm#COMPOSED (aeyakovenko/lean-svm#128 item 3: the composed step + two-program trace / liveness), aeyakovenko/lean-svm#138; B1, B4, B5',
    'B4': 'aeyakovenko/lean-svm#COMPOSED for Op 23\'s matcher contract; #265 (health notion); #270 Core adoption of `DslPostStage`',
    'B5': 'no open lean-svm issue (#270 Core adoption of `DslPostStage`, a lean-svm pin bump for `DslFootprintFrame`); B4',
    'B6': 'aeyakovenko/lean-svm#127 (the 5 certified-ELF exceptions); the per-op proofs under #274 / #275 / #276 / #277',
}


def hand_ops_of(rops):
    mem = []
    for o in rops:
        mem.extend(FAMILY.get(o, [o]))
    return {o for o in mem if OP_SRC.get(o) is None and o in OP_NAME}


ASK0_BND = {  # #200 checklist items read as ≈BND (same content, only the tx-boundary premise added)
    'compiled_deposit_min_shares_floor': 'S01.e', 'insModule_deposit_fresh_receipt_requires_signer': 'S01.e',
    'compiled_pv_requestWithdraw_locks_timer_and_cap': 'S03.d', 'compiled_pv_cancelWithdraw_resets_start_slot': 'S03.d',
}
VAULT2 = {'core7', 'core9', 'core12', 'core21', 'core25', 'ins2', 'vlt3', 'vlt9', 'vlt4', 'rw1'}


# ---------------------------------------------------------------- groups (instantiations)
# gid: (batch, ops, instance)
GROUPS = {
    # B1: single-program exit step (PayoutIff / ExitStepIff), its liveness and ledger corollaries
    'B1.core7': ('B1', ['core7'], 'ExitStepIff Core Op 7 (eff := PDA-signed SPL vault→destTok, amount := ix amt; Enabled := owner ∈ sg ∧ 0 < amt ≤ capital ∧ B4 gate (IM after, open legs fresh)); flat case: gate trivial; `*_from_genesis` = composeLiveness [InitDex, InitPortfolio, Deposit (eff := user-signed SPL in), Op 7]; entrypoint-level rows add the B6 route conjunct'),
    'B1.core7-chain': ('B1', ['core7', 'core10', 'core16', 'core17', 'core23'], 'composeLiveness [stages from B5 (Op 10 / 16 / 17), B4 (Op 11 / 23)] ++ [ExitStepIff Core Op 7]; Genesis stage = InitDex/InitPortfolio/Deposit ExitStepIff (eff := user-signed SPL in)'),
    'B1.core7-ni': ('B1', ['core7', 'core*'], 'ExitStepIff Core Op 7 ∘ B5 footprint frame of every other op (others\' txs keep Enabled): composeLiveness with an external-step stage'),
    'B1.rw-claim': ('B1', ['rw4'], 'ExitStepIff Reward ClaimQuote (eff := PDA-signed SPL quoteVault→destTok, amount := pro-rata quote; Enabled := settled ∧ receipt live ∧ bids > 0) + receipt reap; `*_no_post` = the ¬Enabled arm; DB-trace liveness = composeLiveness to a settled epoch'),
    'B1.rw-settle': ('B1', ['rw3'], 'ExitStepIff Reward SettleEpoch (burnMode 0: eff := .transfer to the sink; burnMode 1 burns: one hand-written-dispatch instance proof, since SplMintBurnCall aeyakovenko/lean-svm#143 is closed under the 12-21 freeze)'),
    'B1.rw-ledger': ('B1', ['rw*'], 'ledger corollary: DslLedger chainTrace_preserves with L := quoteVault ≥ active + rollover + pending, Σ receipts = totalBids − claimed; per-op VC = the ExitStepIff exact effect'),
    'B1.rw-bid': ('B1', ['rw2'], 'ExitStepIff Reward SubmitBid (eff := user-signed SPL in; exact credit read-off)'),
    'B1.ins-queue': ('B1', ['ins0', 'ins3', 'ins4', 'ins5'], 'ExitStepIff Insurance Request(4) / Cancel(5) / Close(3) with eff := none (non-CPI Outcome), InitPool(0) binding read-off; receipt NI = key frame'),
    'B1.vlt-queue': ('B1', ['vlt5', 'vlt6'], 'ExitStepIff Vault Request(5) / Cancel(6) with eff := none (Outcome iff; exact receipt / totalPendingShares read-off)'),
    'B1.queue-chain': ('B1', ['ins4', 'ins5', 'vlt5', 'vlt6'], 'composeLiveness [Cancel, Request] of the eff := none ExitStepIff instances (cap growth = read-off of the two exact effects)'),
    'B1.queue-ledger': ('B1', ['vlt*'], 'ledger corollary: chainTrace_preserves with the receipt-sum ledger (Σ pending = totalPending) over the program\'s ops; per-op VC from ExitStepIff exact effects'),
    # B2: Token-2022 parameterization
    'B2.ownerpin': ('B2', ['core6', 'core7', 'core8', 'core9', 'core21', 'core24', 'core25'], 'ExitStepIff[tok] Enabled read-off: tok account owner = tokProg ∧ tokProg ∈ {splToken, splToken2022} (SplChainPreV1 / PayoutDynPre conjunct) for tok := classic or t22'),
    'B2.t22-step': ('B2', ['core*'], 'C13 ledger VC at tok := t22 (verifiedCpiEffect_spl2022_preserves_solvency / token2022_cpi_vault_solvency_step) per op, or footprint frame for ops without a vault CPI'),
    'B2.t22-trace': ('B2', ['core*'], 'CoreBucketVaultLedger[tok := t22] via DslLedger chainTrace_preserves (Genesis = InitDex at a T22 mint)'),
    'B2.helper': ('B2', [], 'helper of the old T22 trace proof; closes when B2.t22-step / t22-trace are instantiated (no separate restore)'),
    'B2.nv': ('B2', ['core0'], 'NV witness: Enabled[tok := t22] on the InitDex/thaw fixture, by decide + the B2 instance'),
    # B3: cross-program composition
    'B3.ins-wd': ('B3', ['ins2', 'core9', 'core25'], 'ComposedStep (caller := Insurance Op 2, callee := Core Op 9 (kind 0) / Op 25 (kind 1) contract = B1 PayoutIff instance): ok ↔ Enabled_ins ∧ Enabled_core(after writes); post = commit_core ∘ commit_ins; share burn, payout = insWithdrawPayout, minPayout gate (`legacy9` = the ix-length arm, #266)'),
    'B3.ins-dep': ('B3', ['ins1', 'core8', 'core24'], 'ComposedStep (caller := Insurance Op 1, callee := Core Op 8 / 24 deposit contract): exact share mint read-off (minted = ⌊amt·S/(I+F)⌋) + min-shares floor'),
    'B3.ins-chain': ('B3', ['ins1', 'ins2', 'ins4', 'core9', 'core25', 'core10', 'core12', 'core16'], 'TwoProgLiveness: composeLiveness over TwoProgStep [Request(4) (B1), slot advance, Core cranks (B5), ComposedStep Withdraw] (delayedExitLiveness with a two-program Step)'),
    'B3.ins-trace': ('B3', ['ins*', 'core*'], 'TwoProgTrace: linked_callee_joint_trace_preserves with JointInv := pool share ledger ∧ pool cash = Core market insurance/buffer (MktInsStepLaw); CoreStep VCs from Core Audit, ModStep from ComposedStep'),
    'B3.vlt-wd': ('B3', ['vlt3', 'vlt9', 'core7'], 'ComposedStep (caller := Vault Op 3 / Op 9, callee := Core Op 7 contract = B1 ExitStepIff Core 7): pay = exitCapPayout / pro-rata, ≤ ⌊burn·equity/S⌋ read-off'),
    'B3.vlt-dep': ('B3', ['vlt2', 'core6'], 'ComposedStep (caller := Vault Op 2, callee := Core Op 6 deposit contract): minted ≤ amt·S/NAV (no dilution) read-off; spot-aligned gate = Enabled conjunct'),
    'B3.vlt-chain': ('B3', ['vlt5', 'vlt3', 'vlt9', 'core7', 'core10'], 'TwoProgLiveness: composeLiveness [Vault Request (B1), slot advance, Core Op 10 crank (B5), ComposedStep Vault Op 3 / 9]'),
    'B3.vlt-amm': ('B3', ['vlt7', 'vlt8', 'amm3', 'amm4'], 'ComposedStep (caller := Vault Op 7 / 8 AMM exit, callee := OracleAmm matcher Op 3 / 4 exit-control contract (B6)): 5-account isolation guard ↔ Enabled, genuine-shortfall trigger, reduce-only mode read-off'),
    'B3.vlt-takeover': ('B3', ['vlt4', 'core12', 'core6'], 'ComposedStep (caller := Vault takeover, callee := Core Op 12 mode 1 contract (B4)): world-inv preservation = TwoProgTrace step'),
    'B3.vlt-trace': ('B3', ['vlt*', 'core*'], 'TwoProgTrace: joint vault ledger (Σ receipts = totalShares, pending sums) ∧ others\' receipts framed (NI) over Vault ∪ Core ∪ external steps'),
    'B3.rw-core': ('B3', ['rw1', 'rw4', 'core21'], 'ComposedStep (caller := Reward Start / Claim, callee := Core Op 21 claimReward contract = B1 PayoutIff instance)'),
    # B4: leg-loop risk ops
    'B4.trade-im': ('B4', ['core11'], 'RiskGatedLegOp Op 11 (modes 0–4) / Op 23, backward half: ok → ∀ side ∈ {taker, maker}, IM(post) ∨ strictlyReduces(leg)'),
    'B4.reduce-fwd': ('B4', ['core11'], 'RiskGatedLegOp forward half: owner-signed ∧ fresh mark ∧ strictlyReduces ⇒ ok, exact leg −q and capital ± realized PnL (Op 23: under the named matcher quote contract)'),
    'B4.lp-regime': ('B4', ['core23'], 'RiskGatedLegOp Op 23 forward half on the LP side (open / grow / flip): IM(post) ⇒ ok, exact both-side legs'),
    'B4.liq-gate': ('B4', ['core12'], 'RiskGatedLegOp Op 12 backward half: ok → victim legs fresh ∧ ¬healthy(pre) at those marks (health := portfolio or per-leg per #265); second partial after a healthy remainder = the ¬Gate arm'),
    'B4.liq-fwd': ('B4', ['core12'], 'RiskGatedLegOp Op 12 forward half: fresh ∧ ¬healthy(pre) ⇒ ok (mode 0 permissionless, mode 1 with takeover), exact post'),
    'B4.liq-exact': ('B4', ['core12'], 'RiskGatedLegOp Op 12 exact-effect read-off: fee = min(maxFee, avail), qty moved, remainder healthy, mode 0 fee 0; same-slot `SlotLiqSeq.totalFee_*` = chainTrace sums of the per-step fee'),
    'B4.rules': ('B4', ['core11'], 'RiskGatedLegOp exact-effect read-off (spread clamp, matcher limit / side / fill binding, side-pay, ADL guard, settle-offers loop step)'),
    'B4.helper': ('B4', [], 'helper of an old Op 11 / 12 / 23 proof; closes with the consumer row\'s instance'),
    # B5: frames + exact effects of the other Core ops + crank forward
    'B5.frame-buf': ('B5', ['core*'], 'FootprintFrame (field-level): buffer / cumBadDebtPaid ∉ fieldFootprint(op) for every op except the bankrupt arms of Ops 10 / 12 / 13'),
    'B5.charge': ('B5', ['core10', 'core12', 'core13'], 'ExactEffect read-off on the bankrupt arm: charge = min(shortfall, buffer), uncovered = shortfall − charge, cumBadDebtPaid += charge'),
    'B5.trace-buf': ('B5', ['core*'], 'ledger corollary: chainTrace_preserves with Σ charges + Σ uncovered = Σ shortfalls (per-op VC = frame-buf or charge)'),
    'B5.frame-oracle': ('B5', ['core*'], 'FootprintFrame (field-level): markPrice / lastOracleSlot / premiumEwma / funding index ∉ fieldFootprint(op) for op ≠ 4'),
    'B5.ni': ('B5', ['core*'], 'FootprintFrame (key-level): every op not signed by the owner leaves a flat non-delegated portfolio unchanged (nonTarget_unchanged / commitTx_unchanged_of_not_writable)'),
    'B5.crank': ('B5', ['core10', 'core13', 'core17'], 'OpOutcome iff (VerifiedHandler / BranchHandlerN / ForLegs) of the permissionless crank: Enabled ⇒ ok with exact effect, plus key frame'),
    'B5.winddown-chain': ('B5', ['core10', 'core13', 'core14', 'core16', 'core17'], 'composeLiveness / composeLivenessN over B5.crank stages (drain → resolve → claim), sums = read-off of exact effects'),
    'B5.resolve': ('B5', ['core16', 'core17'], 'OpOutcome read-off of Op 16 / 17 exact effect: resolvedNum ≤ totalPosPnl, pay = resolvedPayoutNat, insFronted = 0'),
    'B5.debt-trace': ('B5', ['core*'], 'ledger corollary: chainTrace_preserves with the market debt ledger (fronted ≤ uncovered debt) from Genesis'),
    'B5.rules': ('B5', ['core*'], 'OpOutcome exact-effect read-off of a non-loop op (Op 4 funding / snap, ADL mode guard) or the C13 / C14 ledger corollary'),
    'B5.helper': ('B5', [], 'helper of an old frame / charge proof (kernel-level frame or event extraction); closes with the consumer row\'s instance'),
    # B6: governance / incentives / matchers / oracles / certified layer
    'B6.gov': ('B6', ['gov*'], 'ProgramContract Governance: per-op Outcome + KeyedLedger (escrow ≤ SPL vault) ⇒ chainTrace_preserves / owner-only frame / composeLiveness [Lock, Vote, wait, Unlock]'),
    'B6.inc': ('B6', ['inc*'], 'ProgramContract Incentives: per-op Outcome + mint-supply ledger ⇒ cap trace, cross-user frame, composeLiveness [Submit, Claim]'),
    'B6.match': ('B6', ['lim2'], 'ProgramContract Matchers: per-op Outcome read-off (non-CPI quote / fill / order handlers): exact return data and order-slot effect'),
    'B6.route': ('B6', [], 'ProgramContract route conjunct: entry(op) = handler(op) for every assigned opcode (lean-svm DslGenericEntry dispatch table), so every per-op instance lifts from handler to entrypoint'),
    'B6.oracle': ('B6', ['ewma1'], 'ProgramContract Oracles (EWMA / adapter): per-op Outcome read-off of the crank / init exact effect and its Core Op 4 CPI builder'),
    # exceptions (kept in their batch file, exception column set)
    'X.cert': (None, [], 'EXCEPTION: certified-ELF statement (CertifiedMachineOutcome / entrypoint over the certified machine); needs the aeyakovenko/lean-svm#127 certificate layer, not a DSL generic'),
}

# ---------------------------------------------------------------- rules: (regex on short name, gid)
# short name = old_name without "Percolator.Verify." ; first match wins.
RULES = [
    # --- exceptions first
    (r'^TypedCertified', 'X.cert'),
    (r'TypedEntrypointDispatch\.core_entrypoint_exit_exists', 'B1.core7'),
    (r'TypedEntrypointDispatch\.core_entrypoint_noninterference', 'B5.ni'),
    (r'TypedEntrypointDispatch\.entry_opcode_iff', 'B6.route'),
    # --- S12 token-2022
    (r'TypedTokenOwnerPin\.(core_|companion_|reward_|percolatorVault_|checkDexVaultAndMint_|initializedTokenAccount_owner|InvocationOwnerPin|OwnerPin)', 'B2.ownerpin'),
    (r'TypedToken2022Chain\.token2022_trace_preserves_globalInv', 'B2.t22-trace'),
    (r'TypedToken2022Chain\.token2022_\w+_preserves_globalInv', 'B2.t22-step'),
    (r'TypedToken2022Chain\.NonVacuity', 'B2.nv'),
    (r'TypedToken2022Chain\.', 'B2.helper'),
    # --- S06 buffer provenance
    (r'TypedBufferShortfallAccounting\.(CounterTrade\.(owned_|qf_cond|op23_setup|FinancialEffect|financial_stack|core_top|netted_top|md_dispatch|trade_md|settleDelta)|CounterLiquidation\.(adl_step|prop_step|mode0_effect|mode1_effect)|CompiledBufferStep\.|CompiledBufferTrace\.(counterTrace|provenance)|liq_prefix_state_with_mode|chargeEffect_zero|transaction_settlement_origin)', 'B5.helper'),
    (r'TypedBufferShortfallAccounting\.(buffer_shortfall_trace_conservation|counterTrace_modular|counter_certificate_trace_conservation|event_trace_|exhausted_buffer_counterexample|waterfall_shortfall_toNat|compiled_order_witness|cross_bankruptcy_sibling_lockedMm_isolated_and_order_witness)', 'B5.trace-buf'),
    (r'TypedBufferShortfallAccounting\.(\w+\.)?(compiled_liquidation_charge_effect|compiled_clearDeadLeg_charge_effect|clearDeadLeg_charge_effect|compiled_writeOff_counter|compiled_bankruptcy_|compiled_firewall_counter|compiled_settle_charge_effect|compiled_settle_counter_certificate)', 'B5.charge'),
    (r'TypedBufferShortfallAccounting\.', 'B5.frame-buf'),
    # --- S11 / oracle frame
    (r'TypedOracleTradeIdK\.|TypedOracleFieldFrameFinal\.dispatchFrame', 'B5.frame-oracle'),
    # --- S16 vault request via entrypoint
    (r'TypedEntrypointDispatch\.vault_request_delayed_exists', 'B1.vlt-queue'),
    (r'TypedEntrypointDispatch\.vault_withdraw_delayed_exists', 'B3.vlt-chain'),
    # --- S04 / S05 / S07 risk ops
    (r'TypedTradeWire1\.', 'B4.helper'),
    (r'TypedMode4BothIm|TypedTradeWire3\.handleTradeWithMatcher_h2b_im_enforced|TypedMode4FlipWitness', 'B4.trade-im'),
    (r'TypedTradeWire3\.', 'B4.helper'),
    (r'TypedOp23LpGrow|issue157', 'B4.lp-regime'),
    (r'TypedOp23|TypedReduceOnly', 'B4.reduce-fwd'),
    (r'TypedLiqNoLoop|TypedLiqCrossNoLoop|TypedLiqSameMktNoLoop|TypedLiqSameMktWitness|TypedLiqLiveWitness|TypedLiqPartialRem', 'B4.liq-gate'),
    (r'TypedLiqMultiLeg|TypedLiquidationExists|TypedLiqLiveSelected|TypedLiqSelected|TypedLiqForwardHelpers|TypedOpenStepLiqTx', 'B4.liq-fwd'),
    (r'TypedLiq', 'B4.liq-exact'),
    (r'TypedCoreExactRules\.(handleLiquidate_trigger_and_exact_fee|op12_anti_selective_sibling_fresh)', 'B4.liq-gate'),
    (r'TypedCoreExactRules\.handleLiquidate_active_preserves_adl', 'B4.liq-exact'),
    (r'TypedCoreExactRules\.(handleUpdateOracle_funding_and_snap)', 'B5.rules'),
    (r'TypedCoreExactRules\.', 'B4.rules'),
    (r'TypedPnlSolvent\.liquidation_dust_snap', 'B4.liq-exact'),
    (r'TypedMarketSumsTrace|TypedPnlSolvent\.', 'B5.rules'),
    # --- S08 winner payout
    (r'TypedWinnerFrontedMultiLegOp23|TypedWinnerFrontedMultiLegOp23Core', 'B4.reduce-fwd'),
    (r'TypedWinnerFronted\w*\.(fOwnerW_onCurve)', 'B1.core7-chain'),
    (r'TypedWinnerFrontedMultiLegSetup', 'B1.core7'),
    (r'TypedWinner|TypedLiveWinnerSeq', 'B1.core7-chain'),
    (r'TypedLiveRefresh', 'B5.crank'),
    (r'TypedResolveDebtTrace\.genesis_resolve_insLp_queued_payout_loss_bound', 'B3.ins-trace'),
    (r'TypedResolveDebtTrace|TypedResolveFrontedDebt\.(frontedDebtInv_trace|compiled_settleAndRefreshLeg_preserves_debt)|TypedResolveWinnerHaircut\.genesis_', 'B5.debt-trace'),
    (r'TypedResolveFrontedDebt|TypedResolveWinner', 'B5.resolve'),
    # --- S09 wind-down
    (r'TypedOutageExit\.(constructive_|op7_)|TypedMultiMarketOutageExit\.(multiMarket_withdraw|op7_)|TypedGeneralLiveness\.op7_', 'B1.core7'),
    (r'TypedOutageExit|TypedWindDownClearClaim|TypedWindDownComplete\.(winddown_|claim_step)|TypedWindDownGenesisFull|TypedWindDownLosingComplete|TypedWindDownMulti|TypedWindDownReachablePlan|TypedWindDownFlatClaimantWitness|TypedWindDownLosingLeg\.probe_and_clear', 'B5.winddown-chain'),
    (r'TypedClearDeadLegFresh|TypedCloseAccountExists|TypedGeneralLiveness|TypedMultiMarketOutageExit|TypedWindDownAndLiveness|TypedWindDownLosingLeg', 'B5.crank'),
    # --- S10
    (r'TypedCoreNiTrade|TypedCoreNoninterference|TypedCoreUnconditionalExit|TypedMultiDexIsolation|TypedOpenOwnerScopedHistory', 'B5.ni'),
    (r'TypedCoreOwnerScopedNi', 'B1.core7-ni'),
    (r'TypedOpenOwnerScopedNi\.oracle_funding_and_snap_rule', 'B5.rules'),
    (r'TypedSimpleWire\.closeAccount_pres', 'B5.crank'),
    (r'TypedGenesisNonFlatExits\.ins_', 'B3.ins-chain'),
    (r'TypedMultiDexUnscopedExit\.multiDex_portfolio_le_vault', 'B5.rules'),
    (r'TypedMigrationBounty\.bounty_ins', 'B3.ins-trace'),
    (r'TypedMigrationBounty\.bounty_pv', 'B3.vlt-trace'),
    (r'TypedFrozenAndGenesis\.compiled_initPool', 'B1.ins-queue'),
    (r'TypedCoreCpiDischarge|TypedGenesisFlatExit|TypedGenesisNonFlatExits\.op7|TypedMultiDexUnscopedExit|TypedWithdrawOpenMultiLeg', 'B1.core7'),
    # --- S13 / S15
    (r'TypedGov', 'B6.gov'),
    (r'TypedInc', 'B6.inc'),
    (r'TypedCompanionStrengthened\.ewma', 'B6.oracle'),
    (r'TypedCompanionStrengthened\.', 'B6.match'),
    # --- S14 reward
    (r'TypedRewardOpen|TypedRewardDbOp1Tail', 'B3.rw-core'),
    (r'TypedRewardAccountDbOpPres\.verifiedRewardDbTrace_preserves_inv|TypedRewardExitLiveness\.reward_(claims_solvent|epoch_conserved)|TypedRewardDbOp4Dust', 'B1.rw-ledger'),
    (r'TypedRewardFullTrace\.compiled_bid', 'B1.rw-bid'),
    (r'settleEpoch|SettleEpoch|TypedRewardExitLiveness\.reward_resolved_submin', 'B1.rw-settle'),
    (r'TypedReward', 'B1.rw-claim'),
    # --- S99
    (r'TypedCancelRequeue', 'B1.queue-chain'),
    # --- S01 / S02 / untagged insurance & pools
    (r'TypedInsResolvedExitCommitReadback|TypedCorePoolHistoryProjection\.authenticCpi_f13', 'B3.ins-wd'),
    (r'TypedInsResolvedExitWitnessSteps3[ab]|TypedInsResolvedExitWitnessStepsB', 'B5.crank'),
    (r'TypedInsResolvedExitWitnessStepsA\.stage2a_core_deposit_insurance', 'B3.ins-dep'),
    (r'TypedInsResolvedExitWitness(Dep|StepsA)', 'B3.ins-dep'),
    (r'TypedInsResolvedExit|TypedInsDelayedExitEndToEnd|TypedInsDelayedExitGenesis|TypedInsCancelRequeueExit|TypedBufDelayedExitEndToEnd\.buf_delayed|TypedBufDelayedExitGenesis|TypedBufDelayedExitWitness|TypedBufDelayedExitWdEnd', 'B3.ins-chain'),
    (r'TypedInsRequestCloseExists|TypedShareLedgerOps\.(ins_cancel_effect|ins_dispatch_cancel_run)|TypedWithdrawQueueNi\.insRequest_receipt_ni', 'B1.ins-queue'),
    (r'TypedShareLedgerOps\.ins_init_ledger|TypedShareLedgerInsWithdraw|TypedInsNoDilution|TypedAgavePoolHistory|TypedAuthenticInterleavedPoolHistory|TypedCorePoolHistoryProjection|TypedCorePoolNavComplete\.compiled_core_and_pool_trace_nav|TypedBufferNavAndBounty|TypedBufferExitLiveness|TypedCoreLiveOpsDischarge|TypedInsDelayedExitMath|TypedBufDelayedExitEndToEnd\.compiled_ins_buf_queue|TypedSameSlotPool|TypedCoreInsBufLink|TypedModuleMathAndIns\.insModule_deposit_withdraw_share_conserved|TypedWithdrawQueueNi\.protected_payout|TypedWithdrawQueueNiAgave', 'B3.ins-trace'),
    (r'TypedInsSlippageAndNoSat|TypedBufferMintExact|TypedCorePoolNavComplete\.compiled_bufferDeposit_fair|TypedModuleMathAndIns\.(first_ins_deposit|insModule_deposit_fresh|insModule_deposit_share_mint|insModule_late_depositor)', 'B3.ins-dep'),
    (r'TypedInsWithdraw|TypedCorePoolNavComplete\.compiled_(insurance|buffer)_withdraw|TypedModuleMathAndIns\.insModule_withdraw|TypedBufDelayedExitWdCore|TypedSameSlotPoolInsWithdraw', 'B3.ins-wd'),
    # --- S03 / untagged vault
    (r'TypedVaultLpTakeover|TypedVaultLpStepProof\.vault_takeover', 'B3.vlt-takeover'),
    (r'TypedVaultAmmExit\.vault_totalPendingShares_conserved|TypedVaultAmmExit\.vault_pending_deltas_compiled|TypedVaultAuditSpecs\.handleWithdrawVault_totalPendingShares|TypedShareLedgerVault', 'B1.queue-ledger'),
    (r'TypedVaultAmmExit|TypedVaultAuditSpecs\.op[78]_', 'B3.vlt-amm'),
    (r'TypedVaultAmmRewards\.compiled_pv_(cancelWithdraw|requestWithdraw)|TypedVaultWithdrawFull\.handleRequestWithdrawVault', 'B1.vlt-queue'),
    (r'TypedVaultLpHistory|TypedVaultLpNonVacuity|TypedVaultLpRequestWitness|TypedVaultLpCompiledWitness|TypedVaultLpStepProof|TypedVaultQueueNiTrace|TypedDustRouting|TypedVaultAmmRewards\.vault_bounty', 'B3.vlt-trace'),
    (r'TypedVaultQueueStory|TypedVaultOpenTrailGeneral|TypedVaultOpenDelayedDischarge\.vault_delayed_request|TypedVaultWithdrawFull\.vault_delayed_request|TypedVaultDelayedFlat|TypedVaultWithdrawFull\.handleWithdrawVault_delayed_exists|TypedVaultCpiDischarge\.(vault_withdraw_dispatch_end_to_end|handleWithdrawVault_end_to_end)', 'B3.vlt-chain'),
    (r'TypedVaultDeposit|TypedVaultSpotAlignedSufficiency\.pvCheckDeposit|TypedVaultAmmRewards\.(compiled_pvDepositPairAligned|compiled_pv_deposit|handleDepositVault)', 'B3.vlt-dep'),
    (r'TypedCompanionSuite\.percolatorVault_deposit_withdraw_nav_bounds', 'B3.vlt-dep'),
    (r'TypedVault|TypedVaultLpNavMath', 'B3.vlt-wd'),
]

NV_RE = re.compile(r'witness|concrete|nonvacuous|NonVacuity|instantiation|_exec$|gRunMode4Entry|fixture|test92|onCurve|counterexample|q6_accepts|q7_rejects|stage\d|headline|order_witness|wStart', re.I)
CHAIN_RE = re.compile(r'end_to_end|endToEnd|_chain|liveness|story|sequence|composed|cross_tx|from_genesis|request_and|drain_|exit_claim|full_lifecycle|_seq$|claim_to_withdraw|two_portfolio|lock_vote|requeue|_then_|dispatch_general|delayed_of_core|clear_sequence|claimants', re.I)
TRACE_RE = re.compile(r'trace|Trace|history|History|ledger|Ledger|conserv|solvent|_inv$|preserves_inv|preserves_world|globalInv|fullInv|nav_|_nav$|NoDilutionTrace|projects|establishes|summary|modular|sum_bound|cumCharged|immutable|_ni$|_ni_|noninterference|non_interference', re.I)
FWD_RE = re.compile(r'_exists|constructive|succeeds|admits|_ok$|_live$|_entry_exists|enables_|readback|probe|claim_step|_step$|_commit_step|both_sides|stale_sibling|_spec$', re.I)
FRAME_RE = re.compile(r'frame|preserves_flat|never_charge|immune|isolation|preserves_world|_kept|counter_fields|owner_only|frozen|dmp_frozen', re.I)
REJECT_RE = re.compile(r'no_post|rejects|_errors|cannot|incompatible|obstruction', re.I)
HELPER_RE = re.compile(r'payContractTrail|open_wd_dispatch_to_pre_cpi|authenticCpi_f13|commitTx_withdraw_spl_(pay_lift|vault_debit)|feeBlock_frame_and_room|verifyLeg_mode0_allows_stale_gen|_dispatch_cancel_run|withdrawSafety_of_spot_aligned|flat_withdraw_safety|handleWithdrawVault_flat_trailing_exists|pvCheckDepositSpotAligned_exists|settleAndRefreshLeg_exists|liqPostFresh_split|settleMatcherOffersLoop_leg_step|claimTail_zero_succeeds|startEpochTail_tight|vault_pending_deltas_compiled|NonVacuity\.preparation_runtime|linked_core_op7_trail_exists')

MATH_FREE = re.compile(r'SvmState|Chain|Ptr|input|AccountView|TxAccMeta|dispatch|commitTx|serialize|TypedWorld|AccountDb|ChainAcct|Bundle|ix\b')


OPEN, CLOSE = '([{⟨', ')]}⟩'


def split_statement(stmt):
    """(binders, premises, conclusion) of `theorem name binders : premises → … → conclusion`,
    splitting only at bracket depth 0."""
    depth, i, n = 0, 0, len(stmt)
    # skip "theorem <name>"
    m = re.match(r'\s*(theorem|lemma|def|abbrev)\s+\S+', stmt)
    i = m.end() if m else 0
    colon = None
    for k in range(i, n):
        ch = stmt[k]
        if ch in OPEN:
            depth += 1
        elif ch in CLOSE:
            depth -= 1
        elif ch == ':' and depth == 0 and stmt[k + 1:k + 2] != '=':
            colon = k
            break
    if colon is None:
        return stmt, '', ''
    binders, typ = stmt[i:colon], stmt[colon + 1:]
    depth, arrows = 0, []
    for k, ch in enumerate(typ):
        if ch in OPEN:
            depth += 1
        elif ch in CLOSE:
            depth -= 1
        elif ch == '→' and depth == 0:
            arrows.append(k)
    if arrows:
        return binders, typ[:arrows[-1]], typ[arrows[-1] + 1:]
    return binders, '', typ


def depth0_index(text, pat):
    depth = 0
    for k, ch in enumerate(text):
        if ch in OPEN:
            depth += 1
        elif ch in CLOSE:
            depth -= 1
        elif depth == 0 and text.startswith(pat, k):
            return k
    return -1


def direction(stmt):
    """forward if the statement type has a depth-0 ∃ (its body runs to the end, so any later → is
    inside it); reject if that ∃ is negated or the conclusion is an .err; backward if a binder or
    premise assumes a successful run (= .ok / = (0, …)); trace if a binder is a trace / sequence."""
    binders, prem, concl = split_statement(stmt)
    typ = prem + ('→' if prem else '') + concl
    e = depth0_index(typ, '∃')
    hyp_ok = re.search(r'=\s*\.ok\b|=\s*\(0,|\.ok \(\)', binders + (typ[:e] if e >= 0 else prem))
    if e >= 0:
        body = typ[e:]
        if re.search(r'¬\s*$', typ[:e]) or (re.search(r'\.err\b', body) and not re.search(r'\.ok\b', body)):
            return 'reject'
        # forward = the conclusion asserts a successful run / reachable trace that was not assumed
        runs = re.search(r'=\s*\.ok\b|=\s*\(0,|\bAT\b|Reach\w*|\w*Trace\b|\bStp\w*|\bSteps\w*', body)
        # the codebase's naming convention marks forward theorems (`_exists`, `_constructive`, …);
        # it breaks the tie when the run is also assumed (e.g. a matcher quote run as hypothesis)
        nm = stmt.split(':')[0].split()[1] if len(stmt.split()) > 1 else ''
        named_fwd = re.search(r'exists|constructive|admits|complete|succeeds|_ok$|liveness|selected|forward|_step$|both_sides|_seq$|_sequence|claim|drain|probe|cap_growth', nm, re.I) or CHAIN_RE.search(nm)
        top_run = r'(dispatch|handle\w+|entrypoint|Entry)\b[^∧]*?=\s*(\.ok|\(0,)'
        top_fwd = re.search(top_run, body) and not re.search(top_run, binders + typ[:e])
        if runs and (not hyp_ok or named_fwd or top_fwd):
            return 'forward'
        if hyp_ok:
            return 'backward'   # ∃ only reads back post-state accounts of an assumed run
    if re.search(r'=\s*\.err\b|\.err\s', concl):
        return 'reject'
    if re.search(r'\((seq|tr|trace|h|tail|reach)\s*:\s*[A-Za-z.]*(Trace|Seq|Reach)\b', binders) or re.search(r'Trace\s|SlotLiqSeq|PoolSlotTrace', binders):
        return 'trace'
    if re.search(r'=\s*\.ok\b|=\s*\(0,|\.ok \(\)|\(step :|\bStep\b', binders + prem):
        return 'backward'
    if '↔' in concl:
        return 'step-iff'
    return None


# hand-resolved residue of the direction split (read from ledger.tsv stmt)
SHAPE_OVERRIDE = {
    'TypedInsWithdrawExists.handleWithdrawK_exists': 'forward',          # WdConcl packages ∃ post, .ok
    'TypedLiqSelected.liquidate_selected': 'forward',                    # Progress = the selected leg's liquidation run succeeds
    'TypedLiqLiveSelected.liquidate_selected_live': 'forward',
    'TypedBufDelayedExitWdEnd.bufWd_endToEnd': 'chain',                  # request → wait → withdraw, linked Core CPI
    'TypedBufDelayedExitWdCore.bufWd_coreCpi': 'helper',                 # discharges the Core CPI premises of bufWd_endToEnd
    'TypedSameSlotPoolInsWithdraw.ins_dispatch_step': 'backward',        # one committed step: timing / ledger / rights
    'TypedVaultAmmRewards.vault_bounty_not_claimable': 'backward',       # type_of% bundle of backward pv specs
    'TypedSimpleWire.closeAccount_pres': 'backward',                     # HandlerPres: every successful Op 19 run preserves w.Inv
    'TypedTokenOwnerPin.InvocationOwnerPin.classic': 'backward',
    'TypedTokenOwnerPin.OwnerPin.classic': 'backward',
    'TypedPnlSolvent.typed_chain_bounty_not_claimable_maxFront5000': 'trace',   # under the chain invariant TypedMktPnlSolventInv
    'TypedBufferNavAndBounty.typed_chain_bounty_not_claimable_unconditional': 'trace',
    'TypedLiveWinnerSeq.permissionless_live_realize_flat_winner_exact_seq': 'chain',   # ∃ cFinal reached by permissionless Op 10 settles
    'TypedFrozenAndGenesis.compiled_initPool_binds_cooldown_seed': 'backward',       # Op 0 binding read-off
    'TypedInsResolvedExitCommitReadback.commitTx_withdraw_spl_settlement': 'helper', # commit readback of an assumed run
    'TypedVaultLpHistory.vault_lp_delta_no_unpinned_matcher_fill': 'backward',       # classifies every Core step's vault-portfolio delta
    'TypedLiqMode1Chain.undercollateralized_portfolio_admits_liquidation': 'forward',
    'TypedVaultAmmExit.vault_amm_exit_enables_lp_withdraw': 'forward',              # tail ∃ … = .ok: the exit gate passes
    'TypedTokenOwnerPin.companion_linkedCore_ownerPin': 'backward',                 # owner pins are safety facts of a run
    'TypedTokenOwnerPin.core_claimReward_ownerPin': 'backward',
    'TypedTokenOwnerPin.reward_claimQuote_ownerPin': 'backward',
}


def shape_of(gid, short, stmt):
    last = short.split('.')[-1]
    if short in SHAPE_OVERRIDE:
        return SHAPE_OVERRIDE[short]
    if gid.endswith('.helper') or HELPER_RE.search(short):
        return 'helper'
    if NV_RE.search(last) or re.search(r'pv_coreFacts|fixture|wStart_exec|genesis_step|genesis_inv', short):
        return 'nv-witness'
    if not MATH_FREE.search(stmt):
        return 'math'
    d = direction(stmt)
    if d == 'reject' or (d is None and REJECT_RE.search(last)):
        return 'reject'
    if d == 'forward' and re.search(r'trace_projects|projects_to|establishes', last):
        return 'trace'
    if d == 'forward':
        return 'chain' if CHAIN_RE.search(last) else 'forward'
    if d == 'trace':
        return 'trace'
    if TRACE_RE.search(last):
        return 'trace'
    if FRAME_RE.search(last):
        return 'frame'
    if d == 'backward':
        return 'backward'
    if d == 'step-iff':
        return 'step-iff'
    return 'unclassified'


COROLLARY = {
    'step-iff': 'the generic iff itself at these parameters',
    'forward': 'mpr of the generic iff (Enabled(pre) holds ⇒ ok) + exact commit',
    'backward': 'mp of the generic iff (ok ⇒ Enabled(pre)) and/or the exact-commit read-off',
    'frame': 'footprint frame conjunct of the generic',
    'trace': 'ledger / trace corollary (chainTrace_preserves / linked_callee_joint_trace_preserves) with per-op VCs = the generic instances',
    'chain': 'liveness corollary (composeLiveness / delayedExitLiveness) whose stages are generic instances',
    'nv-witness': 'NV: decide Enabled on the existing fixture, then the generic instance',
    'math': 'program-formula arithmetic used by a read-off (kept as a Math lemma over the Impl formula; no SVM content)',
    'reject': 'the generic iff\'s ¬Enabled ⇒ ¬ok arm (exact rollback) at these parameters',
    'unclassified': 'UNCLASSIFIED (hand-check)',
    'helper': 'internal step of the old proof; closes with its consumer row (no separate restore)',
}


def load():
    stmts = {}
    for l in open(os.path.join(PL, 'ledger.tsv')):
        if l.startswith('#') or l.startswith('name\t'):
            continue
        p = l.rstrip('\n').split('\t')
        stmts[p[0]] = re.sub(r'\s+', ' ', p[6])
    rows = []
    for l in open(os.path.join(PL, 'replacements.tsv')):
        if l.startswith('#') or l.startswith('old_name\t'):
            continue
        p = l.rstrip('\n').split('\t')
        if len(p) < 6 or p[2] != 'WEAKER':
            continue
        m = re.search(r'story (S\d+)', p[5])
        rows.append((p[0], m.group(1) if m else '-', p[1], stmts.get(p[0], '')))
    return rows


def dup_of(ops):
    if not ops:
        return '-'
    mem = []
    for o in ops:
        mem.extend(FAMILY.get(o, [o]))
    must = sorted({OP_DUP[o][2:] for o in mem if OP_DUP[o].startswith('M:')})
    if must:
        return 'must-cover: ' + ' | '.join(must)
    if any(OP_DUP[o] == 'T' for o in mem):
        return 'neutral (trail-skip: state over StrictInput.Prefix n, not LocalTxSetup)'
    return 'neutral'


BATCH_HAND = defaultdict(set)


def main():
    rows = load()
    assert len(rows) == 529, len(rows)
    out = defaultdict(list)
    seen = set()
    for full, story, new, stmt in rows:
        short = full.replace('Percolator.Verify.', '')
        gid = None
        for rx, g in RULES:
            if re.search(rx, short):
                gid = g
                break
        if gid is None:
            sys.exit('unmatched: ' + full)
        batch, ops, inst = GROUPS[gid]
        exc = ''
        if gid.startswith('X.'):
            exc = inst
            batch = {'X.cert': 'B6'}[gid]
        if full in seen:
            sys.exit('duplicate: ' + full)
        seen.add(full)
        shp = shape_of(gid, short, stmt)
        rops = ops
        for rx, o in ROW_OPS:
            if re.search(rx, short):
                rops = o
                break
        dup = '-' if shp in ('math', 'helper') or not rops else dup_of(rops)
        src = '-' if shp in ('math', 'helper') or exc else src_of(rops, gid)
        notes = []
        last = short.split('.')[-1]
        if last in ASK0_BND:
            notes.append(f'≈BND ({ASK0_BND[last]}): flips to restored once the premise is restated per op')
        mem = set()
        for o in rops:
            mem.update(FAMILY.get(o, [o]))
        if dup != '-' and mem & VAULT2:
            notes.append('CPI [vault, mint, dst, vault] (vault as source and PDA authority): covered by the item 34 *_selfAuth_iff arm, not by the item 22 form (its hNodup4 excludes this layout)')
        if shp == 'helper':
            notes.append('propose re-verdict SUBSUMED-HELPER')
        if shp not in ('math', 'helper') and not exc:
            BATCH_HAND[batch].update(hand_ops_of(rops))
        out[batch].append((full, story, gid, shp, COROLLARY[shp], inst if not exc else '-', dup, src, exc, '; '.join(notes)))
    total = sum(len(v) for v in out.values())
    assert total == 529, total
    hdr = ['old_name', 'story', 'group', 'shape', 'corollary', 'instance', 'dup', 'proof_source', 'exception', 'notes']
    for b in sorted(out):
        with open(os.path.join(HERE, f'{b}-rows.tsv'), 'w') as fh:
            fh.write(f'# {b} generic-restore row map: {len(out[b])} WEAKER rows (replacements.tsv @ ae2be8a); built by make_rows.py\n')
            fh.write('\t'.join(hdr) + '\n')
            for r in sorted(out[b], key=lambda r: (r[2], r[3], r[0])):
                fh.write('\t'.join(r) + '\n')
    # in-place blocks of B1..B6.md (between <!-- BEGIN x --> / <!-- END x --> markers)
    accept = open(os.path.join(HERE, 'ACCEPT.md')).read().split('\n', 1)[1].strip()
    for b in sorted(out):
        rs = out[b]
        by = defaultdict(list)
        for r in rs:
            by[r[2]].append(r)
        g = ['| group | rows | shapes | instance (corollary per shape: see `corollary` column) |', '|---|---|---|---|']
        for gid in sorted(by, key=lambda k: (k.startswith('X.'), k)):
            gr = by[gid]
            if gid.startswith('X.'):
                continue
            shp = ', '.join(f'{k} {v}' for k, v in sorted(Counter(r[3] for r in gr).items(), key=lambda kv: -kv[1]))
            g.append(f'| `{gid}` | {len(gr)} | {shp} | {GROUPS[gid][2]} |')
        exc = [r for r in rs if r[8]]
        g.append('')
        if exc:
            g.append(f'**Exceptions ({len(exc)}).**')
            for r in exc:
                g.append(f'- `{r[0].replace("Percolator.Verify.", "")}` ({r[1]}): {r[8]}')
        else:
            g.append('**Exceptions: none.** Every row is an instance, a ≤ 10-line corollary, an NV decide, a helper that closes with its consumer, or a formula lemma.')
        # what proves the instances (ACCEPT: instance proofs are per op, never per row)
        nonx = [r for r in rs if not r[8]]
        kinds = Counter(r[3] for r in nonx)
        src = Counter()
        free = 0
        for r in nonx:
            if r[7] in ('-',):
                continue
            if r[7] == 'declared at pin':
                free += 1
            for t in r[7].split('; '):
                src[t] += 1
        hand = sum(1 for r in nonx if 'hand-written' in r[7])
        g.append('')
        g.append(f"**What the {len(nonx)} non-exception rows rest on.** {kinds.get('helper', 0)} helper rows (propose re-verdict `SUBSUMED-HELPER`) and {kinds.get('math', 0)} formula lemmas are not instances. The other {len(nonx) - kinds.get('helper', 0) - kinds.get('math', 0)} are, and their instance proof comes from:")
        g.append('')
        g.append('| proof source (a row can need several) | rows |')
        g.append('|---|---|')
        g.append(f'| declared at the pin: free from the DSL declaration | {free} |')
        for t, n in sorted(src.items(), key=lambda kv: -kv[1]):
            if t != 'declared at pin':
                g.append(f'| {t} | {n} |')
        g.append('')
        g.append(f'{hand} rows rest on at least one **hand-written** op. For those, the instance needs one handler-level proof per op (ACCEPT rule (c)): allowed per op, never per row, and deleted when the op moves onto the DSL (a port changes bytes, so it needs new program ids).')
        bnd = [r for r in rs if '≈BND' in r[9]]
        if bnd:
            g.append('')
            g.append(f'**≈BND rows ({len(bnd)}):** ' + ', '.join(f"`{r[0].split('.')[-1]}`" for r in bnd) + '. The #200 checklist reads these as the same content with only the tx-boundary premise added, so they flip to restored once the instance is stated over the per-op premise of section 4.')
        cls = Counter('n/a' if r[6] == '-' else 'must-cover' if r[6].startswith('must') else 'trail-skip' if 'trail-skip' in r[6] else 'neutral' for r in rs)
        d = ['| class | rows | what the generic premise must be |', '|---|---|---|',
             f"| neutral | {cls.get('neutral', 0)} | `StrictInput.Prefix n` + the `parsePrefixStrict_reject_alias` (109) arm; nothing lost vs `LocalTxSetup` |",
             f"| neutral, trail-skip | {cls.get('trail-skip', 0)} | as neutral, and trailing accounts left unconstrained (duplicate extras are skipped unread); `LocalTxSetup` would silently drop these txs |"]
        pairs = Counter()
        for r in rs:
            if r[6].startswith('must-cover: '):
                for pr in r[6][len('must-cover: '):].split(' | '):
                    pairs[pr] += 1
        mc = cls.get('must-cover', 0)
        d.append(f"| must-cover | {mc} | `PrefixWithDup n roles` with the op's `DupRole`s; the iff (and every frame / ledger built on it) covers the aliased layout, with an NV witness |")
        d.append(f"| n/a | {cls.get('n/a', 0)} | math / helper rows (no account list) |")
        if pairs:
            d.append('')
            d.append('Must-cover rows by accepted pair (a row can hinge on several):')
            for pr, n in sorted(pairs.items(), key=lambda kv: -kv[1]):
                d.append(f'- {pr}: {n} rows')
        v2 = sum(1 for r in rs if 'vault, mint, dst, vault' in r[9])
        if v2:
            d.append('')
            d.append(f'**CPI with a repeated account ({v2} rows).** The payout CPI of Core 7 / 9 / 12 / 21 / 25 (and of their Insurance / Vault / Reward callers) passes `[vault, mint, dst, vault]`: the vault is both the source and the PDA authority. This repeat is by design. The instance must use the item 34 `*_selfAuth_iff` theorems, which model this layout; the item 22 `verifiedCpiEffect_spl_iff` form assumes `hNodup4` on `[src, mint, dst, auth]` and excludes it.')
        d.append('')
        d.append(f'Per-row class: the `dup` column of [`{b}-rows.tsv`]({BLOB}{b}-rows.tsv) (the `notes` column flags ≈BND and the CPI repeat). Per-op parsers: [`DUP-TABLE.md`]({BLOB}DUP-TABLE.md).')
        allhand = set().union(*BATCH_HAND.values())
        allr = [r for bb in out for r in out[bb]]
        nh = sum(1 for r in allr if r[3] == 'helper')
        nm = sum(1 for r in allr if r[3] == 'math')
        nx = sum(1 for r in allr if r[8])
        bh, bm, bx = (sum(1 for r in rs if r[3] == 'helper'), sum(1 for r in rs if r[3] == 'math'), sum(1 for r in rs if r[8]))
        ops = sorted(BATCH_HAND[b], key=op_key)
        h = [f'**Headline (whole #200 plan):** 6 generic statements, plus {len(allhand)} per-op handler proofs (one per hand-written op), {nm} formula lemmas, Core adoption of `DslPostStage` for the 9 split / header-only Core ops (0, 2, 7, 10, 11, 12, 13, 17, 23; #270), {nx} certified-ELF rows (aeyakovenko/lean-svm#127) and {nh} helper rows. Whether the helper rows are re-verdicted `SUBSUMED-HELPER` is an owner decision; this issue does not change the ledger.',
             '',
             f'**This batch ({len(rs)} rows):** the generic {GENERIC[b]}, plus {len(ops)} per-op handler proofs, {bm} formula lemmas, {bx} certified-ELF exception rows and {bh} helper rows.'
             + (f' The hand-written ops are: ' + ', '.join(OP_NAME[o] for o in ops) + '.' if ops else ' No hand-written op is involved.'),
             '',
             f'**Depends on:** {DEPENDS[b]}.']
        blocks = {'groups': '\n'.join(g), 'dup': '\n'.join(d), 'accept': accept, 'headline': '\n'.join(h)}
        path = os.path.join(HERE, f'{b}.md')
        if os.path.exists(path):
            body = open(path).read()
            for k, v in blocks.items():
                a0, a1 = f'<!-- BEGIN {k} -->', f'<!-- END {k} -->'
                if a0 in body:
                    i, j = body.index(a0) + len(a0), body.index(a1)
                    body = body[:i] + '\n' + v + '\n' + body[j:]
            open(path, 'w').write(body)
    # markdown summaries pasted into the issue bodies (kept in sync by re-running)
    with open(os.path.join(HERE, 'groups.md'), 'w') as fh:
        fh.write('<!-- generated by make_rows.py; the per-batch group tables used in B1..B6.md -->\n')
        for b in sorted(out):
            rs = out[b]
            fh.write(f'\n## {b}: {len(rs)} rows\n\n')
            fh.write('| group | rows | shapes | stories | instance |\n|---|---|---|---|---|\n')
            by = defaultdict(list)
            for r in rs:
                by[r[2]].append(r)
            for g in sorted(by):
                gr = by[g]
                shp = ', '.join(f'{k} {v}' for k, v in sorted(Counter(r[3] for r in gr).items()))
                st = ', '.join(f'{k} {v}' for k, v in sorted(Counter(r[1] for r in gr).items()))
                fh.write(f'| `{g}` | {len(gr)} | {shp} | {st} | {GROUPS[g][2]} |\n')
            exc = [r for r in rs if r[8]]
            fh.write(f'\nExceptions ({len(exc)}):\n')
            for r in exc:
                fh.write(f'- `{r[0].replace("Percolator.Verify.", "")}` ({r[1]}): {r[8]}\n')
            d = Counter('n/a' if r[6] == '-' else 'must-cover' if r[6].startswith('must') else 'neutral (trail-skip)' if 'trail-skip' in r[6] else 'neutral' for r in rs)
            fh.write(f'\nDuplicate-account premise: {dict(sorted(d.items()))}\n')
    for b in sorted(out):
        rs = out[b]
        print(f'{b}: {len(rs)} rows; stories {dict(sorted(Counter(r[1] for r in rs).items()))}')
        print('   groups', dict(sorted(Counter(r[2] for r in rs).items())))
        print('   shapes', dict(sorted(Counter(r[3] for r in rs).items())))
        print('   exceptions', sum(1 for r in rs if r[8]), ' dup', dict(Counter('n/a' if r[6] == '-' else 'must' if r[6].startswith('must') else 'trail' if 'trail' in r[6] else 'neutral' for r in rs)))
        print('   must-cover pairs', dict(Counter(r[6] for r in rs if r[6].startswith('must'))))
    allr = [r for b in out for r in out[b]]
    allhand = set().union(*BATCH_HAND.values())
    print('K', len(allhand), 'hand-written ops:', '; '.join(OP_NAME[o] for o in sorted(allhand, key=op_key)))
    for bb in sorted(BATCH_HAND):
        print('  ', bb, len(BATCH_HAND[bb]))
    print('total', total)
    print('global shapes', dict(Counter(r[3] for r in allr)))
    print('global dup', dict(Counter('n/a' if r[6] == '-' else 'must' if r[6].startswith('must') else 'trail' if 'trail' in r[6] else 'neutral' for r in allr)))
    print('exceptions', sum(1 for r in allr if r[8]), 'hand-written-dependent', sum(1 for r in allr if 'hand-written' in r[7]),
          'declared-at-pin', sum(1 for r in allr if r[7] == 'declared at pin'), '≈BND', sum(1 for r in allr if '≈BND' in r[9]),
          'vault×2', sum(1 for r in allr if 'vault, mint, dst, vault' in r[9]))


if __name__ == '__main__':
    main()
