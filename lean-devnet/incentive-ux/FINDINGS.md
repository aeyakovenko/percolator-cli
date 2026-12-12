# Incentive rewards — staying deposited and claiming: user-journey findings (devnet, 2026-12-11)

Bed: round-11 devnet mirror (vault f55ecf6 304 B, BTC insurance + buffer pools), IncentivesModule 2728492 (`E9fWJWhB…`),
fresh distributor per run with genesis targets vault 5000 / insurance 3000 / buffer 2000, PDA-only reward mint.
Users (own fees, rent, Pyth pushes): vera = vault, ivan = insurance, bea = buffer, alex = all three. Epochs 200/400 slots.
Runs: r1 = master client; r2/r3 = fixed client (fccf585); c2db766 changes unit-tested only. Logs + jsonl rows in `logs/`,
re-run with `IUX_TAG=<tag> lean-devnet/incentive-ux/run.sh <log>` (`scripts/_inc-ux-devnet.ts`). Owner-intended behaviour is not reported.

| # | sev | finding | where | status |
|---|---|---|---|---|
| 1 | HIGH | `incSubmitFirst` rolled a forgetful receipt into the new epoch inside the previous epoch's grace window → whole previous epoch lost (806). r1: bea lost epoch 0 (~11 % of its mint) | client | **fixed** — grace-aware planner, `incSubmitNow` |
| 2 | HIGH | Score counts only up to the submit slot; full pay needs submit during the epoch + again in the grace window + claim (2–3 tx/receipt/epoch). One mid-epoch submit paid 15 % (r1) / 8 % (r2). Nobody submits for users | program design | mitigated (status view says when to submit); **grace-window submitter keeper not built — needs owner call on who pays**. *2026-12-12: superseded — since percolator-lean 14ab47d (#95-B) every SubmitReceipt is signed by the receipt owner, so a keeper cannot submit for users by design; only opening pools (InitEpochPool) stays permissionless (lean-devnet/incentives-14ab47d)* |
| 3 | HIGH | No CLI: every step is hand-written TS; vault steps need your own Pyth push + 6–10-ix live-mark tx, 3–5 tx per step | client/CLI | open — build `percolator incentives status/submit/claim/close` + live-mark deposit/exit |
| 4 | MED-HIGH | RequestWithdraw without a submit first scores the epoch-so-far with only unqueued shares; r3 vera full request → epoch score 0 (~1.6M of 12M atoms lost) | client (program rule) | **fixed** — `pvRequestWithdrawWithSubmit` / `insRequestWithdrawWithSubmit` |
| 5 | MED | ClaimEpoch mints to ANY token account of the reward mint — a wrong destination gives the reward away (landed r1/r2/r3); missing ATA → "invalid account data" | **program** + client | client **fixed** (`incClaimIxs` always own ATA, creates it); program: should require dest owner == checkpoint owner |
| 6 | MED | Live-mark vault top-up that also opens the epoch pool = 1,240 B > 1,232 B limit (fails after paying Pyth pushes) | client | **fixed** — `incSplitSetup` |
| 7 | MED | Helper refused CancelWithdraw of a queued receipt for half of every epoch with nothing to lose | client | **fixed** |
| 7b | LOW-MED | A submit that scores 0 still paid rent (515,000 pool or 741,600 checkpoint lamports) | client | **fixed** (c2db766, unit-tested) |
| 8 | MED | Diligent submitter: in the first half of each epoch a top-up / cancel / request loses either the previous epoch's tail or the current epoch so far (807: unclaimed score can't roll before claims open) | program design | client states both costs and refuses by default — **owner decision: default "refuse" vs "keep previous epoch"**; upstream idea: carry one unclaimed epoch |
| 9 | MED | No way to see what you're owed / when to claim / where checkpoints are after the receipt is closed | client | **fixed** — `incRewardStatus[For]`, `discoverIncCheckpoints` |
| 10 | MED | Error text: `custom:806`, vault 512/513 shown as `ins.*`, token errors inside CPI hidden | client | **fixed** — `explainLeanError` |
| 11 | LOW | Misleading codes: 808 for an epoch never scored; 810 for close with an UNCLAIMED reward; runtime IllegalOwner for a closed receipt or unopened pool | program | reported (client explains them) |
| 12 | LOW | A partial request stops the whole receipt (incl. unqueued shares) earning, in later epochs too, until cancel | program (design?) | reported — by design only if "queued earns 0" means the whole receipt |

## Costs per step (r3, devnet lamports; mainnet rent ≈ ×2.7)
vault deposit (fresh, live mark): 4–5 tx, rent −721,000 · pool deposit: 1 tx, −679,800 · first submit: 1 tx, −741,600 checkpoint
(−1,256,600 if first of the epoch: +515,000 EpochPool, never refunded) · grace submit: 1 tx · vault top-up: 4 tx · ClaimEpoch: 1 tx
(−754,475 reward ATA first time) · vault request/withdraw: 3–5 tx · pool request/cancel: 1 tx · exit + close: refunds receipt rent ·
CloseReceiptCheckpoint: +741,600 · each refused attempt: 5,000 fee. Net SOL for the whole r3 journey: 0.0008–0.0025 per user.

## Not covered
40–150-slot epochs (devnet ~0.24 s/slot; a live-mark vault step takes ~10 s); insurance/buffer top-up and buffer partial request+cancel
on chain; forfeit paths; zero-cap pool; governance weight changes (proven earlier); losses/liquidations during runs; hardware wallets; mainnet.
