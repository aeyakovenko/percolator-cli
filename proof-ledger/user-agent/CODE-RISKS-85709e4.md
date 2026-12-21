# Code-risk leads vs DEPLOYED round 16 (85709e4) — verified 2026-12-21

Source: `git show 85709e4:<path>` (paths below are @85709e4). "main" = origin/main **d6225654** in the read clone. The verdict cites 47ccb3a; this note did not check 47ccb3a.
Devnet: frozen ELFs (sha == pins-85709e4.json: core a79323f1, insurance 6602dad3) on FRESH ids: core `4XTvXBaK…`, insurance `BFen9A81…`.
Evidence: `lean-devnet/code-risks-85709e4/` (deploy.txt, lead5.ts/rows, lead3.ts/rows, mainnet-read.txt: read only, slot 484203234).
**Bottom line:** no lead takes third-party funds at r16 state. One lead is a real, small take vector against the prize (lead 5). One lead is a real client footgun (lead 3). Leads 1, 2 and 4 are by design. Lead 6 is known, already fixed on main, and unreachable or liveness-only at r16.

## 5. Per-leg liquidation health on the cross prize — REAL (devnet-reproduced; small take on r16)
- Path: `Core/TradeAndLiqOps.lean:253-254`: `eq = freeCap + legLock + leg.posPnl; require (shortfall > 0 || eq < legMm)`.
  - Siblings are only required to be fresh (`checkAllLegsFreshLoop … false`, :250). Their `posPnl` never enters the test.
  - `syncLegMargins` (`Kernels.lean:560-611`) caps every sibling lock at that sibling's MM. So the per-leg test differs from portfolio health ONLY by the siblings' unrealized `posPnl`.
  - That `posPnl` stays unrealized when `realizeWinnerPnl` (`Kernels.lean:655-689`; non-ACTIVE return :662) finds `R < P+` and `R + availIns < P+`. The check is all-or-nothing on the market aggregate. It also stays unrealized when the sibling market is not ACTIVE.
  - Anyone can inflate `P+`: refresh a self-trade winner and leave its loser unrefreshed (RefreshLeg is permissionless and single-leg).
- README §6 promises only "a position below maintenance after settlement", i.e. per position. The code matches the README, but it is not portfolio health.
- Devnet A/B (same prices, IM 500 / MM 250 / liqFee 50 / maxFront 5000, ME insurance $50). Twin victims V and V2: $25, long MB 2 + short ME 2. Both marks fell 9%.
  - **A (attack):** refresh only the attacker's ME winner (P+ $27 > R 0 + availIns $25) `38MLCDJR…`.
    - V then reads equity **$25.00 ≥ totalIm $18.20 > totalMm $9.10** (ME posPnl $18 unrealized). MB per-leg equity is $2.45 < MM $4.55 (`AMxTN8zZ…`).
    - The keeper-shaped mode-1 takeover of V's MB leg **LANDED** `hQZYENXX…`: fee $0.91 to the liquidator, MB leg gone, ME short left naked.
  - **B (control):** refresh the ME losers `3Traewxe…` (R $63 ≥ P+). V2's gain realizes into capital (MB per-leg equity $20.45). The same takeover fails **116 positionHealthy** `44o98qZb…`.
- r16 sizing (mainnet read):
  - Prize: free capital $120.31; BTC MM $73.22 on about $2.93k notional; ETH and BTC insurance $637.78 each; F = 0, so availIns = $318.89.
  - Needed: a correlated adverse move of about 4.1% on BTC, with ETH moving with it (the portfolio stays healthy). The attacker must also hold more than about $320 of pending ETH-winner PnL to block fronting. On a 4% move that is about an $8k self-trade pair (about $800 margin, returned), plus IM to absorb the BTC long.
  - Take = liqFee 50 bps × BTC notional ≈ **$15**, capped by free + lock. Prize side effect: its hedge is removed.
  - The WINDDOWN-sibling variant needs the $637.78 ETH buffer drained or a stale Pyth feed. That is not cheap.
- Severity: prize only, about $15 per leg plus de-hedging. No LP or trader principal is lost (the takeover is at mark). Present in main: `Core/Impl/LiquidateDsl.lean:101,359` uses the same test. Open item B-a.

## 3. Insurance minPayout read only at ix.len == 17 — REAL (client footgun; devnet-reproduced)
- Path: `InsuranceModule.lean:682` `if ix.len == 17 then … else 0`, while the length gate at :649 is `>= 9`. Deposit uses `>= 17` (:533).
- Devnet ($10 deposit, half burned, minPayout 2^63): the 17-byte form fails **515** `5481e1RB…`. The same bytes + 1 trailing byte **LAND**, paying $4.9995 `5U2oueKw…`.
- Severity: only clients that pad the ix lose the slippage guard. Our CLI sends exactly 17 B (`insurance-module.ts:189`). Present in main: `InsuranceModule.lean:787` `branch (ixL == 17)`.

## 1. Vault exit gate strands the last LPs while AMM inventory is open — BY DESIGN (bounded liveness)
- Path: `PercolatorVault.lean:1342-1345` `payout == 0 || postIm == 0 || postIm <= postEq/5`, applied by Op 3 (:1446) and Op 9 (:1884). This is the documented #52 F14a / #59 exit gate.
- Op 7 only asks the matcher for reduce-only (`RequestAmmExit`). Nothing force-closes counterparties. The only way to wind down an active market is a stale oracle (`SimpleOps.lean:272-284`).
- So 5 × totalIm of LP equity waits until the inventory is reduced: other traders take it reduce-only, or the counterparty closes or is liquidated. Every perp LP faces this; it is not a loss. A zero-payout burn skips the gate.
- r16: vault equity $3,711.62, 5 × IM $1,580.91, about **$2,130.71 withdrawable now**. The counterparty is our own prize. **The only vault receipt is ours** (funder A3Mu…, totalPending 0), so third-party exposure today is $0.
- Prior devnet evidence on older vault bytes with the same gate: 510 for a paying withdraw, while the 1-share zero burn is OK (`lean-devnet/9db4c10/logs/24-vaultport-zero-payout-burn.txt`). Present in main (`PercolatorVault.lean:1349`).

## 2. Forced zero-pay burn by vault Op 9 — BY DESIGN (residual: no cancel after maturity)
- Path: Op 9 `PercolatorVault.lean:1782-1884` burns `burnSh = pendingWithdrawShares` and pays `pvExitCapLimit` (:894-902) = `min(live, floor(burn × exitCap / pending))`. Op 3 pays exactly the same on a delay > 0 vault (:925). r16 delay is 2800.
- `exitCap` (:1618-1619) = `floor(req × totCap / totSh)`, where totCap = capital + lockedMm (excludes posPnl). It is 0 only if the vault's realized equity was 0 at request, or if the request was worth < 1 atom.
- The burn is real and permissionless. Only the request owner's ATA can receive it (:1826-1831), and the owner paid at most what their own Op 3 would pay.
- What the owner loses is the Op 6 cancel option after unlock: `live − cap` goes to the remaining LPs. The cap rule `min(live, valueAtRequest)` is by design (owner note, receipt-design-intent). Op 9 was added for #194 so dust cannot pin Op 8.
- Devnet on 85709e4 bytes (r16 rehearsal): C1, the cap binds, live $5.014937 vs cap $4.999999, and the keeper's Op 9 pays the cap `22sx3Qpa…`. A2, a 1-share request settles at min(live 2, cap 1) atom `3JYYsP9u…`.
- Severity: dust or the post-request upside of the requester. r16 has no third-party vault LP. Present in main (:2122).

## 4. Insurance fronted to 0 so exits pay 0 — BY DESIGN at r16 (cannot reach 0); #252 was REAL, now fixed
- Path: `Kernels.lean:672-687` `availIns = min(nav × maxFrontBps/1e4 − F, I)`. At r16 maxFrontBps = **5000**, F ≤ (I+F)/2, so I ≥ F and I never reaches 0 by fronting (it needs 10000).
- Exits pay cash at I only (`InsuranceModule.lean:718-719`). F is repaid senior from loser flow (`creditMarketFromLoser`, `Kernels.lean:612`). Resolve writes F off (`SimpleOps.lean:305`). Fronting as an insurance-LP risk is a design decision (r5-fronting-migration-decision).
- #252 (deposits minted at I+F, cashed at I) is in deployed bytes (`InsuranceModule.lean:479-487`). Main blocks deposits while F > 0 (`:487-494`).
- Live exposure: F = 0 on both markets (cumFronted == cumRepaid: BTC $43.28, ETH $762.49).

## 6. Smaller items
- **#234 receipt-rent strand on a closed market:** REAL in deployed bytes but UNREACHABLE at r16.
  - In deployed bytes it reads past data_len: `(← …) && (← loadU32 …)` hoists every load, `InsuranceModule.lean:709-715` (Op 4: :815-817). dae6a4c is NOT an ancestor of 85709e4.
  - Op 19 needs `insurance == 0` (`SimpleOps.lean:332-340`). On r16, I > 0 forever: the 1000 dead shares keep a residue of at least 1 atom, and fronting at 5000 cannot empty I. So neither market can be closed.
  - Fixed on main (`:803` guard). Rent per receipt is about 0.0018 SOL.
- **#236 dust-leg revert:** REAL (liveness). A full close after ADL on the counterparty side fails 103. The fix 1f5b322 is NOT in 85709e4. It needs an ADL (oi < raw), which only a mode-0 bankruptcy creates. No funds are lost, and partial closes or Op 13 work around it. Fixed on main.
- **Op 19 market branch with no authority check** (`SimpleOps.lean:332-340`): REAL, BY DESIGN ("anyone closing the rent is fine", receipt-design-intent). The rent is ours (market creator). Unreachable on r16 for the same insurance > 0 reason.

Cleanup: both devnet programs closed after the runs (deploy.sh close). Nothing was sent to mainnet.
