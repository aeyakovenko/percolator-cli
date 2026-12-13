"""MATRIX rows: one per user action (journey/rows.jsonl ids), with the proof columns written by hand below.
Run: python3 -I matrix-rows.py journey/rows.jsonl > matrix-table.txt   (the signature / code comes from rows.jsonl)
Columns: id(s) | user | result + signature or code | normal? | reverse path | governing theorem(s) file:line at bec5e1c |
money+profit back? (PROVEN only if a theorem fixes the payout AMOUNT) | verdict PROVEN / PARTIAL / GAP.
All paths are under Percolator/Verify/ of percolator-lean bec5e1c."""
import json, sys
rows = {}
for l in open(sys.argv[1]):
    r = json.loads(l); rows[r["id"]] = r
def res(i):
    r = rows.get(i)
    if r is None: return "(not run)"
    if r.get("note"): return "NOTE (see text)"
    if "expect" in r:
        c = r.get("code") if r.get("code") is not None else r.get("err")
        return ("LANDED " if r.get("landed") else f"REFUSED {c} ") + (r.get("sig") or "")
    return ("OK " + (r.get("sig") or "")) if r.get("ok") else f"FAIL {r.get('code') or r.get('err')} (preflight, no sig)"

# theorem shorthands (file:line verified at bec5e1c)
T = dict(
 dep="handleDepositCollateral_spec TypedVaultSpecs.lean:1294 (holds only if the call succeeds)",
 wflat="op7_withdraw_constructive TypedOutageExit.lean:156 (all legs flat; token amount)",
 wflatG="multiDex_core_flat_withdraw_from_genesis TypedMultiDexUnscopedExit.lean:167",
 wopen="op7_withdraw_open_multiLeg_live_constructive TypedWithdrawOpenMultiLeg.lean:1239 (open legs, live oracle; token amount)",
 close19="op19_closeAccount_dispatch_exists TypedCloseAccountExists.lean:959 (capital=lockedMm=IM=MM=0, legs flat)",
 tlimit="handleTradeWithMatcher_binds_limit_and_buy TypedCoreExactRules.lean:1073 (SAFE: fill <= maxQty, price within limit)",
 tim="handleTradeWithMatcher_h2b_im_enforced TypedTradeWire3.lean:3170 (SAFE: opening leg passes IM)",
 rclose="dispatch_matcher_reducing_multi_exists TypedReduceOnlyMultiLegDispatch.lean:2141 (ONLY taker-short buys from a long LP, mode 4, k=1, noAdl both sides :1990-1991, takerIsLong=1 :2162)",
 rcloseK="tradeNettedCore_reducing_multi_exists TypedReduceOnlyMultiLegDispatch.lean:833 (kernel; multiGate: payer post-IM :251-283; noAdl close cap)",
 refr="dispatch_refreshLeg_active_exists TypedLiveRefresh.lean:510 (existence; RefreshPost :445 fixes lastRefreshSlot + sibling frame only)",
 win="winner_exists TypedLiveRefresh.lean:131 (kernel Payout :29: pool/fronted capital += pp, or deferred)",
 liqSafe="handleLiquidate_trigger_and_exact_fee TypedCoreExactRules.lean:705 + handleLiquidate_rejects_healthy_victim :774 (SAFE)",
 liqHead="undercollateralized_portfolio_admits_liquidation TypedLiqMode1Chain.lean:580 (Mode1Data :33-65 noCapital, noLock, noFee, kfree; Mode0Conditions TypedLiqForwardHelpers.lean:861-867 noLock, noBuffer, noFee, other legs flat)",
 liqMulti="multiLeg_equity_below_mm_liquidation_complete TypedLiqMultiLegComplete.lean:1574 (#129) / multiLeg_mode1_general_constructive TypedLiqMultiLegCover.lean:1819 (feeLive :1004 assumed; fee-0 witness :2914)",
 fee0="mode0_handleLiquidate_zero_fee TypedLiqBankruptcyFee.lean:257 (mode 0 => fee 0)",
 pvDep="dispatch_spot_no_dilution_final_nav TypedVaultDepositNavPost.lean:1715 (SAFE: no dilution; holds only if the call succeeds)",
 pvReq="compiled_pv_requestWithdraw_locks_timer_and_cap TypedVaultAmmRewards.lean:77 (holds only if the call succeeds)",
 pvWd="vault_withdraw_delayed_dispatch_general TypedVaultOpenTrailGeneral.lean:2441 (token amount min(live,cap); premises WithdrawSafety, GeneralOp7TrailHyps, coreDispatchAtSlot)",
 insWd="handleWithdrawK_end_to_end TypedCoreCpiDischarge.lean:7723 (token amount min(floor(b*X/S), floor(b*cap/pending)), kind 0 and 1)",
 insMin="handleWithdrawK_minPayout_enforced TypedInsWithdrawMinPayout.lean:92 / handleWithdrawK_rejects_below_minPayout :223",
 insReq="ins_requestWithdraw_dispatch_exists TypedInsRequestCloseExists.lean:779",
 insClose="handleCloseReceipt_exists TypedInsRequestCloseExists.lean:72",
 insCancel="compiled_cancelWithdraw_resets_start_slot TypedInsuranceSpecs.lean:1528 (holds only if the call succeeds; NO existence)",
 insDep0="compiled_deposit_pricing_and_cpi TypedInsuranceSpecs.lean:958 (kind 0: minted = floor(amt*S/(I+F)))",
 insDep1="compiled_bufferDeposit_fair TypedCorePoolNavComplete.lean:1342 (kind 1: no overmint only; NO minted-share formula)",
 poolNav="history_pool_nav TypedCorePoolHistoryProjection.lean:650 ((I+F)/S monotone before resolve; CPI contract assumed)",
 rClaim="handleClaimQuote_exists TypedRewardClaimTail.lean:1206 (token amount floor(Q*b/(B+Bvirt)))",
 rSettle="handleSettleEpoch_exists TypedRewardSettleAndTrace.lean:2874 (burn arm: burn CPI assumed) + #130",
 ni="open_owner_scoped_history_delta TypedOpenOwnerScopedHistory.lean:93 (rule-bounded NI for open portfolios; refresh case = 'settleAndRefreshLeg ran', TypedOpenOwnerScopedNi.lean:1152-1176)",
)
G = []  # (group title, [(ids, user, normal, reverse, theorem, money, verdict)])
def g(title, items): G.append((title, items))

g("B1 trader: deposit / withdraw when flat / close account / reopen", [
 (["TA.open", "TB.open", "VE.open", "VD.open", "KI.open", "AX.open", "RB.open", "TW.open"], "users", "Y", "withdraw (flat or within IM) + CloseAccount", T["dep"], "deposit credit exact if it lands (spec)", "PROVEN (SAFE); entry"),
 (["AD.exit.withdraw-all", "VE.exit.withdraw-all", "TB.exit.withdraw-all", "TA.exit.withdraw-all", "AD.exit2.withdraw-all"], "axel/vera/tara", "Y", "-", T["wflat"] + "; " + T["wflatG"], "PROVEN: token amount = requested (all capital)", "PROVEN"),
 (["AD.exit.close-account", "VE.exit.close-account", "TB.exit.close-account", "TA.exit.close-account", "AD.exit2.close-account"], "users", "Y", "reopen (AD.reopen)", T["close19"], "rent refund exact", "PROVEN"),
 (["AD.reopen"], "axel", "Y (re-create the same address)", "withdraw + close again (AD.exit2.*)", "none for close->re-init (handleCloseAccount_guard_spec TypedCloseAccountExists.lean:436 writes DEAD; runtime purge not modelled)", "the re-deposit came back exact (3.000000) by B1 flat-withdraw", "PARTIAL (runtime boundary; not reported)"),
])
g("B2 trader: open / add / partial close / cross / withdraw with legs open / close / profit", [
 (["TA.long-BTC", "TA.add-long-BTC", "TA.short-ETH-cross", "TA.add-short-ETH", "TB.short-BTC.0", "VE.short-BTC.0", "VD.short-BTC.0", "VD.long-ETH.0", "TW.short-ETH.0", "AXW.long-BTC.0"], "users", "Y", "close against the AMM (reducing fill) then withdraw", T["tlimit"] + "; " + T["tim"] + "; open/add existence: none (only PureTradeCore fixtures)", "n/a (entry)", "PROVEN (SAFE); entry existence out of scope (counterparty)"),
 (["TA.partial-close-BTC"], "tara", "Y", "-", T["rcloseK"] + "; dispatch: " + T["rclose"], "no capital amount in the conclusion", "GAP (taker SELLS against a short LP: not composed at dispatch) -> finding F2"),
 (["TA.withdraw-too-much"], "tara", "mistake", "smaller withdraw", T["wopen"] + " (refusal side: IM gate)", "-", "PROVEN (refused 107 as the IM rule says)"),
 (["TA.withdraw-5"], "tara", "Y", "deposit back", T["wopen"], "PROVEN: token amount = 5.000000", "PROVEN"),
 (["TA.close-BTC.0", "TA.close-BTC.1"], "tara", "Y (close a winning LONG; BTC long side ADL'd since K3: oiLong 21523 != rawBasisLong 22883)", "-", T["rclose"], "no theorem (taker sells + ADL'd market + mode 1)", "GAP -> finding F2"),
 (["TA.close.close.ETH.0", "TA.close.close.ETH.1"], "tara", "Y (close the short ETH leg: taker BUYS from the long LP, mode 4, ETH never ADL'd)", "-", T["rclose"], "market post-state only; no capital amount", "PARTIAL (shape covered; amount not)"),
 (["TA.exit.withdraw-all"], "tara", "Y: principal + profit (200 in, 5 + 209.296429 out = +14.296429)", "-", T["wflat"] + "; profit realisation: " + T["refr"] + "; " + T["win"], "withdraw amount PROVEN; that capital includes the realised PnL: kernel-level only (Payout), not at dispatch (RefreshPost has no capital clause)", "PARTIAL -> finding F4"),
 (["TB.close.close.BTC.0"], "tara", "Y (remainder after a partial takeover)", "-", T["rcloseK"] + " (dispatch shape: taker-short buy vs long LP? no: LP is SHORT BTC here -> taker buys from a short LP = LP increases; not the composed shape)", "-", "PARTIAL"),
 (["VD.exit.partial-close-ETH-small"], "vlad", "Y (reduce a long between MM and IM)", "top up to IM, or one full close", T["rcloseK"] + " multiGate premise = the code's own IM gate", "-", "PROVEN-as-designed (107 = requirePortfolioIm); not a gap"),
 (["VD.exit.partial-close-ETH-maxfill", "VD.exit.close-ETH-mode1"], "vlad", "Y", "-", "AMM inventory cap 602", "-", "out of scope (counterparty)"),
])
g("B3 liquidation (keeper kim, flash keeper) and the liquidated users' exits", [
 (["X1.edge-VB-mode0", "X2.edge-VB-mode1"], "axel", "Y (liquidate exactly at maintenance)", "-", T["liqSafe"], "-", "PROVEN (refused 116)"),
 (["K1.vera-mode0", "K5.vlad-BTC-mode0"], "kim", "Y", "use mode 1", T["liqSafe"], "-", "PROVEN (103: solvent => takeover only)"),
 (["K2.vera-mode1"], "kim", "Y (single leg, capital 0, lockedMm 4.067330, liqFeeBps 50)", "victim: withdraw the rest (VE.exit.*); keeper: unload (KI.unload.*)", T["liqHead"], "keeper fee 0.978571 received; no existence theorem with fee > 0", "GAP -> finding F1"),
 (["K3.VB-mode0-bankrupt"], "kim", "Y (single leg bankrupt; buffer 49.617888 funded, liqFeeBps 50, lockedMm 1.7935)", "-", T["liqHead"] + "; " + T["fee0"], "fee 0 PROVEN (fee0)", "GAP (existence) -> finding F1"),
 (["K4.VB-again"], "kim", "mistake", "-", "-", "-", "refused 125 (no leg)"),
 (["FL1.flash-taraB-full", "FL2.flash-taraB-2985"], "kim(flash keeper)", "Y (one-tx takeover + close + withdraw + repay; RonTYyTg...)", "-", T["liqHead"] + " (fee > 0, lockedMm > 0)", "keeper net +0.600209", "GAP -> finding F1"),
 (["K6.vlad-BTC-mode1"], "kim", "Y (two legs, capital 0.741523 > 0, BOTH legs below MM)", "victim keeps ETH leg; exit by close / top-up", T["liqMulti"], "fee 0.987574", "GAP -> DUPLICATE #129 (new devnet evidence)"),
 (["K7.vlad-ETH-mode1"], "kim", "Y", "-", T["liqSafe"], "-", "PROVEN (116 after the BTC takeover)"),
 (["VE.exit.withdraw-all", "TB.exit.withdraw-all"], "vera/tara", "Y (what is left after liquidation)", "-", T["wflat"], "PROVEN: amount = all remaining capital", "PROVEN"),
 (["KI.unload.close.BTC.0", "KI.unload.close.BTC.1"], "kim", "Y (unload the taken-over SHORT BTC: buy from the SHORT LP)", "-", T["rclose"] + " (LP short: not the composed shape)", "-", "PARTIAL"),
])
g("B4 vault LP (lars)", [
 (["VL.1.deposit", "VL.2.deposit", "WV.deposit"], "lars", "Y (VL.2 during the BTC/ETH move)", "request + withdraw", T["pvDep"] + "; existence: fixture only (TypedVaultDepositWitnessFinal.lean:1164)", "no-dilution PROVEN; own mint not pinned", "PARTIAL"),
 (["VL.3.request", "WV.request"], "lars", "Y (vault holds open legs)", "cancel / withdraw after delay", T["pvReq"], "cap = NAV at request", "PARTIAL (no existence)"),
 (["VL.0.withdraw-early", "VL.0b.withdraw-early"], "lars", "mistake", "wait", "-", "-", "refused 514 (first try was a client account-list artifact)"),
 (["VL.3.withdraw"], "lars", "Y (400 in, 386.305517 out = predicted = cap; the vault's LP legs lost on the moves)", "-", T["pvWd"], "token amount = min(live, cap) PROVEN under its premises (realised NAV only)", "PARTIAL (premises not reachable-derived: WithdrawSafety, GeneralOp7TrailHyps; Clock-in-CPI = runtime boundary)"),
])
g("B5 insurance / buffer LPs (ines, bea), axel's deposit before a repay", [
 (["FI.deposit", "FIB.deposit", "WI.deposit", "FA.deposit"], "ines/axel", "Y (FI / FA while ETH insurance fronted $52.25)", "request + withdraw", T["insDep0"], "minted == predicted floor(amt*S/(I+F)) on every row", "PROVEN (amount internal)"),
 (["FB.deposit", "FBB.deposit", "WB.deposit"], "bea", "Y", "request + withdraw", T["insDep1"], "minted == amt*S/B on chain, but NO theorem fixes the depositor's mint", "GAP -> finding F5"),
 (["FI.request", "FB.request", "FIB.request", "FBB.request", "FA.request", "WI.request", "WB.request", "WI2.request"], "ines/bea/axel", "Y", "cancel / withdraw", T["insReq"], "exitCap formula", "PROVEN"),
 (["FI.withdraw-unrequested"], "ines", "mistake", "request first", "exitCapLimit guard (InsuranceModule.lean:612-624)", "-", "refused 511"),
 (["FI.wd-min-cap", "WI.wd-min-cap-fronted"], "ines", "Y (minPayout = cap while fronted)", "wait for the repay (FK.repay) then withdraw", T["insMin"], "refusal with no writes PROVEN", "PROVEN"),
 (["FB.wd-min-pred+1", "FBB.wd-min-pred+1", "FBB.wd-min-cap"], "bea", "Y", "lower minPayout", T["insMin"], "-", "PROVEN (515; FB.wd-min-pred+1 hit 513 timer first)"),
 (["FB.wd-min-pred", "FBB.wd-min-pred", "FI.wd-min-cap-2", "FIB.wd-min-cap", "FA.wd-min-cap", "WB.wd-min-cap"], "ines/bea/axel", "Y", "-", T["insWd"] + "; " + T["poolNav"], "PROVEN: paid == predicted on every row (FBB 29.770732 = 30 x 49.617888/50 after VB's bad debt)", "PROVEN"),
 (["FB.close", "FI.close", "FBB.close", "FA.close"], "ines/bea/axel", "Y", "-", T["insClose"], "rent", "PROVEN"),
 (["WI.cancel", "WI.cancel-twice"], "ines", "Y (re-queue later; the only way to collect NAV growth after a request)", "re-request (WI2.request)", T["insCancel"], "-", "GAP (no existence) -> finding F6"),
 (["WI.request-twice-guard"], "bea", "hostile", "-", "ins*_requires_owner_signer", "-", "refused 111"),
])
g("B6 reward bidder (rob)", [
 (["R1-BTC.start-epoch"], "rob", "Y", "trade fees first", "none (StartEpoch existence)", "-", "refused 408 belowMinBatch (stated)"),
 (["R2-BTC.start-epoch", "R2-BTC.bid"], "rob", "Y", "claim after settle", "none (StartEpoch / SubmitBid existence); compiled_bid_measured_credit TypedRewardFullTrace.lean:321", "-", "PARTIAL (entries)"),
 (["R2-BTC.claim-early", "R2-BTC.settle-early"], "rob", "mistake", "wait endSlot", "-", "-", "refused 410"),
 (["R2-BTC.settle"], "rob", "Y", "-", T["rSettle"], "-", "PARTIAL -> DUPLICATE #130"),
 (["R2-BTC.claim"], "rob", "Y", "-", T["rClaim"], "PROVEN: paid 1.024915 == floor(Q*b/(B+Bvirt))", "PROVEN (given settle, #130)"),
 (["R2-BTC.claim-twice"], "rob", "mistake", "-", "no double claim (receipt closed)", "-", "refused IllegalOwner"),
])
g("B7 keeper / B8 hostile order", [
 (["FK.repay-refresh-loser", "FK2.repay-refresh-vlad-BTC"], "kim", "Y (refresh someone else's LOSING leg: repays the front)", "-", T["refr"] + "; " + T["ni"], "front repay amount: no dispatch theorem", "PARTIAL -> finding F4"),
 (["XF.refresh-winner-taraW-ETH", "XF.refresh-winner-cross-ETH"], "axel", "hostile order (winners before losers): fronted $41.51 from ETH insurance", "losers' refresh / wind-down clear repays", T["refr"] + "; " + T["win"] + "; " + T["ni"], "winner's capital += pp kernel-level only", "PARTIAL -> finding F4"),
 (["AD.dust-long", "AD.dust-short"], "axel", "Y (1-unit legs)", "close", T["tlimit"], "round trip cost 96 atoms", "PROVEN (SAFE)"),
 (["FA.deposit", "FA.wd-min-cap"], "axel", "hostile (deposit while fronted, right before the repay)", "-", T["insDep0"] + " (mint at I+F) + " + T["insWd"], "no gain: 50 in, 50 out", "PROVEN"),
])

out = []
for title, items in G:
    out.append("-" * 117); out.append(title); out.append("-" * 117)
    for ids, user, normal, rev, thm, money, verdict in items:
        out.append(f"* {', '.join(ids)}  [{user}]")
        for i in ids:
            out.append(f"    {i:<34} {res(i)}")
        out.append(f"    normal?  {normal}")
        out.append(f"    reverse  {rev}")
        out.append(f"    theorem  {thm}")
        out.append(f"    money+profit back?  {money}")
        out.append(f"    VERDICT  {verdict}")
print("\n".join(out))
cnt = {}
for _, items in G:
    for it in items:
        v = it[6].split()[0]
        cnt[v] = cnt.get(v, 0) + 1
print("\nverdict counts (matrix rows, before the wind-down section):", cnt)
