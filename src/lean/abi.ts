/**
 * DUAL-ABI LAYOUT REGISTRY — the single place where the two live core ABIs differ.
 *
 *   "r4"  percolator-lean e3e534d (round-4 mainnet: Dex 208 B, Market 416 B, adapter cfg 352 B, OracleAmm ctx 1,744 B)
 *   "v2"  percolator-lean 08abab6 AND 06b4f17 — two revisions of ONE layout table (V2Rev below): 08abab6 = 06b4f17 +
 *         the fixes of upstream #25 / #30, see "08abab6 vs 06b4f17": no account size / offset / opcode / error number
 *         changed, three rules did (V2_REV_CAPS). 06b4f17 is the round-5 mainnet deployment (lean-mainnet-v2.json),
 *         08abab6 the next one; a manifest's `commit` names its revision (manifestV2Rev).
 *         06b4f17 (= dcf6996 + the "slim core": see "06b4f17 vs dcf6996" — NO account size / offset /
 *         opcode number / error number changed, but one opcode is gone, seven fields are no longer written and four
 *         rules changed). dcf6996 = d6d9c11 + the matcher half of issue #20, see "dcf6996 vs d6d9c11"; d6d9c11 =
 *         a603814 + "Change 3" K_SCALE, the opening spread cap of issue #20 and the orphan buffer -> insurance sweep;
 *         see "d6d9c11 vs a603814": NO layout / opcode / error change in either).
 *         a603814 = d5d3ee7 + "Change 2": per-market bad-debt buffer, Ops 24 / 25, deficitMode and
 *         the ramp cooldown removed; see "a603814 vs d5d3ee7". Dex 136 B, Market 464 B, 5 buckets
 *         V = C + I + R + F + B) (S1(a) bankruptcy-only ADL, 100% of every trade fee
 *         -> the market's reward pot, bounded insurance fronting: Market.maxFrontBps u16 @6 + Market.insFronted @360;
 *         since ba9b7d8: the insurance LP share pool left the core. Market 400 B = the 4fcb8ac layout + insuranceAuth
 *         (Pubkey @368, birth-frozen, CreateMarket 155 B form); the core InsReceipt account is gone; a standalone
 *         InsuranceModule program (insurance-module.ts) holds pools / receipts. Sizes 128 / 400 / 312 / 1,712 B).
 *         It REPLACES the ba9b7d8 table (same account SIZES and Market / Dex / adapter offsets; see "1ec11db vs ba9b7d8"
 *         below), which replaced 4fcb8ac "v2.2" (Market 368 B), 87290e9 (360 B) and 74d0e1b; none was ever deployed to
 *         mainnet. Their devnet deployments (lean-devnet/v2-74d0e1b/, v2.1-87290e9/, v2.2-4fcb8ac/, ba9b7d8/) are
 *         history. A ba9b7d8 Dex / Market / Portfolio / adapter cfg still parses (identical layout); a ba9b7d8 OracleAmm
 *         ctx parses too but its bytes 112..144 (now `dex`) are old quote padding — do not trade it with this client.
 *
 * 08abab6 vs 06b4f17 ("Fix #25 (OracleAdapter funding gate/clamp, Op 13 freshness), #30 (OracleAmm lpPfl pinning), #32
 * hygiene pin, and remove MainnetFacts"; outside the proofs, the docs and the LiteSVM runner OracleAdapter.lean (one
 * function), OracleAmmMatcher.lean (Ops 0 / 2) and Program.lean (Op 13) changed; Layout.lean lost the dead opcode
 * constant 18; upstream pins lean-svm 0bf0352; percolator.so, oracle_adapter.so and oracle_amm_matcher.so have new
 * hashes, the other six ELFs are byte-identical, V2_CODE_BY_REV; MainnetFacts.lean is deleted, the ELF hashes are now
 * in PROOFS.md). V2_REV_CAPS:
 *   - ADAPTER FUNDING (#25.1; OracleAdapter.computeCrankStep :605-638; caps "capped"). The crank now passes funding
 *     exactly when the market HAS a cap: fundingCfg != 0, the adapter's fundingBpsPerStep > 0, feed != mark and the
 *     price step left clamp budget. fundE6 = min(floor(mark * fundingBpsPerStep / 1e4),
 *     floor(mark * maxFund8hBps * 100 * min(dt, 720000) / (1e6 * 72000)), maxAllowed - step) — the core's own cap
 *     (oracleFundingCapE6), so the crank can no longer fail 104 on it; fundSign = 0 (longs pay) when mark > feed, else
 *     1 (shorts pay); a funding of 0 is sent with sign 0. On a market with fundingCfg == 0 the adapter passes no
 *     funding whatever its fundingBpsPerStep (06b4f17: the gate was inverted — funding only on fundingCfg == 0
 *     markets, where the core rejects it, and never on a market with a cap). adapterCrankStep (pyth.ts) has both.
 *     The funding is NOT a premium / imbalance formula: per crank that moves the mark by less than the clamp it is a
 *     payment in the direction of that move, at most the cap rate x the slots since the last oracle update;
 *     fundingBpsPerStep (integer bps of the mark per crank) only bounds one crank.
 *   - OP 13 FRESHNESS (#25.2; handleClearDeadLeg :1847-1887; caps.op13Fresh). When the settlement of the closed leg
 *     leaves a shortfall (the portfolio is bankrupt on it), EVERY other open leg of the portfolio must have been
 *     refreshed in the same slot and its Market must be among the instruction's TRAILING accounts (accounts 3..;
 *     122 stalePortfolioLeg otherwise; a leg that is itself bankrupt passes with its live-verified bankrupt probe,
 *     RefreshLeg optFlag 2). A solvent close, and the close of a portfolio's only leg, are unchanged. 06b4f17 reads
 *     three accounts and ignores the rest, so the long form (clearDeadLeg `otherMarkets`) is valid on both.
 *   - ORACLE AMM LP PIN (#30; OracleAmmMatcher :69-80, :732-792, :1124-1127; caps.ammLpPin). InitOracleAmm account 1
 *     (06b4f17: "payer", unused) is the LP PORTFOLIO: its key must be non-zero (103) and is stored at ctx @80 (32 B,
 *     immutable; the ctx stays 1,712 B — bytes 80..112 were unused quote slots 4..5). OracleAmmQuote (Op 2) requires
 *     lpPfl key == ctx.lpPfl (605 badPortfolio): a ctx serves exactly one portfolio, another portfolio that binds
 *     itself to the ctx (Op 22) gets no quote. A ctx created at 06b4f17 has zero bytes there: under the 08abab6
 *     matcher EVERY quote on it fails 605 (an in-place upgrade of the matcher kills the existing ctx; a new ctx +
 *     SetPortfolioMatcher is needed). The quote arithmetic is unchanged ("1ec11db" revision).
 *   - Core: nothing else. UpdateOracle (the funding cap), CreateMarket, settlement, fees are byte-for-byte the 06b4f17
 *     source. Op 18 was already dead.
 * 06b4f17 vs dcf6996 ("Slim core (21 ops, external funding hook) ... fix #24"; outside the proofs, the docs and the
 * LiteSVM runner ONLY Program.lean changed (Layout.lean lost three unused EvtTag constants); percolator.so has a new
 * hash (97,032 B), the other eight ELFs are byte-identical — the oracle adapter and the OracleAmm included; upstream
 * now pins lean-svm dd12ad9 in lakefile.toml):
 *   - REMOVED Op 18 TombstoneMarket (123 like every dead opcode; removedOps.core). Op 19 CloseAccount now takes a
 *     RESOLVED market that is fully drained (oi, rawBasis, insurance, insFronted, buffer, realizedPool, rewardAccrued,
 *     activeLegs, totalPosPnl all 0; 119 otherwise) directly and stamps MAGIC_CLOSED. ANY signer may be the
 *     `authority` of a market close and names the rent destination (there is no owner check on that branch). A
 *     Portfolio close checks capital / margins == 0 and that all 8 leg slots are inactive + FLAT (checkAllLegsFlatLoop).
 *   - NO LONGER WRITTEN (the offsets stay, the bytes read 0 on every account created at 06b4f17): Dex.version (was 2),
 *     Dex.nextPortfolioId, Portfolio.legCount, Portfolio.portfolioId, Market.exitWindow (CreateMarket data @57 is
 *     reserved / ignored), Market.windDownSlot, Market.premiumEwma (was PREM_ZERO). caps.deadFields.
 *   - NO log64 event at all from the core (caps.coreEvents false): results must be read from account state / the
 *     transaction's token balances. (The reward module still logs.)
 *   - FUNDING (caps.funding "oracleSupplied"): the built-in formula and the premium EWMA are gone. checkFundingCfg
 *     only requires maxFund8hBps = (fundingCfg >> 32) & 0xffff in 1..1000 when fundingCfg != 0 (the other 48 bits are
 *     ignored; no fee / decay / maxMove guard). UpdateOracle [4, price u64 @1, fundSign u8 @9, fundE6 u64 @10] now
 *     APPLIES the caller's funding: on a loaded market with fundingCfg != 0, fundSign <= 1 and
 *       fundE6 <= min( floor(mark * maxFund8hBps * 100 * min(dt, 720000) / (1e6 * 72000)), maxAllowed - |move| )
 *     (104 oracleClamp otherwise), dt = slot - lastOracleSlot, maxAllowed = floor(mark * effMaxMove / 1e4) with the
 *     dt == 1 half step. fundSign 0: the LONG side pays fundE6 per unit (applySidePay false), 1: the SHORT side pays.
 *     fundingCfg == 0 or an EMPTY market: fundSign and fundE6 must both be 0 (104). So the ORACLE AUTHORITY sets the
 *     funding, inside a cap frozen at birth. The shipped oracle adapter (unchanged ELF) sends fundE6 = 0 whenever the
 *     market's fundingCfg != 0 and its own fundingBpsPerStep otherwise (which the core then rejects unless it is 0):
 *     an adapter-fed (Pyth) market can therefore NEVER carry funding at 06b4f17. oracleFundingCapE6 below.
 *   - OPENING SPREAD CAP = imBps - mmBps (caps.openCap "imGap"; applyExecSpread :1225-1228) and the same value goes to
 *     every matcher (offer u64 @40, :2161-2163): the 8 x maxMoveBps term is gone. At IM 2000 / MM 1000 the OracleAmm
 *     band is 1000 bps instead of 40.
 *   - LIQUIDATION FEE is flat (caps.liqFee "flat"; :1739-1746): min(floor(closedNotional * liqFeeBps / 1e4),
 *     freeCap + legLock). The deficit-scaled fee with its quarter floor is gone: a solvent takeover pays the full
 *     liqFeeBps of what it closes.
 *   - WIND-DOWN: no exit window (Op 13 closes any open leg of a WINDDOWN market at once; 117 is never returned) and ONE
 *     payout path (caps.windDownPayout "claim"): realizeWinnerPnl pays nothing while status != ACTIVE, a pending gain
 *     stays on the (flat) leg slot until ResolveMarket fixed resolvedNum / resolvedDen, then ClaimResolved (op 17,
 *     permissionless, per portfolio) pays floor(posPnl * resolvedNum / resolvedDen). RefreshLeg optFlag 1
 *     (forceHaircut) is 103; optFlag must be 0 or 2. On an ACTIVE market a covered winner is paid posPnl exactly.
 *   - #24: ResolveMarket zeroes insFronted itself (also with totalPosPnl > 0).
 *   - ACCOUNT LISTS (shorter; trailing accounts are still tolerated, so the dcf6996 forms keep working): CreateMarket
 *     4 accounts [dex(W), market(W), mint, oracleAuth] and NO signer; StartWindDown 1 account [market(W)] and no
 *     signer; InitPortfolio no longer needs dex writable.
 *   - KEPT (were on the cut list): the empty-market 1-slot price snap, k = 1..8 multi-market TradeWithMatcher, Op 11
 *     Trade, sweepResolvedDust (orphan buffer / insurance / dust at Resolve and at every Claim), Op 19 CloseAccount.
 * dcf6996 vs d6d9c11 ("Pass openCapBps to matchers and unband reduce-only OracleAmm exits"; outside the proofs, the
 * docs and the LiteSVM runner Program.lean (7 lines) and OracleAmmMatcher.lean (4 sites) changed; no layout / opcode /
 * error change; percolator.so and oracle_amm_matcher.so have new hashes, the other seven ELFs are byte-identical):
 *   - TradeWithMatcher hands EVERY matcher min(8 * maxMoveBps, imBps - mmBps) in the offer's "maxMoveBps" slot (u64
 *     @40 of each 48 B offer; prepMatcherOffersLoop :2342-2348) instead of the raw maxMoveBps (caps.matcherBand
 *     "openCap"; matcherBandBps below). The OracleAmm band mark * (1 +- band) and the PropAMM clamp therefore follow the
 *     core's opening cap.
 *   - OracleAmmMatcher: a fill in mode 1 (the TAKER's reduce-only close) is NOT band-limited at all — neither when the
 *     AMM reduces its own inventory (:926-930, :943-947: no 604, no clamp onto the band) nor when the AMM absorbs the
 *     close as new inventory (:1041-1042, :1054-1055). It fills at the worst-of-two reference (max / min of mark and
 *     feed, +- conf) +- edge whatever the mark's lag. Mode 0 / 4 fills keep the band (604), a reducing mode-4 fill
 *     included. In the core a matcher close is exempt from the 130 clamp only with a non-zero limitPrice.
 *     oracleAmmQuote models both (q.maxMoveBps = the value the core hands the matcher: pass matcherBandBps).
 * d6d9c11 vs a603814 ("Change 3", "Change 4", issue #20; outside the proofs, the docs and the LiteSVM runner ONLY
 * Layout.lean (one constant) and Program.lean (59 diff lines) changed; every account size / offset / opcode / error
 * number is identical; the other eight sources are byte-identical; ALL nine ELFs have new hashes because upstream built
 * with a newer lean-svm, see V2_CODE):
 *   - K_SCALE = 10_000 (LeanAbiSpec.kScale). Market.kLong / kShort advance by price-delta x K_SCALE per UpdateOracle
 *     (applyKDelta :1003: deltaK = delta * K_SCALE; winner side += floor(adl * deltaK / 1e9), loser side -=
 *     ceil(oi * deltaK / rawBasis)); every settlement divides by POS_SCALE * K_SCALE (:286, :701, :704, :1345). K_ZERO is
 *     unchanged (2^62). A K difference read from a d6d9c11 Market is therefore in 1e-10 quote atoms per unit, not 1e-6:
 *     an a603814 Market / Portfolio is NOT readable with this table (never mix; a603814 was never on mainnet).
 *     On a side with oi == rawBasis nothing changes to the atom; on an ADL-reduced side the per-update rounding loss is
 *     10,000x smaller.
 *   - OPENING SPREAD CAP (issue #20; applyExecSpread :1377-1384; openSpreadCapBps below). A clamped fill (bilateral
 *     mode 0 / 2 / 3 / 4, matcher fills without a limit) must satisfy |exec - mark| <= floor(mark * cap / 1e4) with
 *     cap = min(8 * maxMoveBps, imBps - mmBps) (130 otherwise); a603814 used maxMoveBps. No new field, no CreateMarket
 *     parameter. NOT decoupled: (a) the creation rule mmBps + maxMoveBps <= imBps, the premium-EWMA sample clamp and
 *     the funding guard still read maxMoveBps; (b) TradeWithMatcher still hands the matcher the RAW maxMoveBps (:2342)
 *     and OracleAmmMatcher (source unchanged) still builds its own band mark * (1 +- maxMoveBps) and fails 604
 *     outside it — an OracleAmm quote is bounded by maxMoveBps exactly as at a603814 (oracleAmmQuote is unchanged).
 *   - ResolveMarket (sweepResolvedDust :159-172): a leftover buffer of a market with bufferAuth == 0 goes to the reward
 *     pot when the market has a rewardRecipient (as before), ELSE to the market's insurance when it has an
 *     insuranceAuth (new); with neither it stays (and the market can never be tombstoned).
 *   - "Change 4 (keeper)" is NOT a program change: no new op, no reward. Upstream now states the keeper hypothesis
 *     (README "What the exchange relies on: a keeper"; ProofB keeper_hypothesis_*; boring_50 / 51): a losing leg whose
 *     unsettled loss exceeds its own posPnl + lockedMm lets its owner strip the shared free collateral through
 *     another market first and then default, charging THIS market's buffer. One permissionless RefreshLeg while the
 *     loss is still <= posPnl + lockedMm + free capital settles it against the free capital and closes that door.
 *     liquidator.ts keeperRefreshDue is that duty.
 * a603814 vs d5d3ee7 ("Change 2"; outside the proofs Layout.lean, Program.lean, Matcher.lean and OracleAmmMatcher.lean
 * changed; ALL nine ELFs have new hashes, see V2_CODE):
 *   - LAYOUT. Dex 128 -> 136 B: totalBuffer u64 @128 (B_tot = sum of Market.buffer; V = C + I + R + F + B).
 *     Market 400 -> 464 B: buffer u64 @400, bufferAuth Pubkey @408 (frozen at birth, zero = donate-only), and three
 *     WRAPPING u64 counters cumFronted @440, cumRepaid @448, cumBadDebtPaid @456. Byte 5 (was deficitMode) and bytes
 *     120..127 (was lastRampSlot) are reserved zero: MarketLayout.deficitMode / lastRampSlot are undefined on v2 and
 *     parse as 0. Portfolio, adapter cfg, OracleAmm ctx, pool and receipt layouts are unchanged.
 *   - CreateMarket: optional bufferAuth (32 B) @155 -> 187 B data (createMarketV2 emits it only for a non-zero key).
 *   - NEW Op 24 DepositBuffer [24, amount u64]: ANYONE, market ACTIVE or WINDDOWN, 7 accounts dex(W), market(W),
 *     depositor(S), srcToken(W), mint, vault(W), tokenProgram. B_m += amount.
 *     NEW Op 25 WithdrawBuffer [25, amount u64]: signed by Market.bufferAuth (zero key: 102 for everyone), amount <= B_m
 *     (108), any status but TOMBSTONED; it never triggers a wind-down, also when it empties the buffer.
 *   - BAD DEBT (caps.badDebt "buffer"; writeOffShortfall :613-623, settleAndRefreshLeg :697-703). A settlement that
 *     may go bankrupt (Liquidate mode 0, Op 13) charges c = min(shortfall, B_m) to the buffer: B_m -= c,
 *     cumBadDebtPaid += c, and c is credited like a loser's payment (insFronted is repaid FIRST, the rest goes to R_m).
 *     If the market is ACTIVE and B_m == 0 after the charge — ALSO when the buffer covered the shortfall exactly, and
 *     always on a market without a buffer — the SAME instruction sets status = WINDDOWN, windDownSlot = slot.
 *     Liquidate mode 0 then closes the bankrupt leg like Op 13 does in a wind-down (closeSingleLegSide: the leg's side
 *     loses floor(rawLeg * oi / rawSide) of oi, NO ADL on the other side). While the buffer survives the charge the
 *     market stays ACTIVE and the close is the d5d3ee7 proportional ADL.
 *   - deficitMode is GONE: StartWindDown needs a stale oracle only (105 otherwise; caps.windDownOnDeficit false), opens
 *     are no longer blocked after a bankruptcy, and realizeWinnerPnl escrows winners (pays nothing while any raw basis
 *     is open, then floor(p * min(R, P+) / P+) to each) whenever status != ACTIVE — i.e. in EVERY wind-down, from its
 *     first instruction. On an ACTIVE market a winner is always paid 1:1 (R_m >= P+), fronted, or left pending.
 *   - FRONTING no longer needs adlLong == adlShort == ADL_ONE and there is no ramp cooldown: ACTIVE, maxFrontBps > 0,
 *     P+ > 0 and R_m + availIns >= P+ suffice. Liquidate mode 1 settles with allowBankrupt = false (107 on a bankrupt
 *     leg, as before, but now before any state moves).
 *   - TradeWithMatcher passes isRamping = 2 while an ADL haircut is active, else 0 (was 3 / 1 / 0). Matcher (PropAMM)
 *     ignores the byte; OracleAmm reads only bit 1: a REDUCING mode-4 fill is refused under ADL (600); INCREASING fills
 *     are gated on `paused` alone (the 1ec11db revision of oracleAmmQuote is updated to this rule).
 *   - TombstoneMarket also needs buffer == 0. ResolveMarket sweeps the buffer of a market with bufferAuth == 0 and a
 *     rewardRecipient into its reward pot; with a bufferAuth it stays withdrawable (Op 25 works on a RESOLVED market).
 *   - counters: insFronted + cumRepaid == cumFronted (mod 2^64) until the market is resolved (the resolve zeroes
 *     insFronted without touching the counters). Nothing in the program reads them (wrapAdd64 / frontCounterProblem).
 * d5d3ee7 vs a29033c (HISTORY; outside Percolator/Verify, the docs and the LiteSVM runner ONLY Program.lean changed, 110 lines;
 * Layout.lean, every account size / offset / error number and the other eight ELFs are byte-identical):
 *   - Op 15 ForceClosePair is DELETED: it fails 123 invalidInstruction like every dead opcode (removedOps.core; 20 live
 *     opcodes 0, 2, 4..14, 16..19, 21..23). Its log64 event (tag 6 forceClose) is no longer emitted by v2.
 *   - Op 13 ClearDeadLeg (same bytes: [13], accounts dex(W), market(W), portfolio(W), no signer) has two meanings
 *     (caps.windDown "singleLeg"; Program.lean:1899-1958, closeSingleLegSide):
 *       ACTIVE   — as before: only a leg on a side whose oi is 0 (118 nonzeroOi otherwise).
 *       WINDDOWN — once slot >= windDownSlot + exitWindow (117 exitWindowActive before that, ALSO for a leg on a side
 *                  with oi 0, which a29033c cleared at once): closes ANY open leg, alone, at the frozen mark. The leg is
 *                  settled first (settleAndRefreshLeg, allowBankrupt: a loss the portfolio cannot pay is charged to the
 *                  buffer, the rest written off), then the side loses floor(rawLeg * oi / rawSide) of oi — the WHOLE oi when
 *                  the leg holds the whole side — and rawLeg of rawBasis; adl is re-derived. The two sides' oi differ
 *                  between the first and the last close.
 *     A wind-down therefore ends after exactly activeLegs Op 13 instructions, in any order, with no counterparty and no
 *     owner signature (adl-heal.ts windDownCloseLegV2 / windDownPlanV2). It relies on sum(leg rawBasis) == side rawBasis
 *     (only the leg that holds the whole remaining side snaps oi to 0) — upstream lists that chain invariant as pending.
 *   - NOT changed at d5d3ee7: StartWindDown was still allowed for anyone while deficitMode != 0 with a fresh oracle
 *     (removed at a603814); settlement, fronting, repay, resolve write-off, fees.
 * a29033c vs 1ec11db (HISTORY — a29033c was never deployed to mainnet; its op 15 rules are gone at d5d3ee7; outside
 * Percolator/Verify, the docs and the LiteSVM runner ONLY Program.lean changed; Layout.lean,
 * every account size / offset / opcode / error number and the other eight ELFs are byte-identical):
 *   - ForceClosePair (op 15) sizes the close from the SIDE TOTALS like a mode-1 trade (caps.windDownSideCap):
 *     q = min(capL, capS), cap = min(oi, floor(rawLeg * oi / rawSide)); a leg closed at its cap burns its WHOLE rawBasis.
 *     1ec11db used floor(rawLeg * adl / 1e9) with the stored (already floored) adl, which left oi 1 next to an
 *     effective-0 leg that nothing could remove. Observable errors are the same: side oi 0 -> 118 nonzeroOi, a leg of
 *     size 0 (effective 0 then, close cap 0 now) -> 103 invalidParams. (A leg with rawBasis 0 would now be 118 instead
 *     of 103, but such a leg is FLAT and fails the side check first.)
 *   - ClearDeadLeg (op 13) in WINDDOWN removes a leg whose close CAP is 0 (was: stored-adl effective quantity 0) when
 *     oi <= rawSide - rawLeg. Together: every wind-down ended with permissionless instructions (adl-heal.ts
 *     forceClosePairA29033c / clearDeadLegA29033c / windDownPlanA29033c).
 *   - "Pay" (applySidePay), "Move" (creditLegRaw / debitLegRaw / sideCapAndRedU64 / bilateralReduceCore) are pure
 *     refactors of UpdateOracle / tradeCore / Liquidate: same arithmetic, same order, same errors. "PotMutex"
 *     (realizedPool == 0 || insFronted == 0) is a proof-side invariant of the unchanged settlement code.
 *   - NOT changed: StartWindDown is still allowed for anyone while deficitMode != 0 with a fresh oracle
 *     (a29033c Program.lean:1964-1965; caps.windDownOnDeficit).
 * 1ec11db vs ba9b7d8 (Layout.lean is UNCHANGED; everything below is instruction shape or behaviour):
 *   - InsuranceModule InitPool: 7 accounts [pool(W), payer(S,W), market, dex, quoteMint, percolatorProgram, System],
 *     data 18 B [0, bump, cooldownSlots u64 (<= 1,512,000), rentLamports u64 (>= 2,039,280)]. The module now CREATES
 *     its pool PDA (System Transfer + PDA-signed Allocate / Assign): the ba9b7d8 blocker is gone (insurance-module.ts).
 *   - OracleAmm ctx: `dex` Pubkey @112 (taken from market 0 at InitOracleAmm; every allowed market and the LP portfolio
 *     must be on it, 127 dexMismatch). Quote path ("1ec11db" revision, parsers.ts oracleAmmQuote): the adaptive state is
 *     written ONLY on an authenticated LP inventory change (a feed move alone no longer writes), a REDUCING fill must
 *     be mode 1, or mode 4 while no ADL haircut is active (else 600), and the core passes isRamping = 3 (bit 1 = ADL
 *     active) / 1 (ramp cooldown) / 0.
 *   - core margins (caps.activeLegMinMargin): a leg with rawBasis > 0 has cachedMm / cachedIm >= minMm even when its
 *     effective quantity floors to 0 (syncLegMargins, verifyLegFreshAgainstMkt).
 *   - core post-ADL rounding (caps.adlRounding "floor"): opens mint floor(qty * raw / oi) (>= qty), a leg's close cap is
 *     floor(rawLeg * oi / raw), closing exactly the cap burns the WHOLE leg, and every trade / close must leave each
 *     touched leg with effective quantity > 0 or flat (103). ba9b7d8 and r4 round up (adl-heal.ts is the r4 kernel).
 *   - UpdateOracle on a market with fundingCfg == 0 requires fundE6 == 0 (112 oracleClamp otherwise; caps.zeroFundingWhenOff).
 *   - DepositInsurance (op 8): market ACTIVE or WINDDOWN only (106 on RESOLVED; ba9b7d8: anything but TOMBSTONED).
 *   - StartWindDown: oracle stale OR deficitMode != 0 (caps.windDownOnDeficit) — after any bankruptcy ANYONE can wind
 *     an ACTIVE market down, also with a fresh oracle. ClearDeadLeg: also in WINDDOWN for an eff-0 leg while oi > 0.
 *     ForceClosePair: both legs need effective quantity > 0 (103).
 *   - InitDex rejects a signer vaultPda; RewardModule InitReward verifies the ["rewm", cfg] auth PDA; the reward rate
 *     moves at most 2x up per epoch and a bid below ceil(Bvirt / 4) halves it (reward-module.ts);
 *     LimitMatcher FillOrders takes 3 accounts (ctx, SysvarInstructions, lpPfl) — this client has no LimitMatcher builder.
 *
 * One entry per ABI in LEAN_ABI: account sizes, offset tables, capability flags. Parsers pick the entry from the ACCOUNT
 * SIZE (all changed sizes are disjoint), instruction builders take an explicit `abi`, manifests carry
 * `abi: "r4" | "v2"` (absent = "r4": lean-mainnet-r4.json has no stamp and is never rewritten).
 * The legacy exports of constants.ts (DexOff, MktOff, AdapterOff, AmmOff, DEX_SIZE, MARKET_SIZE, ...) ARE the r4 tables
 * and stay so: the historical scripts import them.
 *
 * v2 FRONTING, as read from Program.lean @ 1ec11db (the settlement code is byte-identical to 4fcb8ac; it is NOT the
 * e3e534d / r4 fronting):
 *   - knob: ONE immutable per-market cap, Market.maxFrontBps (0..10000, CreateMarket data @121 u16, default 0 = off).
 *     There is no maxInsDrawBps. availIns = min(I_m, max(0, floor((I_m + insFronted) * maxFrontBps / 1e4) - insFronted)).
 *   - realizeWinnerPnl: R_m >= P+ pays 1:1 from R_m; else, when the market is ACTIVE, adlLong == adlShort == ADL_ONE,
 *     maxFrontBps > 0 and not inside the 150-slot ramp cooldown, and R_m + availIns covers the WHOLE P+ (all winners),
 *     the winner is paid min(posPnl, R_m) from R_m and the rest from insurance (I_m -= x, insFronted += x).
 *   - creditMarketFromLoser: a loser's payment repays insFronted into I_m FIRST, the remainder goes to R_m.
 *   - NO write-off at bankruptcy: writeOffShortfall only latches deficitMode = 1 and returns the whole bad debt as the
 *     ADL shortfall; insFronted keeps the unpaid front. lastRampSlot is stamped only on a bankruptcy (shortfall > 0),
 *     not on a repay (caps.frontLoss = "atResolve"; r4 writes the front off at the bankruptcy and stamps the ramp on
 *     every repay: "atBankruptcy").
 *   - insFronted is zeroed only by sweepResolvedDust once the market is RESOLVED and totalPosPnl == 0.
 * v2 INSURANCE @ 1ec11db (caps.insuranceLp = "authWithdraw"; r4 and 4fcb8ac: "coreShares"):
 *   - core op 8 DepositInsurance: ANYONE, [8, amount] (9 B), 7 accounts, market ACTIVE or WINDDOWN, mints nothing
 *     (I_m += amount). The donate byte, MIN_FIRST_INS_DEPOSIT and Market.totalInsShares (reserved zero) are gone.
 *   - core op 9 WithdrawInsurance: signed by Market.insuranceAuth (zero key = nobody, ever: donate-only market),
 *     [9, amount] with amount <= I_m, any status but TOMBSTONED. NO other gate: the 4fcb8ac `insFronted == 0` gate
 *     (119, the "unpaid-front pin"), the open-interest / ADL gate and the 160-slot cooldown (118) do not exist. What is
 *     currently fronted (insFronted) is not in I_m and cannot be withdrawn; it comes back to I_m only through loser
 *     repays and is written off at resolve.
 *   - TombstoneMarket still needs insurance == 0 and insFronted == 0.
 *   - LP shares: the InsuranceModule (pool PDA ["ins_pool", market] = the market's insuranceAuth). Deposit mints at
 *     NAV I + F, Withdraw pays cash only floor(burn * I / totalShares). See insurance-module.ts (the pool is creatable
 *     on a real cluster since 1ec11db).
 * Places that carry the revision: this table + V2_CODE, createMarketV2 / marketParamsV2Problem / depositInsuranceV2 /
 * withdrawInsuranceV2 (instructions.ts), insurance-module.ts, the "1ec11db" OracleAmm revision id (constants.ts / parsers.ts / discover.ts / deploy script), simSettleLeg
 * (liquidator.ts, keyed on caps.frontLoss), scripts/lean-v2-deploy.ts, tests/lean/abi-v2.test.ts + its fixture.
 * CAVEAT: parsers pick the layout from the ACCOUNT SIZE only — if a layout ever has the size of an r4 account (e.g.
 * Market back at 416 B) the two cannot be told apart and the parsers need an explicit `abi` argument.
 */
import { DEX_SIZE, MARKET_SIZE, ADAPTER_CFG_SIZE, ORACLE_AMM_CTX_SIZE, DexOff, MktOff, AdapterOff, AmmOff } from "./constants.js";

export type LeanAbi = "r4" | "v2";
export const LEAN_ABIS: readonly LeanAbi[] = ["r4", "v2"];

/** Offsets a layout may not have are `undefined`; the parsers then report 0 / null for that field. */
export interface DexLayout {
  magic: number; version: number; vaultBump: number; decimals: number; allowFreeze: number; quoteMint: number; vaultPda: number;
  nextMarketId: number; nextPortfolioId: number; vaultBalance: number; totalCapital: number; totalInsurance: number; totalResidual: number; totalRewards: number;
  admin?: number; feeVault?: number; createFee?: number; totalSurplus?: number;
  /** v2 @ a603814 only: B_tot = sum of Market.buffer (the fifth conservation bucket) */
  totalBuffer?: number;
}
export interface MarketLayout {
  magic: number; status: number; marketId: number; dex: number; oracleAuth: number; markPrice: number; lastOracleSlot: number;
  windDownSlot: number; exitWindow: number; maxStaleness: number; imBps: number; mmBps: number; liqFeeBps: number;
  tradeFeeBps: number; maxMoveBps: number; maxOi: number; realizedPool: number; insurance: number; totalPosPnl: number; totalInsShares: number;
  oiLong: number; oiShort: number; rawBasisLong: number; rawBasisShort: number; adlLong: number; adlShort: number; kLong: number; kShort: number;
  resolvedNum: number; resolvedDen: number; activeLegs: number; minMm: number; rewardAccrued: number; rewardRecipient: number;
  fundingCfg: number; premiumEwma: number;
  /** r4 only: bps of the trade fee routed to the reward pot. v2 has no such field (100% of the fee goes to the
   *  reward pot); parseMarket reports 10000 there. */
  rewardBps?: number;
  /** r4 only (ignored padding since e3e534d) */
  marketAdmin?: number;
  /** FRONTING fields. r4: all three. v2 @ 1ec11db: maxFrontBps (u16 @6) and insFronted (u64 @360); maxInsDrawBps does not
   *  exist there (parses as 0). */
  maxFrontBps?: number; maxInsDrawBps?: number; insFronted?: number;
  /** v2 @ 1ec11db only: the birth-frozen key that may sign core op 9 WithdrawInsurance (zero = nobody) */
  insuranceAuth?: number;
  /** r4 only (u8 @5 / u64 @152). v2 @ a603814 removed both (reserved zero bytes): parsed as 0 there. */
  deficitMode?: number; lastRampSlot?: number;
  /** v2 @ a603814 only: the market's bad-debt buffer B_m, the birth-frozen key that may sign op 25 WithdrawBuffer
   *  (zero = donate-only), and three WRAPPING flow counters (fronted from insurance / repaid to it / paid by the buffer) */
  buffer?: number; bufferAuth?: number; cumFronted?: number; cumRepaid?: number; cumBadDebtPaid?: number;
}
export interface AdapterLayout {
  magic: number; pdaBump: number; feedType: number; quoteFeedType: number; flags: number; percProg: number; market: number; feedAccount: number;
  maxFeedAge: number; maxConfBps: number; fundingBpsPerStep: number; feedOwner: number; feedId: number; quoteFeed: number; quoteFeedOwner: number;
  quoteFeedId: number; ewmaAlphaBps: number; ewmaPrice: number; ewmaMaxDevBps: number;
  admin?: number; lastEwmaSlot?: number;
}
export interface OracleAmmLayout {
  magic: number; status: number; seq: number; quotesBase: number; quoteStride: number; baseSpreadBps: number; reduceSpreadBps: number; maxSkewBps: number;
  paused: number; allowedCount: number; crossBetaBps: number; toxicFlowMaxBps: number; basisSurchargeBps: number; allowedMarkets: number;
  impactBps: number; confMultBps: number; maxUtilBps: number; quadImpactBps: number; volMultBps: number; ewmaDecaySlots: number;
  percolatorProg: number; slotsBase: number; slotStride: number;
  owner?: number;
  /** v2 @ 1ec11db only: the Dex the ctx is pinned to (Pubkey @112, written by InitOracleAmm from market 0) */
  dex?: number;
  /** v2 @ 08abab6: the LP portfolio the ctx is pinned to (Pubkey @80, InitOracleAmm account 1). Zero on a ctx created
   *  by an earlier matcher (the bytes were unused quote slots). */
  lpPfl?: number;
}
export interface LeanAbiSpec {
  abi: LeanAbi;
  /** percolator-lean commit the tables were read from */
  commit: string;
  /** extra precision of Market.kLong / kShort and Leg.entryK: a leg's unsettled PnL is rawBasis * |K_side - entryK| /
   *  (POS_SCALE * kScale). 1 on r4 (e3e534d) and on every v2 revision up to a603814; 10_000 from d6d9c11 (K_SCALE). */
  kScale: bigint;
  sizes: { dex: number; market: number; adapterCfg: number; oracleAmmCtx: number };
  dex: DexLayout; mkt: MarketLayout; adapter: AdapterLayout; amm: OracleAmmLayout;
  caps: {
    /** insurance fronting exists (Market.maxFrontBps / insFronted, CreateMarket knob) */
    fronting: boolean;
    /** when a front that a bankrupt loser cannot repay stops being owed to insurance:
     *  "atBankruptcy" (r4 e3e534d): the bad debt is written off against insFronted in the bankrupt settlement, only the
     *    rest is the ADL shortfall; every settlement that lowers insFronted stamps lastRampSlot;
     *  "atResolve" (v2 @ 1ec11db): nothing is written off — the whole bad debt is the ADL shortfall, insFronted keeps the
     *    unpaid front (later losers of the market repay it ahead of R_m) until ResolveMarket / ClaimResolved zero it;
     *    lastRampSlot is stamped only by a bankruptcy. While insFronted > 0 insurance LP deposits / withdrawals fail 119. */
    frontLoss: "atBankruptcy" | "atResolve";
    /** who owns a market's insurance:
     *  "coreShares" (r4 e3e534d): LP shares in the core (Market.totalInsShares + 88 B InsReceipt accounts of the core
     *    program; DepositInsurance / WithdrawInsurance take a receipt, withdraw burns shares, gated by OI / ADL /
     *    cooldown / insFronted);
     *  "authWithdraw" (v2 @ 1ec11db): the core has no shares — anybody deposits an amount, only Market.insuranceAuth
     *    withdraws an amount (<= I_m, ungated). LP shares live in the external InsuranceModule. */
    insuranceLp: "coreShares" | "authWithdraw";
    /** Dex.totalSurplus bucket + SweepSurplus + feeVault + createFee (V = C + I + R + S + F); otherwise V = C + I + R + F */
    surplusBucket: boolean;
    /** Liquidate mode 0 requires shortfall > 0 (S1(a)): a SOLVENT under-margined leg can only be taken over (mode 1) */
    mode0NeedsShortfall: boolean;
    /** CreateMarket rejects minMm == 0 */
    minMmRequired: boolean;
    /** which slice of the trade fee the funding guard budgets: "nonRewardShare" (r4: tradeFeeBps - floor(tradeFeeBps *
     *  rewardBps / 1e4)) or "fullFee" (v2 @ 1ec11db: tradeFeeBps itself) — see fundingCfgProblem */
    fundingBudget: "nonRewardShare" | "fullFee";
    /** where creditTradeFee sends the trade fee: "rewardBps" (r4: floor(fee * Market.rewardBps / 1e4) -> rewardAccrued, the
     *  rest -> insurance / surplus) or "allToReward" (v2 @ 1ec11db: 100% -> rewardAccrued, insurance gets NO trade fee;
     *  CreateMarket requires a non-zero rewardRecipient whenever tradeFeeBps > 0) */
    feeRouting: "rewardBps" | "allToReward";
    /** error a dead / removed admin op fails with (r4: 102 unauthorized, v2: 123 invalidInstruction) */
    deadOpError: number;
    /** syncLegMargins: a leg with side != FLAT and rawBasis > 0 gets cachedMm / cachedIm >= minMm even when its
     *  effective quantity is 0 (v2 @ 1ec11db). false (r4): margin 0 at eff 0. */
    activeLegMinMargin: boolean;
    /** post-ADL rounding of opens / close caps: "ceil" (r4: postAdlRawAdd / legCloseCap round up, adl-heal.ts) or
     *  "floor" (v2 @ 1ec11db: floor, full-close snap at the cap, residual effective quantity must be > 0) */
    adlRounding: "ceil" | "floor";
    /** UpdateOracle with fundingCfg == 0 rejects any fundE6 != 0 (112) — v2 @ 1ec11db. r4: the caller's funding is
     *  accepted inside the clamp budget. */
    zeroFundingWhenOff: boolean;
    /** StartWindDown is also allowed while deficitMode != 0 with a FRESH oracle. FALSE on both live tables: r4 has no
     *  such rule and v2 @ a603814 removed it together with deficitMode (it was true for v2 from 1ec11db to d5d3ee7). */
    windDownOnDeficit: boolean;
    /** what a bankrupt settlement does with the loss nobody can pay:
     *  "deficitLatch" (r4 @ e3e534d): written off against insFronted first (caps.frontLoss), the rest latches
     *    Market.deficitMode (winners escrowed until the market is flat); the market stays ACTIVE.
     *  "buffer" (v2 @ a603814): min(shortfall, Market.buffer) is paid by the market's buffer (repaying insFronted first,
     *    then R_m); a charge that leaves the buffer at 0 on an ACTIVE market puts it into WINDDOWN in the same
     *    instruction (always, on a market without a buffer). No deficitMode: winners are escrowed whenever the market is
     *    not ACTIVE. Fronting has no ADL / ramp gate. Ops 24 DepositBuffer / 25 WithdrawBuffer. */
    badDebt: "deficitLatch" | "buffer";
    /** how a WINDDOWN market is emptied after its exit window:
     *  "pair" (r4 @ e3e534d): op 15 ForceClosePair on an opposing long / short pair; op 13 only for a leg on a side with oi 0.
     *  "singleLeg" (v2 @ d5d3ee7): op 13 ClearDeadLeg closes ANY open leg alone (oi -= floor(rawLeg * oi / rawSide), the
     *  whole oi on the side's last leg); op 15 does not exist (123). adl-heal.ts windDownCloseLegV2 / windDownPlanV2. */
    windDown: "pair" | "singleLeg";
    /** the band a CLAMPED fill's exec price must stay in around the mark (core 130 execPriceClamp):
     *  "maxMove" (r4 @ e3e534d, v2 up to a603814): maxMoveBps;
     *  "min8xImGap" (v2 @ d6d9c11 / dcf6996, issue #20; HISTORY, no live table): min(8 * maxMoveBps, imBps - mmBps);
     *  "imGap" (v2 @ 06b4f17): imBps - mmBps. See openSpreadCapBps.
     *  See matcherBand for what a matcher is handed. */
    openCap: "maxMove" | "min8xImGap" | "imGap";
    /** the bps value TradeWithMatcher writes into each matcher offer (u64 @40; the OracleAmm builds its 604 band from
     *  it, PropAMM its clamp): "maxMove" (r4 @ e3e534d; v2 up to d6d9c11): Market.maxMoveBps;
     *  "openCap" (v2 @ dcf6996): the core's opening cap, openSpreadCapBps. See matcherBandBps. */
    matcherBand: "maxMove" | "openCap";
    /** Liquidate's fee on the closed notional (maxFee = floor(notional * liqFeeBps / 1e4), always <= freeCap + legLock):
     *  "deficitScaled" (r4 @ e3e534d; v2 up to dcf6996): maxFee on a bankrupt leg, else min(max(deficit, maxFee / 4), maxFee);
     *  "flat" (v2 @ 06b4f17): maxFee. */
    liqFee: "deficitScaled" | "flat";
    /** who pays a winner's pending PnL once the market is not ACTIVE:
     *  "refresh" (r4; v2 up to dcf6996): RefreshLeg, pro rata floor(p * min(R, P+) / P+), once no raw basis is open
     *    (r4: also the owner-signed forceHaircut form);
     *  "claim" (v2 @ 06b4f17): nothing until ResolveMarket, then ClaimResolved (op 17) only. RefreshLeg optFlag 1 is 103. */
    windDownPayout: "refresh" | "claim";
    /** Op 13 / ForceClosePair wait for windDownSlot + exitWindow (117 before). false (v2 @ 06b4f17): no wait, the
     *  fields are not written. */
    exitWindow: boolean;
    /** where the funding of an UpdateOracle comes from:
     *  "builtIn" (r4; v2 up to dcf6996): the core computes it from fundingCfg + premiumEwma and rejects a caller's fundE6
     *    on a market with funding;
     *  "oracleSupplied" (v2 @ 06b4f17): the oracle authority passes (fundSign, fundE6) with the price, capped by
     *    oracleFundingCapE6; no premium tracking. */
    funding: "builtIn" | "oracleSupplied";
    /** the core emits log64 events (false: v2 @ 06b4f17 emits none) */
    coreEvents: boolean;
    /** Dex.version / nextPortfolioId, Portfolio.legCount / portfolioId, Market.exitWindow / windDownSlot / premiumEwma are
     *  written by the program. false (v2 @ 06b4f17): they read 0 and mean nothing. */
    deadFields: boolean;
    /** CreateMarket needs the creator's signature (account 4) and StartWindDown a signer (account 1). false (v2 @
     *  06b4f17): neither is read. */
    idleSigners: boolean;
  };
  /** opcodes that no longer exist per program (they fail `caps.deadOpError`) */
  removedOps: { core: readonly number[]; adapter: readonly number[]; oracleAmm: readonly number[] };
}
export const LEAN_ABI: Readonly<Record<LeanAbi, LeanAbiSpec>> = {
  r4: {
    abi: "r4", commit: "e3e534d", kScale: 1n,
    sizes: { dex: DEX_SIZE, market: MARKET_SIZE, adapterCfg: ADAPTER_CFG_SIZE, oracleAmmCtx: ORACLE_AMM_CTX_SIZE },
    dex: DexOff, mkt: { ...MktOff, deficitMode: 5 }, adapter: AdapterOff, amm: AmmOff,
    caps: { fronting: true, frontLoss: "atBankruptcy", insuranceLp: "coreShares", surplusBucket: true, mode0NeedsShortfall: false, minMmRequired: false, fundingBudget: "nonRewardShare", feeRouting: "rewardBps", deadOpError: 102, activeLegMinMargin: false, adlRounding: "ceil", zeroFundingWhenOff: false, windDownOnDeficit: false, badDebt: "deficitLatch", windDown: "pair", openCap: "maxMove", matcherBand: "maxMove", liqFee: "deficitScaled", windDownPayout: "refresh", exitWindow: true, funding: "builtIn", coreEvents: true, deadFields: true, idleSigners: true },
    removedOps: { core: [], adapter: [], oracleAmm: [] },
  },
  v2: {
    abi: "v2", commit: "08abab6", kScale: 10_000n,
    sizes: { dex: 136, market: 464, adapterCfg: 312, oracleAmmCtx: 1712 },
    dex: { // Layout.lean:104-121 @ a603814
      magic: 0, version: 4, vaultBump: 5, decimals: 6, allowFreeze: 7, quoteMint: 8, vaultPda: 40, nextMarketId: 72, nextPortfolioId: 80,
      vaultBalance: 88, totalCapital: 96, totalInsurance: 104, totalResidual: 112, totalRewards: 120, totalBuffer: 128,
    },
    mkt: { // Layout.lean:125-173 (MktOff @ a603814): the 1ec11db offsets (byte 5 and bytes 120..127 now reserved zero) + buffer @400, bufferAuth @408, cumFronted @440, cumRepaid @448, cumBadDebtPaid @456; totalInsShares @200 is reserved zero
      magic: 0, status: 4, maxFrontBps: 6, marketId: 8, dex: 16, oracleAuth: 48, markPrice: 80, lastOracleSlot: 88, windDownSlot: 96, exitWindow: 104,
      maxStaleness: 112, imBps: 128, mmBps: 136, liqFeeBps: 144, tradeFeeBps: 152, maxMoveBps: 160, maxOi: 168, realizedPool: 176,
      insurance: 184, totalPosPnl: 192, totalInsShares: 200, oiLong: 208, oiShort: 216, rawBasisLong: 224, rawBasisShort: 232, adlLong: 240, adlShort: 248,
      kLong: 256, kShort: 264, resolvedNum: 272, resolvedDen: 280, activeLegs: 288, minMm: 296, rewardAccrued: 304, rewardRecipient: 312,
      fundingCfg: 344, premiumEwma: 352, insFronted: 360, insuranceAuth: 368,
      buffer: 400, bufferAuth: 408, cumFronted: 440, cumRepaid: 448, cumBadDebtPaid: 456,
    },
    adapter: { // OracleAdapter.lean:68-89
      magic: 0, pdaBump: 4, feedType: 5, quoteFeedType: 6, flags: 7, percProg: 8, market: 40, feedAccount: 72, maxFeedAge: 104, maxConfBps: 112,
      fundingBpsPerStep: 120, feedOwner: 128, feedId: 160, quoteFeed: 192, quoteFeedOwner: 224, quoteFeedId: 256, ewmaAlphaBps: 288, ewmaPrice: 296, ewmaMaxDevBps: 304,
    },
    amm: { // OracleAmmMatcher.lean:67-92 @ 1ec11db (the per-slot layout AmmSlotOff is unchanged); dex @112 is new (was unused quote slots 6..7)
      magic: 0, status: 4, seq: 8, quotesBase: 16, quoteStride: 16, lpPfl: 80, dex: 112, baseSpreadBps: 144, reduceSpreadBps: 152, maxSkewBps: 160, paused: 168, allowedCount: 169,
      crossBetaBps: 170, toxicFlowMaxBps: 172, basisSurchargeBps: 174, allowedMarkets: 176, impactBps: 240, confMultBps: 248, maxUtilBps: 256,
      quadImpactBps: 264, volMultBps: 266, ewmaDecaySlots: 268, percolatorProg: 272, slotsBase: 304, slotStride: 176,
    },
    caps: { fronting: true, frontLoss: "atResolve", insuranceLp: "authWithdraw", surplusBucket: false, mode0NeedsShortfall: true, minMmRequired: true, fundingBudget: "fullFee", feeRouting: "allToReward", deadOpError: 123, activeLegMinMargin: true, adlRounding: "floor", zeroFundingWhenOff: true, windDownOnDeficit: false, badDebt: "buffer", windDown: "singleLeg", openCap: "imGap", matcherBand: "openCap", liqFee: "flat", windDownPayout: "claim", exitWindow: false, funding: "oracleSupplied", coreEvents: false, deadFields: false, idleSigners: false },
    removedOps: { core: [1, 3, 15, 18, 20], adapter: [2, 3, 4], oracleAmm: [1, 3] },   // 21 live core opcodes at 06b4f17: 0, 2, 4..14, 16, 17, 19, 21..25 // UpdateCreateFee, UpdateMarketAuth, ForceClosePair (d5d3ee7), TombstoneMarket (06b4f17), SweepSurplus | InitEwma, PushEwmaMark, BurnAdmin | Update, BurnOwner
  },
};
/** Market.kLong / kShort precision of an ABI (absent = r4, like every other abi default in this client). */
export const kScaleOf = (abi?: LeanAbi): bigint => LEAN_ABI[abi ?? "r4"].kScale;
/**
 * Core opening-spread cap in bps of the mark (applyExecSpread; error 130 beyond floor(mark * cap / 1e4)):
 *   r4 / v2 up to a603814: maxMoveBps;   v2 @ d6d9c11 / dcf6996: min(8 * maxMoveBps, imBps - mmBps);
 *   v2 @ 06b4f17 (Program.lean:1225-1228): imBps - mmBps.
 * This is the CORE's clamp. What a matcher is handed (and builds its own band from) is matcherBandBps.
 */
export function openSpreadCapBps(abi: LeanAbi, m: { maxMoveBps: bigint; imBps: bigint; mmBps: bigint }): bigint {
  const mode = LEAN_ABI[abi].caps.openCap;
  if (mode === "maxMove") return m.maxMoveBps;
  const eight = m.maxMoveBps * 8n, gap = m.imBps - m.mmBps;
  return mode === "imGap" || gap < eight ? gap : eight;
}
/**
 * The bps value the core hands a matcher for this market (offer u64 @40) — pass it as `maxMoveBps` to oracleAmmQuote /
 * matcherQuote / oracleAmmQuoteIx: r4 and v2 up to d6d9c11: Market.maxMoveBps; v2 since dcf6996: the opening cap
 * (06b4f17: imBps - mmBps).
 */
export function matcherBandBps(abi: LeanAbi, m: { maxMoveBps: bigint; imBps: bigint; mmBps: bigint }): bigint {
  return LEAN_ABI[abi].caps.matcherBand === "openCap" ? openSpreadCapBps(abi, m) : m.maxMoveBps;
}
export type LeanAccountClass = keyof LeanAbiSpec["sizes"];
/** The ABI whose `kind` account has exactly `size` bytes, or null (sizes are disjoint between ABIs). */
export function abiOfSize(kind: LeanAccountClass, size: number): LeanAbi | null {
  for (const a of LEAN_ABIS) if (LEAN_ABI[a].sizes[kind] === size) return a;
  return null;
}
/** Every size a `kind` account can have (for scans that must see both ABIs). */
export const abiSizes = (kind: LeanAccountClass): number[] => LEAN_ABIS.map((a) => LEAN_ABI[a].sizes[kind]);
/** The spec for `kind` at `size`; throws naming every known size when none matches. */
export function abiSpecForSize(kind: LeanAccountClass, size: number, what: string = kind): LeanAbiSpec {
  const a = abiOfSize(kind, size);
  if (!a) throw new Error(`${what}: bad size (${size} is not one of ${LEAN_ABIS.map((x) => `${LEAN_ABI[x].sizes[kind]} [${x}]`).join(", ")})`);
  return LEAN_ABI[a];
}
/** ABI a manifest declares: `abi` ("r4" | "v2"); absent = "r4" (every manifest written before the v2 port). */
export function manifestAbi(m: { abi?: unknown } | null | undefined): LeanAbi {
  const v = m?.abi;
  if (v === undefined || v === null || v === "") return "r4";
  if (v === "r4" || v === "v2") return v;
  throw new Error(`manifest abi "${String(v)}" is not one of ${LEAN_ABIS.join(", ")}`);
}
/** Refuse to run a manifest against a DEX of the other ABI (call at keeper start with the on-chain Dex account size). */
export function assertManifestAbi(m: { abi?: unknown } | null | undefined, dexSize: number): LeanAbiSpec {
  const want = manifestAbi(m), got = abiOfSize("dex", dexSize);
  if (got !== want) throw new Error(`manifest says abi "${want}" but its dex account is ${dexSize} B (${got ? `abi "${got}"` : "no known ABI"})`);
  return LEAN_ABI[want];
}
/** v2 ELFs per revision (V2_CODE_BY_REV). 06b4f17: ONLY percolator differs from dcf6996 (103,536 B 395fdd2f… -> 97,032 B 8526e422…); built from
 *  source with the lean-svm revision upstream now pins in lakefile.toml / lake-manifest.json, dd12ad9 (scripts/
 *  build-and-test.sh as shipped): sha256 == the V2_*_ELF_SHA256 constants of Percolator/Verify/MainnetFacts.lean for all
 *  9 production ELFs. HISTORY — dcf6996: percolator and oracle_amm_matcher differ from d6d9c11 (103,480 B c24f57ab… / 24,976 B 60a6cb98…),
 *  the other three are the d6d9c11 builds. d6d9c11: ALL five differ from a603814 although only Layout.lean / Program.lean changed: upstream's
 *  MainnetFacts.lean pins were produced with a NEWER lean-svm (percolator 128,912 B 54a6f00e… -> 103,480 B c24f57ab…).
 *  As built from source with lean-svm 2cf9ab1 (its head on 2026-12-07; the only revision that has
 *  LeanSVM.Verify.ChainLegSum, which ProofC_WindDownLiveness imports): sha256 == the V2_*_ELF_SHA256 constants in
 *  Percolator/Verify/MainnetFacts.lean for all 9 production ELFs. lean-svm f0de151 (the a603814 build's revision) compiles
 *  DIFFERENT ELFs for d6d9c11 (percolator 129,368 B 82fda8b5…) and cannot build the proofs; the docs still name 2d4ad2f.
 *  Never deploy an f0de151 / 2d4ad2f build against these pins. */
export type V2Program = "percolator" | "oracle_adapter" | "reward_module" | "insurance_module" | "oracle_amm_matcher";
export const V2_PROGRAMS: readonly V2Program[] = ["percolator", "oracle_adapter", "reward_module", "insurance_module", "oracle_amm_matcher"];
/** The v2 revisions this client runs against: "06b4f17" (round 5 as first deployed on mainnet), "08abab6" (06b4f17 +
 *  upstream #25 / #30; the LIVE mainnet round 5 since the in-place upgrade of 2026-12-07) and "8dc1bbe" (08abab6 with a
 *  new insurance_module, upstream #35 / #36 — see "8dc1bbe vs 08abab6" below). ONE layout table (LEAN_ABI.v2); what
 *  differs is V2_REV_CAPS and the ELFs.
 *
 *  8dc1bbe vs 08abab6 — ONLY insurance_module.so changes (15,824 B f9114dfc… -> 16,256 B 013d3dac…); percolator,
 *  oracle_adapter, reward_module and oracle_amm_matcher are BYTE-IDENTICAL. No account layout, opcode or error number
 *  changes. The module's rule changes (Percolator/InsuranceModule.lean):
 *    1. pool PDA seeds ["ins_pool", market, cooldownSlots u64 LE] (was ["ins_pool", market]): the cooldown InitPool
 *       stores is bound into the address CreateMarket pins as insuranceAuth, so a stranger who front-runs InitPool can no
 *       longer pick another cooldown (#36). InitPool's Allocate / Assign and Withdraw's CPI into core op 9 sign with these
 *       seeds, the cooldown read from the instruction data (InitPool) / from the pool account @8 (Withdraw).
 *    2. Deposit into a FRESH receipt (magic == 0) needs the receipt account's signature (MissingRequiredSignature
 *       otherwise): nobody can initialize somebody else's pre-allocated receipt (#35).
 *    3. Deposit needs Market.status == ACTIVE (101 invalidStatus; was: any status but TOMBSTONED) and
 *       insFronted <= floor((insurance + insFronted) * maxFrontBps / 10000) (103 invalidParams) — no late deposit under
 *       an over-cap front.
 *  NOT upgrade-compatible for an EXISTING pool: a pool created by <= 08abab6 code sits at the 2-seed address, the
 *  8dc1bbe Withdraw signs with the 3-seed derivation, so its CPI into core op 9 fails for every payout > 0 — the pool's
 *  cash is stranded for as long as the module runs 8dc1bbe, while Deposit (no PDA signature) still takes money. Shown
 *  on devnet: lean-devnet/8dc1bbe/README.md. NEVER upgrade a module in place that serves pools holding insurance;
 *  V2_REV_LATEST therefore stays "08abab6" (the live code) and 8dc1bbe is selected explicitly (V2_REV=8dc1bbe, new
 *  program ids).
 *
 *  42efdfa vs 8dc1bbe — the "Typed-DSL Core" (Percolator/Core/*.lean replaces Program.lean as the entrypoint) plus the
 *  fixes of upstream #42 / #45 / #46. ALL FIVE deployed ELFs are new because all five sources changed (the lean-svm pin
 *  moved 0bf0352 -> f9d2737, but the two modules whose source did not change, limit_matcher and ewma_oracle, still
 *  compile to their 8dc1bbe hashes). b81cc58 (the next upstream head: Program.lean deleted, proofs only) compiles the
 *  SAME ELFs. NO account layout, size, opcode, account list,
 *  instruction-data, error-number or PDA-seed change in the five deployed programs (lean-devnet/42efdfa/README.md has
 *  the diff); the rule changes are (V2_REV_CAPS):
 *    core (core-42efdfa.ts): coreMath "exactCeil" — D1 margins from ceil(rawB * oi / raw) + an ADL dust margin on an
 *      ADL-reduced side, remainder gates on floor(rawB * oi / raw); D2 the winner's K gains floor(oi * dK / raw);
 *      UpdateOracle nets price move and funding into ONE side payment (oracleNetPay); D3 a mode-0 liquidation that would
 *      leave a side under adl 1e6 winds the market down and closes only the bankrupt leg (adlMinWindDown). On a side
 *      that was never ADL-reduced (oi == rawBasis) all of it equals 08abab6.
 *    oracle_adapter: a HYBRID (after-hours) adapter needs the 328 B cfg (lastValidBaseSlot @312, lastBaseId @320); a
 *      312 B hybrid cfg fails every crank (adapterHybrid328). Non-hybrid 312 B cfgs are unchanged. InitAdapter refuses
 *      an all-zero pinned Pyth feed id (305).
 *    insurance_module: the receipt stores the exact deposit slot @80 (was padding) and the cooldown reads THAT
 *      (insReceiptSlot); a receipt written by older code reads 0 there, i.e. no cooldown left. Seeds as at 8dc1bbe.
 *    reward_module: InitReward only — quoteVault / targetEscrow / burnSink must have no delegate and no close
 *      authority, burnMode 0 refuses the native mint and a target mint with a freeze authority (rewardInitStrict).
 *    oracle_amm_matcher: accepts a 312 B or 328 B adapter cfg (was 312 B only).
 *  V2_REV_LATEST stays "08abab6"; 42efdfa is selected explicitly (V2_REV=42efdfa) or by the deployed code hash.
 *
 *  55c7815 vs 42efdfa (= b81cc58) — two source changes, two new ELFs (percolator, reward_module); oracle_adapter,
 *  insurance_module and oracle_amm_matcher are BYTE-IDENTICAL to 42efdfa. Nothing of the wire changes.
 *    core (liqSameSideGuard): a mode-0 liquidation on an ACTIVE market whose proportional OI cut takes the WHOLE
 *      remaining open interest (eff == minOi) while other legs of the liquidated leg's own side still hold raw basis
 *      winds the market down and closes only the bankrupt leg. 42efdfa (and 08abab6) zero both sides' OI there — every
 *      other position on both sides becomes a dead leg (the dust variant of upstream #46 that survives 42efdfa: it needs
 *      an ADL-reduced side whose OI is so small that the leg's ceiling is all of it).
 *    reward_module, InitReward ONLY: the target mint must have no freeze authority in EITHER burn mode (42efdfa:
 *      burnMode 0 only), and Token-2022 mints with the Pausable (26) or PermissionedBurn (28) extension are refused next
 *      to 6 / 12 / 14. Initialized reward cfgs are never re-checked: StartEpoch / SubmitBid / SettleEpoch / ClaimQuote
 *      are unchanged.
 *
 *  c1edaff vs 55c7815 (= e95f56f = 84f5c80, which only add proofs and move the lean-svm pin to b37b7af: same five ELFs)
 *  — ONE of the five deployed ELFs changes, oracle_amm_matcher (EwmaOracle changes too; we do not deploy it). No ctx
 *  layout, opcode or error change. The matcher's rule changes (OracleAmmMatcher.lean):
 *    - ammAdlNoSkew: a REDUCING fill on a market with an ADL haircut (the core passes isRamping bit 2) gets NO
 *      inventory-skew rebate (skew = 0; the taker pays the full reduceSpread). Without ADL: unchanged.
 *    - before a slot's FIRST authenticated fill (lastQuoteSlot == 0): InitOracleAmm seeds lastFeedPrice from the
 *      market's mark; a quote that is not an authenticated fill takes no vol jump from it and only re-syncs
 *      lastFeedPrice. A slot that has had a fill is quoted exactly as before.
 *
 *  2e5f160 vs c1edaff (lean-svm pin b37b7af -> 4effbd6; 2a53e07 / 5b3a5d5 in between rebuilt the c1edaff ELFs byte for
 *  byte) — TWO of the five deployed ELFs change, oracle_adapter and reward_module; percolator, insurance_module and
 *  oracle_amm_matcher are byte-identical. No layout, opcode, account list or error number changes. The two rules:
 *    - adapterFeedAgeCap (F3): InitAdapter refuses maxFeedAge > 9000 (MAX_ORACLE_STALENESS = the core's MAX_STALENESS)
 *      with 103 invalidParams. Init only: an initialized cfg is never re-checked and Crank reads the stored value.
 *    - rewardVirtBidsReject (F7): StartEpoch fails with 103 invalidParams when ceil(pot * reserveRateE6 / 1e6) >
 *      2^62 - 1 instead of storing the saturated value. Below that bound (every pot under 4.6e12 quote atoms at the
 *      maximum rate 1e12) virtBids is the same number as before; SubmitBid / SettleEpoch / ClaimQuote are untouched.
 *
 *  cac0572 vs 2e5f160 (= 220c05d; lean-svm pin 9d624a2, unchanged) — ONE of the five deployed ELFs changes,
 *  reward_module (EwmaOracle changes too; we do not deploy it). No layout, opcode or error number changes. The rule:
 *    - rewardInitTlvStrict (R6 F3), InitReward ONLY and only for a Token-2022 TARGET mint with extensions (mint data
 *      > 82 B): the TLV is walked by LeanSVM.Token2022; refused next to 6 / 12 / 14 / 26 / 28 are now also
 *      MintCloseAuthority 3, ConfidentialTransferMint 4, NonTransferable 9, InterestBearingConfig 10,
 *      ConfidentialTransferFeeConfig 16, ConfidentialMintBurn 24, ScaledUiAmount 25, every unknown type > 28, a bad
 *      TLV tail, and a 355 B mint. TransferFeeConfig 1 stays allowed. A classic SPL mint (82 B: wSOL) never enters
 *      the check. StartEpoch (the F7 rejection included) / SubmitBid / SettleEpoch / ClaimQuote have no diff. */
export type V2Rev = "06b4f17" | "08abab6" | "8dc1bbe" | "42efdfa" | "55c7815" | "c1edaff" | "2e5f160" | "cac0572";
export const V2_REVS: readonly V2Rev[] = ["06b4f17", "08abab6", "8dc1bbe", "42efdfa", "55c7815", "c1edaff", "2e5f160", "cac0572"];
export const V2_REV_LATEST: V2Rev = "08abab6";
/** 08abab6: built from the tarball of 08abab6 with the lean-svm revision its lakefile.toml / lake-manifest.json pin
 *  (0bf0352), scripts/build-and-test.sh as shipped. Upstream deleted Percolator/Verify/MainnetFacts.lean at this commit;
 *  the reference is now the ELF table of PROOFS.md (:88-99): our build equals it for all nine production ELFs.
 *  reward_module and insurance_module are BYTE-IDENTICAL to the 06b4f17 ELFs; percolator (+384 B), oracle_adapter
 *  (+320 B) and oracle_amm_matcher (+408 B) are new. */
export const V2_CODE_BY_REV: Readonly<Record<V2Rev, Readonly<Record<V2Program, { len: number; sha256: string }>>>> = {
  "06b4f17": {
    percolator: { len: 97_032, sha256: "8526e42287f30d959d2fddbf64063954d096ba31ea37677427aa35f73291dafc" },
    oracle_adapter: { len: 20_048, sha256: "aa40b29e832eca748e04271ed3cd5b28551b21d65cb2ef78c533e589a0715cba" },
    reward_module: { len: 23_560, sha256: "7f067ab8dfc04e8c7bd3ccbcdf996bd19b493b300cbb8f1298986a60755a279c" },
    insurance_module: { len: 15_824, sha256: "f9114dfcbe44acd451ae105ea9688d7fdd0b53f0252109cd6cff110d6a8071c2" },
    oracle_amm_matcher: { len: 25_248, sha256: "943a6756eb1386f7f65536186e83856a0eb2b815dc1edb3e72e8cab5ccc571e1" },
  },
  "08abab6": {
    percolator: { len: 97_416, sha256: "b5c6ff8bd87d29e3cb9e96205111a5640760aa0d5afeb3c98cb89f48dc7ad14f" },
    oracle_adapter: { len: 20_368, sha256: "2f060ed911f41335a72591ab2e8aaad83202739fa59a0310ebe4b27b2221a9ef" },
    reward_module: { len: 23_560, sha256: "7f067ab8dfc04e8c7bd3ccbcdf996bd19b493b300cbb8f1298986a60755a279c" },
    insurance_module: { len: 15_824, sha256: "f9114dfcbe44acd451ae105ea9688d7fdd0b53f0252109cd6cff110d6a8071c2" },
    oracle_amm_matcher: { len: 25_656, sha256: "1fb047e96e73f109af8399765e236987af47b9cdaa87098f3764fde1aa56f02f" },
  },
  // built from the tarball of 8dc1bbe with its pinned lean-svm 0bf0352 (/home/ubuntu/build-tree/8dc1bbe/0bf0352),
  // scripts/build-and-test.sh as shipped: == the ELF table of PROOFS.md at 8dc1bbe. Only insurance_module is new (+432 B).
  "8dc1bbe": {
    percolator: { len: 97_416, sha256: "b5c6ff8bd87d29e3cb9e96205111a5640760aa0d5afeb3c98cb89f48dc7ad14f" },
    oracle_adapter: { len: 20_368, sha256: "2f060ed911f41335a72591ab2e8aaad83202739fa59a0310ebe4b27b2221a9ef" },
    reward_module: { len: 23_560, sha256: "7f067ab8dfc04e8c7bd3ccbcdf996bd19b493b300cbb8f1298986a60755a279c" },
    insurance_module: { len: 16_256, sha256: "013d3dac31acab3f83adebb193c05a2058e91ec89b1feccf7f848de933e0ff2c" },
    oracle_amm_matcher: { len: 25_656, sha256: "1fb047e96e73f109af8399765e236987af47b9cdaa87098f3764fde1aa56f02f" },
  },
  // built from the tarball of 42efdfa with its pinned lean-svm f9d2737 (/home/ubuntu/build-tree/42efdfa/f9d2737),
  // scripts/build-and-test.sh as shipped. PROOFS.md at 42efdfa still carries the 8dc1bbe table (percolator.so ->
  // Percolator.Program, 97,416 B): upstream publishes NO hash for these ELFs, the only reference is this build.
  "42efdfa": {
    percolator: { len: 86_872, sha256: "60758b03a94858d2444a11398bc04cf3a28d28c70c9e012432a76d1baccf526e" },
    oracle_adapter: { len: 22_224, sha256: "2b94c0adf61de778e4ed596f401df5a9d114329bdf39da2dac293a87ae32d5a0" },
    reward_module: { len: 24_024, sha256: "8d12d590bf36f14d6a8b237fe518b302ed14199ab65ff421b0f5ea3f63659d93" },
    insurance_module: { len: 16_264, sha256: "59514756634c1b57434ef37ad046a23384f8551620fab38274538d8ebc533667" },
    oracle_amm_matcher: { len: 25_752, sha256: "f0c785d27c8a18936d78c70b46f6acc90d49224d470035cc08e03ba0aef8ca18" },
  },
  // built from the tarball of 55c7815 with its pinned lean-svm f9d2737 (/home/ubuntu/build-tree/55c7815/f9d2737)
  "55c7815": {
    percolator: { len: 86_944, sha256: "723105606b8e60285ef1186a20ac4f02583e14515cb58e329aac29d2a3bdc650" },
    oracle_adapter: { len: 22_224, sha256: "2b94c0adf61de778e4ed596f401df5a9d114329bdf39da2dac293a87ae32d5a0" },
    reward_module: { len: 24_040, sha256: "f30c0f6695b210072bee05fcb94ff51664050398f6318da6f2df913c403e9608" },
    insurance_module: { len: 16_264, sha256: "59514756634c1b57434ef37ad046a23384f8551620fab38274538d8ebc533667" },
    oracle_amm_matcher: { len: 25_752, sha256: "f0c785d27c8a18936d78c70b46f6acc90d49224d470035cc08e03ba0aef8ca18" },
  },
  // built from the tarball of c1edaff with its pinned lean-svm b37b7af (/home/ubuntu/build-tree/c1edaff/b37b7af)
  "c1edaff": {
    percolator: { len: 86_944, sha256: "723105606b8e60285ef1186a20ac4f02583e14515cb58e329aac29d2a3bdc650" },
    oracle_adapter: { len: 22_224, sha256: "2b94c0adf61de778e4ed596f401df5a9d114329bdf39da2dac293a87ae32d5a0" },
    reward_module: { len: 24_040, sha256: "f30c0f6695b210072bee05fcb94ff51664050398f6318da6f2df913c403e9608" },
    insurance_module: { len: 16_264, sha256: "59514756634c1b57434ef37ad046a23384f8551620fab38274538d8ebc533667" },
    oracle_amm_matcher: { len: 25_912, sha256: "f162e6926b2292fb54dfb71eb0fefe31c7d2f413ff7f4d74b4ab65ad7ab3156f" },
  },
  // ELF-only build of 2e5f160 with its pinned lean-svm 4effbd6 (/home/ubuntu/build-tree/2e5f160): oracle_adapter (+16 B)
  // and reward_module (-288 B) are new; the other three are the c1edaff ELFs byte for byte
  "2e5f160": {
    percolator: { len: 86_944, sha256: "723105606b8e60285ef1186a20ac4f02583e14515cb58e329aac29d2a3bdc650" },
    oracle_adapter: { len: 22_240, sha256: "7efbdbb49b3b5ab191c7b6021468124e26656bd371c91d76ca7211981b93fdbf" },
    reward_module: { len: 23_752, sha256: "c43da364ec6a78144d2327883983e2b5ab6a455e91036197d10ea6ac233dabfe" },
    insurance_module: { len: 16_264, sha256: "59514756634c1b57434ef37ad046a23384f8551620fab38274538d8ebc533667" },
    oracle_amm_matcher: { len: 25_912, sha256: "f162e6926b2292fb54dfb71eb0fefe31c7d2f413ff7f4d74b4ab65ad7ab3156f" },
  },
  // ELF-only build of cac0572 with its pinned lean-svm 9d624a2 (/home/ubuntu/build-tree/cac0572): reward_module
  // (+1,568 B) is new; the other four are the 2e5f160 ELFs byte for byte
  "cac0572": {
    percolator: { len: 86_944, sha256: "723105606b8e60285ef1186a20ac4f02583e14515cb58e329aac29d2a3bdc650" },
    oracle_adapter: { len: 22_240, sha256: "7efbdbb49b3b5ab191c7b6021468124e26656bd371c91d76ca7211981b93fdbf" },
    reward_module: { len: 25_320, sha256: "2adc384279c38235ad9b309cb73f709711f5f49ff4406c8f3e9b432a715828dd" },
    insurance_module: { len: 16_264, sha256: "59514756634c1b57434ef37ad046a23384f8551620fab38274538d8ebc533667" },
    oracle_amm_matcher: { len: 25_912, sha256: "f162e6926b2292fb54dfb71eb0fefe31c7d2f413ff7f4d74b4ab65ad7ab3156f" },
  },
};
/** The ELFs of the LATEST revision (what scripts/lean-v2-deploy.ts deploys). */
export const V2_CODE = V2_CODE_BY_REV[V2_REV_LATEST];
/** The rules that differ between the v2 revisions (see "08abab6 vs 06b4f17" and "8dc1bbe vs 08abab6"). The first three
 *  belong to percolator / oracle_adapter / oracle_amm_matcher (8dc1bbe == 08abab6 there: the same ELFs); the `ins*`
 *  ones belong to the insurance_module ALONE — read them for the revision of the deployed MODULE (its code hash,
 *  insModuleRevOfCode), never for the revision of another program. */
export const V2_REV_CAPS: Readonly<Record<V2Rev, {
  /** when the oracle adapter's crank passes funding: "inverted" (06b4f17: only on a market WITHOUT a cap, where the
   *  core rejects it — so never in practice) or "capped" (08abab6: on a market with a cap, clamped to the core's cap) */
  adapterFunding: "inverted" | "capped";
  /** Op 13 of a leg whose settlement leaves a shortfall needs every other open leg fresh + its Market trailing */
  op13Fresh: boolean;
  /** the OracleAmm ctx pins its LP portfolio (@80) and Op 2 quotes for that portfolio only */
  ammLpPin: boolean;
  /** insurance_module: the pool PDA seeds carry cooldownSlots (["ins_pool", market, cooldownSlots u64 LE]); InitPool
   *  creates and Withdraw signs for THAT address only — a pool at the other derivation cannot pay out under this code */
  insPoolSeedsCooldown: boolean;
  /** insurance_module: Deposit into a fresh receipt (magic == 0) needs the receipt's signature */
  insReceiptSigner: boolean;
  /** insurance_module: Deposit needs status ACTIVE (101) and insFronted <= NAV * maxFrontBps / 10000 (103) */
  insLateDepositGuard: boolean;
  /** core: how a leg on an ADL-reduced side is measured (core-42efdfa.ts CoreMath): "adlFloor" up to 8dc1bbe,
   *  "exactCeil" at 42efdfa (D1 margins / remainder gates, D2 winner credit) */
  coreMath: "adlFloor" | "exactCeil";
  /** core: UpdateOracle nets the price move and the funding into ONE side payment (42efdfa; two payments before) */
  oracleNetPay: boolean;
  /** core: a mode-0 liquidation that would leave a side with 0 < adl < 1e6 winds the market down (42efdfa D3) */
  adlMinWindDown: boolean;
  /** oracle_adapter: a hybrid (after-hours) cfg must be 328 B; a 312 B hybrid cfg cannot crank */
  adapterHybrid328: boolean;
  /** insurance_module: the receipt stores the exact deposit slot @80 and the withdraw cooldown reads it */
  insReceiptSlot: boolean;
  /** reward_module: InitReward refuses token accounts with a delegate / close authority, and burnMode 0 on the native
   *  mint or on a mint with a freeze authority */
  rewardInitStrict: boolean;
  /** core: a mode-0 liquidation that takes the whole remaining OI while its own side keeps other legs winds the market
   *  down instead of zeroing both sides' OI (55c7815) */
  liqSameSideGuard: boolean;
  /** oracle_amm_matcher: no inventory-skew rebate on a REDUCING fill while the market has an ADL haircut, and the
   *  first-fill rules of a fresh slot (c1edaff) */
  ammAdlNoSkew: boolean;
  /** oracle_adapter: InitAdapter refuses maxFeedAge > 9000 (2e5f160 F3; init only) */
  adapterFeedAgeCap: boolean;
  /** reward_module: StartEpoch REJECTS (103) a pot whose ceil(pot * reserveRateE6 / 1e6) exceeds 2^62 - 1 instead of
   *  saturating virtBids there (2e5f160 F7; rewardVirtBidsRejected) */
  rewardVirtBidsReject: boolean;
  /** reward_module: InitReward walks a Token-2022 target mint's TLV with LeanSVM.Token2022 and refuses the wider set
   *  of extensions (3, 4, 6, 9, 10, 12, 14, 16, 24, 25, 26, 28, unknown types, a 355 B mint) (cac0572 R6 F3; init only) */
  rewardInitTlvStrict: boolean;
}>> = {
  "06b4f17": { adapterFunding: "inverted", op13Fresh: false, ammLpPin: false, insPoolSeedsCooldown: false, insReceiptSigner: false, insLateDepositGuard: false, coreMath: "adlFloor", oracleNetPay: false, adlMinWindDown: false, adapterHybrid328: false, insReceiptSlot: false, rewardInitStrict: false, liqSameSideGuard: false, ammAdlNoSkew: false, adapterFeedAgeCap: false, rewardVirtBidsReject: false, rewardInitTlvStrict: false },
  "08abab6": { adapterFunding: "capped", op13Fresh: true, ammLpPin: true, insPoolSeedsCooldown: false, insReceiptSigner: false, insLateDepositGuard: false, coreMath: "adlFloor", oracleNetPay: false, adlMinWindDown: false, adapterHybrid328: false, insReceiptSlot: false, rewardInitStrict: false, liqSameSideGuard: false, ammAdlNoSkew: false, adapterFeedAgeCap: false, rewardVirtBidsReject: false, rewardInitTlvStrict: false },
  "8dc1bbe": { adapterFunding: "capped", op13Fresh: true, ammLpPin: true, insPoolSeedsCooldown: true, insReceiptSigner: true, insLateDepositGuard: true, coreMath: "adlFloor", oracleNetPay: false, adlMinWindDown: false, adapterHybrid328: false, insReceiptSlot: false, rewardInitStrict: false, liqSameSideGuard: false, ammAdlNoSkew: false, adapterFeedAgeCap: false, rewardVirtBidsReject: false, rewardInitTlvStrict: false },
  "42efdfa": { adapterFunding: "capped", op13Fresh: true, ammLpPin: true, insPoolSeedsCooldown: true, insReceiptSigner: true, insLateDepositGuard: true, coreMath: "exactCeil", oracleNetPay: true, adlMinWindDown: true, adapterHybrid328: true, insReceiptSlot: true, rewardInitStrict: true, liqSameSideGuard: false, ammAdlNoSkew: false, adapterFeedAgeCap: false, rewardVirtBidsReject: false, rewardInitTlvStrict: false },
  "55c7815": { adapterFunding: "capped", op13Fresh: true, ammLpPin: true, insPoolSeedsCooldown: true, insReceiptSigner: true, insLateDepositGuard: true, coreMath: "exactCeil", oracleNetPay: true, adlMinWindDown: true, adapterHybrid328: true, insReceiptSlot: true, rewardInitStrict: true, liqSameSideGuard: true, ammAdlNoSkew: false, adapterFeedAgeCap: false, rewardVirtBidsReject: false, rewardInitTlvStrict: false },
  "c1edaff": { adapterFunding: "capped", op13Fresh: true, ammLpPin: true, insPoolSeedsCooldown: true, insReceiptSigner: true, insLateDepositGuard: true, coreMath: "exactCeil", oracleNetPay: true, adlMinWindDown: true, adapterHybrid328: true, insReceiptSlot: true, rewardInitStrict: true, liqSameSideGuard: true, ammAdlNoSkew: true, adapterFeedAgeCap: false, rewardVirtBidsReject: false, rewardInitTlvStrict: false },
  "2e5f160": { adapterFunding: "capped", op13Fresh: true, ammLpPin: true, insPoolSeedsCooldown: true, insReceiptSigner: true, insLateDepositGuard: true, coreMath: "exactCeil", oracleNetPay: true, adlMinWindDown: true, adapterHybrid328: true, insReceiptSlot: true, rewardInitStrict: true, liqSameSideGuard: true, ammAdlNoSkew: true, adapterFeedAgeCap: true, rewardVirtBidsReject: true, rewardInitTlvStrict: false },
  "cac0572": { adapterFunding: "capped", op13Fresh: true, ammLpPin: true, insPoolSeedsCooldown: true, insReceiptSigner: true, insLateDepositGuard: true, coreMath: "exactCeil", oracleNetPay: true, adlMinWindDown: true, adapterHybrid328: true, insReceiptSlot: true, rewardInitStrict: true, liqSameSideGuard: true, ammAdlNoSkew: true, adapterFeedAgeCap: true, rewardVirtBidsReject: true, rewardInitTlvStrict: true },
};
/** The v2 revision a manifest's deployment runs: `commit` "08abab6" / "8dc1bbe" -> itself; every earlier v2 commit ->
 *  "06b4f17" (the predecessors share its rules). Throws on an r4 manifest. After an in-place program upgrade the
 *  manifest's `commit` must be rewritten — or use v2RevOfCode on the deployed program. */
export function manifestV2Rev(m: { abi?: unknown; commit?: unknown } | null | undefined): V2Rev {
  if (manifestAbi(m) !== "v2") throw new Error("manifestV2Rev: not a v2 manifest");
  if (m?.commit === "e95f56f" || m?.commit === "84f5c80") return "55c7815";   // proofs only / lean-svm b37b7af: the same five deployed ELFs (84f5c80 built)
  if (m?.commit === "220c05d") return "2e5f160";   // lean-svm pin 4effbd6 -> 9d624a2 + proofs: the same five deployed ELFs (built)
  if (m?.commit === "b81cc58") return "42efdfa";   // upstream's next head: Program.lean deleted, proofs only — the same eleven ELFs
  return m?.commit === "08abab6" || m?.commit === "8dc1bbe" || m?.commit === "42efdfa" || m?.commit === "55c7815" || m?.commit === "c1edaff" || m?.commit === "2e5f160" || m?.commit === "cac0572" ? m.commit : "06b4f17";
}
/** The revision whose `program` ELF has this sha256 (of exactly `len` code bytes), or null. Several revisions share an
 *  ELF (reward_module: all three; percolator / oracle_adapter / oracle_amm_matcher: 08abab6 == 8dc1bbe): the EARLIEST one
 *  is returned — the revisions that share a program's ELF share every rule of that program. */
export function v2RevOfCode(program: V2Program, sha256: string): V2Rev | null {
  for (const r of V2_REVS) if (V2_CODE_BY_REV[r][program].sha256 === sha256) return r;
  return null;
}
/** The insurance_module rules (V2_REV_CAPS ins*) of the module ELF with this sha256: "legacy" = the 06b4f17 / 08abab6
 *  module (2-seed pools, no receipt signer, no late-deposit guard), "8dc1bbe" = the #35 / #36 module; null = unknown code. */
export function insModuleRevOfCode(sha256: string): "legacy" | "8dc1bbe" | null {
  // 42efdfa: the 8dc1bbe rules (3-seed pools, receipt signer, late-deposit guard) + the exact deposit slot (insReceiptSlot)
  const r = v2RevOfCode("insurance_module", sha256);
  return r === null ? null : V2_REV_CAPS[r].insPoolSeedsCooldown ? "8dc1bbe" : "legacy";
}

/**
 * The on-chain funding guard (checkFundingCfg) as a client check; returns null when the program would accept, else why not.
 * The "irrecoverable" fee the budget is built from differs:
 *   r4 (e3e534d Program.lean:770-783): irrec = tradeFeeBps - floor(tradeFeeBps * rewardBps / 1e4)   (the NON-reward slice)
 *   v2 (1ec11db checkFundingCfg, unchanged since 4fcb8ac): irrec = tradeFeeBps   (the whole fee: all of it leaves to the reward pot; rewardBps
 *                                      does not exist and is ignored here)
 * v2 @ 06b4f17 (caps.funding "oracleSupplied"; checkFundingCfg :771-776): ONLY 1 <= maxFund8hBps <= 1000 — the other
 *   three fields are ignored by the program, no fee / decay / maxMove guard. (HISTORY: up to dcf6996 v2 budgeted the whole
 *   fee, irrec = tradeFeeBps, and also required tradeFeeBps <= 1000 and maxMoveBps <= 1500.)
 * r4: irrec > 0, 1 <= maxFund8hBps <= 1000, decaySlots >= 1, baseIntE6 <= maxFund8hBps * 100, deadbandE6 <= 50000,
 * max(maxFund8hBps, maxMoveBps) * decaySlots <= irrec * 72000. fundingCfg == 0 (off) always passes.
 * (So tradeFee 2 / maxMove 100 / decay 1440 — the live r4 markets' funding, grandfathered there from before the guard
 *  because their rewardBps is 10000 — is REJECTED by e3e534d and ACCEPTED by v2 exactly at the boundary: 100 * 1440 =
 *  144000 = 2 * 72000.)
 */
export function fundingCfgProblem(abi: LeanAbi, p: { fundingCfg: bigint; tradeFeeBps: bigint; maxMoveBps: bigint; rewardBps?: bigint }): string | null {
  const c = p.fundingCfg;
  if (c === 0n) return null;
  const baseInt = c & 0xffffn, deadband = (c >> 16n) & 0xffffn, maxFund = (c >> 32n) & 0xffffn, decay = (c >> 48n) & 0xffffn;
  if (LEAN_ABI[abi].caps.funding === "oracleSupplied") return maxFund < 1n || maxFund > 1000n ? "maxFund8hBps must be 1..1000" : null;
  const v2 = LEAN_ABI[abi].caps.fundingBudget === "fullFee";
  const rewShare = (p.tradeFeeBps * (p.rewardBps ?? 0n)) / 10_000n;
  const irrec = v2 ? p.tradeFeeBps : p.tradeFeeBps > rewShare ? p.tradeFeeBps - rewShare : 0n;
  const budget = irrec * 72_000n;
  if (v2 && p.tradeFeeBps > 1000n) return "tradeFeeBps > 1000";
  if (v2 && p.maxMoveBps > 1500n) return "maxMoveBps > 1500";
  if (irrec === 0n) return v2 ? "built-in funding needs tradeFeeBps > 0" : `irrecoverable fee tradeFeeBps ${p.tradeFeeBps} - reward share ${rewShare} is 0`;
  if (maxFund < 1n || maxFund > 1000n) return "maxFund8hBps must be 1..1000";
  if (decay < 1n) return "decaySlots must be >= 1";
  if (baseInt > maxFund * 100n) return "baseIntE6 > maxFund8hBps * 100";
  if (deadband > 50_000n) return "deadbandE6 > 50000";
  if (maxFund * decay > budget) return `maxFund8hBps ${maxFund} * decaySlots ${decay} = ${maxFund * decay} > budget ${budget} (irrecoverable fee ${irrec} bps * 72000)`;
  if (p.maxMoveBps * decay > budget) return `maxMoveBps ${p.maxMoveBps} * decaySlots ${decay} = ${p.maxMoveBps * decay} > budget ${budget} (irrecoverable fee ${irrec} bps * 72000)`;
  return null;
}
export const v2FundingCfgProblem = (p: { fundingCfg: bigint; tradeFeeBps: bigint; maxMoveBps: bigint }) => fundingCfgProblem("v2", p);

/**
 * v2 @ 06b4f17 UpdateOracle (:919-943): the largest fundE6 (quote atoms per unit of position, charged to the side
 * `fundSign` names: 0 = longs pay, 1 = shorts pay) the oracle authority may pass together with `newPrice` at `curSlot`.
 * 0 on an empty market or with fundingCfg == 0 (there any non-zero funding — or fundSign != 0 — is 104). Throws when
 * the price move itself is outside the clamp (104 before the funding is looked at).
 */
export function oracleFundingCapE6(m: { markPrice: bigint; maxMoveBps: bigint; fundingCfg: bigint; lastOracleSlot: bigint; oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint }, newPrice: bigint, curSlot: bigint): bigint {
  if (m.oiLong === 0n && m.oiShort === 0n && m.rawBasisLong === 0n && m.rawBasisShort === 0n) return 0n;
  const dt = curSlot - m.lastOracleSlot;
  const effMove = dt === 1n && m.maxMoveBps > 1n ? m.maxMoveBps >> 1n : m.maxMoveBps;
  const maxAllowed = (m.markPrice * effMove) / 10_000n;
  const diff = newPrice >= m.markPrice ? newPrice - m.markPrice : m.markPrice - newPrice;
  if (diff > maxAllowed) throw new Error(`oracleFundingCapE6: the move ${diff} exceeds the clamp ${maxAllowed}`);
  if (m.fundingCfg === 0n) return 0n;
  const maxFundE6 = ((m.fundingCfg >> 32n) & 0xffffn) * 100n, rem = maxAllowed - diff;
  const dtCap = dt < 720_000n ? dt : 720_000n;
  const byRate = dtCap <= 0n || rem === 0n ? 0n : (m.markPrice * (maxFundE6 * dtCap)) / (1_000_000n * 72_000n);
  return byRate < rem ? byRate : rem;
}
/**
 * Net funding a v2 market has paid since its creation, read from its K indices: quote atoms (E6) per 1.0 unit of
 * position, > 0 = the LONG side received it (the shorts paid), < 0 = the longs paid.
 *   kLong - K_ZERO = +(mark - initPrice + F) x K_SCALE,  kShort - K_ZERO = -(mark - initPrice + F) x K_SCALE
 * holds exactly while neither side was ever ADL-reduced (every UpdateOracle then moves both K by the same deltaK:
 * applySidePay with adl == ADL_ONE, oi == rawBasis), so F = (kLong - kShort) / (2 x K_SCALE) - (mark - initPrice).
 * `initPrice` = the CreateMarket price (manifest markets[sym].initPrice). null when an ADL haircut is or was active
 * (adl != ADL_ONE now, or the two K are no longer mirror images): the identity does not hold then.
 */
export function oracleFundingNetE6(m: { markPrice: bigint; kLong: bigint; kShort: bigint; adlLong: bigint; adlShort: bigint }, initPrice: bigint, kScale: bigint = LEAN_ABI.v2.kScale): bigint | null {
  const K0 = 1n << 62n, ADL1 = 1_000_000_000n;
  if (m.adlLong !== ADL1 || m.adlShort !== ADL1 || m.kLong - K0 !== K0 - m.kShort) return null;
  const d = m.kLong - K0;
  if (d % kScale !== 0n) return null;
  return d / kScale - (m.markPrice - initPrice);
}
/** v2 @ 06b4f17 fundingCfg: only the cap is read (bits 32..47). */
export function packFundingCapV2(maxFund8hBps: number): bigint {
  if (!Number.isInteger(maxFund8hBps) || maxFund8hBps < 1 || maxFund8hBps > 1000) throw new RangeError("packFundingCapV2: maxFund8hBps must be 1..1000");
  return BigInt(maxFund8hBps) << 32n;
}

/** a + b mod 2^64 — how the program advances Market.cumFronted / cumRepaid / cumBadDebtPaid (plain UInt64 addition:
 *  the counters WRAP, nothing reads them on chain). */
export const wrapAdd64 = (a: bigint, b: bigint): bigint => (a + b) & ((1n << 64n) - 1n);
/** counter delta `after - before` mod 2^64: the amount that flowed between two reads of a wrapping counter (exact as
 *  long as less than 2^64 atoms flowed in between). Never compare the raw values with < / >. */
export const wrapSub64 = (after: bigint, before: bigint): bigint => (after - before) & ((1n << 64n) - 1n);
/**
 * v2 @ a603814 front-counter identity: insFronted + cumRepaid == cumFronted (mod 2^64) on every ACTIVE / WINDDOWN market
 * (upstream Promises.front_counter_exact_until_resolution_trace). null = holds, or the market is RESOLVED / TOMBSTONED
 * (ResolveMarket zeroes insFronted without touching the counters: the unpaid front is then cumFronted - cumRepaid).
 */
export function frontCounterProblem(m: { status: number; insFronted: bigint; cumFronted?: bigint; cumRepaid?: bigint }): string | null {
  if (m.cumFronted === undefined || m.cumRepaid === undefined || m.status > 1) return null;
  return wrapAdd64(m.insFronted, m.cumRepaid) === m.cumFronted ? null
    : `insFronted ${m.insFronted} + cumRepaid ${m.cumRepaid} != cumFronted ${m.cumFronted} (mod 2^64)`;
}
