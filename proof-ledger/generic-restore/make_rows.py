#!/usr/bin/env python3
"""Map every WEAKER row of proof-ledger/replacements.tsv onto one generic-restore batch (B1..B6).

  python3 proof-ledger/generic-restore/make_rows.py

Reads replacements.tsv (verdicts, pinned at 73a8384) and ledger.tsv (old statements). Writes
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
}
FAMILY = {
    'core*': ['core%d' % i for i in (0, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 22, 23, 24, 25)],
    'vlt*': ['vlt%d' % i for i in range(10)], 'ins*': ['ins%d' % i for i in range(6)],
    'rw*': ['rw%d' % i for i in range(5)], 'gov*': ['gov%d' % i for i in range(11)],
    'inc*': ['inc%d' % i for i in range(9)],
}

# per-row op overrides (regex on short name -> ops), checked before the group's ops
ROW_OPS = [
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

# ---------------------------------------------------------------- groups (instantiations)
# gid: (batch, ops, instance)
GROUPS = {
    # B1: single-program exit step (PayoutIff / ExitStepIff), its liveness and ledger corollaries
    'B1.core7': ('B1', ['core7'], 'ExitStepIff Core Op 7 (eff := PDA-signed SPL vault→destTok, amount := ix amt; Enabled := owner ∈ sg ∧ 0 < amt ≤ capital ∧ B4 gate (IM after, open legs fresh)); flat case: gate trivial; `*_from_genesis` = composeLiveness [InitDex, InitPortfolio, Deposit (eff := user-signed SPL in), Op 7]; entrypoint-level rows add the B6 route conjunct'),
    'B1.core7-chain': ('B1', ['core7', 'core10', 'core16', 'core17', 'core23'], 'composeLiveness [stages from B5 (Op 10 / 16 / 17), B4 (Op 11 / 23)] ++ [ExitStepIff Core Op 7]; Genesis stage = InitDex/InitPortfolio/Deposit ExitStepIff (eff := user-signed SPL in)'),
    'B1.core7-ni': ('B1', ['core7', 'core*'], 'ExitStepIff Core Op 7 ∘ B5 footprint frame of every other op (others\' txs keep Enabled): composeLiveness with an external-step stage'),
    'B1.rw-claim': ('B1', ['rw4'], 'ExitStepIff Reward ClaimQuote (eff := PDA-signed SPL quoteVault→destTok, amount := pro-rata quote; Enabled := settled ∧ receipt live ∧ bids > 0) + receipt reap; `*_no_post` = the ¬Enabled arm; DB-trace liveness = composeLiveness to a settled epoch'),
    'B1.rw-settle': ('B1', ['rw3'], 'ExitStepIff Reward SettleEpoch (eff := .burn for burnMode 1 (lean-svm#143 reopen, or the hand-written dispatch), .transfer to the sink for burnMode 0)'),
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
    'B3.vlt-amm': ('B3', ['vlt7', 'vlt8', 'match'], 'ComposedStep (caller := Vault Op 7 / 8 AMM exit, callee := OracleAmm matcher Op 3 / 4 exit-control contract (B6)): 5-account isolation guard ↔ Enabled, genuine-shortfall trigger, reduce-only mode read-off'),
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
    'B6.match': ('B6', ['match'], 'ProgramContract Matchers: per-op Outcome read-off (non-CPI quote / fill / order handlers): exact return data and order-slot effect'),
    'B6.route': ('B6', [], 'ProgramContract route conjunct: entry(op) = handler(op) for every assigned opcode (lean-svm DslGenericEntry dispatch table), so every per-op instance lifts from handler to entrypoint'),
    'B6.oracle': ('B6', ['oracle'], 'ProgramContract Oracles (EWMA / adapter): per-op Outcome read-off of the crank / init exact effect and its Core Op 4 CPI builder'),
    # exceptions (kept in their batch file, exception column set)
    'X.cert': (None, [], 'EXCEPTION: certified-ELF statement (CertifiedMachineOutcome / entrypoint over the certified machine); needs the lean-svm#127 certificate layer, not a DSL generic'),
    'X.265': (None, ['core12'], 'EXCEPTION (pending #265): the statement fixes portfolio-level health; whether the generic gate is per-leg or portfolio is the #265 decision'),
}

# ---------------------------------------------------------------- rules: (regex on short name, gid)
# short name = old_name without "Percolator.Verify." ; first match wins.
RULES = [
    # --- exceptions first
    (r'^TypedCertified', 'X.cert'),
    (r'TypedEntrypointDispatch\.core_entrypoint_exit_exists', 'B1.core7'),
    (r'TypedEntrypointDispatch\.core_entrypoint_noninterference', 'B5.ni'),
    (r'TypedEntrypointDispatch\.entry_opcode_iff', 'B6.route'),
    (r'TypedLiqMode1Chain\.undercollateralized_portfolio_admits_liquidation|TypedLiqMultiLegComplete\.multiLeg_equity_below_mm_liquidation_complete|TypedLiquidationExists\.bankrupt_or_dead_portfolio_admits', 'X.265'),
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


def shape_of(gid, short, stmt):
    last = short.split('.')[-1]
    if gid.endswith('.helper') or HELPER_RE.search(short):
        return 'helper'
    if REJECT_RE.search(last):
        return 'reject'
    if NV_RE.search(last):
        return 'nv-witness'
    if re.search(r'pv_coreFacts|fixture|wStart_exec|genesis_step|genesis_inv', short):
        return 'nv-witness'
    if not MATH_FREE.search(stmt):
        return 'math'
    if CHAIN_RE.search(last):
        return 'chain'
    if TRACE_RE.search(last):
        return 'trace'
    if FRAME_RE.search(last):
        return 'frame'
    if FWD_RE.search(last) or re.search(r':\s*∃|∃ (s|t|u|v|post|s1|sPost)\b', stmt[-400:]):
        return 'forward'
    if '↔' in stmt[-600:]:
        return 'step-iff'
    return 'backward'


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
            batch = {'X.cert': 'B6', 'X.265': 'B4'}[gid]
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
        out[batch].append((full, story, gid, shp, COROLLARY[shp], inst if not exc else '-', dup, exc))
    total = sum(len(v) for v in out.values())
    assert total == 529, total
    hdr = ['old_name', 'story', 'group', 'shape', 'corollary', 'instance', 'dup', 'exception']
    for b in sorted(out):
        with open(os.path.join(HERE, f'{b}-rows.tsv'), 'w') as fh:
            fh.write(f'# {b} generic-restore row map: {len(out[b])} WEAKER rows (replacements.tsv @ 73a8384); built by make_rows.py\n')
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
        exc = [r for r in rs if r[7]]
        g.append('')
        if exc:
            g.append(f'**Exceptions ({len(exc)}).**')
            for r in exc:
                g.append(f'- `{r[0].replace("Percolator.Verify.", "")}` ({r[1]}): {r[7]}')
        else:
            g.append('**Exceptions: none.** Every row is an instance, a ≤ 10-line corollary, an NV decide, a helper that closes with its consumer, or a formula lemma.')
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
        d.append('')
        d.append(f'Per-row class: the `dup` column of `{b}-rows.tsv`. Per-op parsers: `DUP-TABLE.md`.')
        blocks = {'groups': '\n'.join(g), 'dup': '\n'.join(d), 'accept': accept}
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
            exc = [r for r in rs if r[7]]
            fh.write(f'\nExceptions ({len(exc)}):\n')
            for r in exc:
                fh.write(f'- `{r[0].replace("Percolator.Verify.", "")}` ({r[1]}): {r[7]}\n')
            d = Counter('n/a' if r[6] == '-' else 'must-cover' if r[6].startswith('must') else 'neutral (trail-skip)' if 'trail-skip' in r[6] else 'neutral' for r in rs)
            fh.write(f'\nDuplicate-account premise: {dict(sorted(d.items()))}\n')
    for b in sorted(out):
        rs = out[b]
        print(f'{b}: {len(rs)} rows; stories {dict(sorted(Counter(r[1] for r in rs).items()))}')
        print('   groups', dict(sorted(Counter(r[2] for r in rs).items())))
        print('   shapes', dict(sorted(Counter(r[3] for r in rs).items())))
        print('   exceptions', sum(1 for r in rs if r[7]), ' dup', dict(Counter('n/a' if r[6] == '-' else 'must' if r[6].startswith('must') else 'trail' if 'trail' in r[6] else 'neutral' for r in rs)))
        print('   must-cover pairs', dict(Counter(r[6] for r in rs if r[6].startswith('must'))))
    print('total', total)


if __name__ == '__main__':
    main()
