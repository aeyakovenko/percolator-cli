# Devnet smoke of the #265 fix (Core Op 12 portfolio-health gate), 2026-12-21

**INCOMPLETE.** The V1-V6 + R2 vector script ran to the end on both sides (NEW 39 pass / 0 fail, 57 rows; CONTROL 37 pass / 0 fail, 55 rows). The agent was stopped before `regress.sh` / `kpath.ts` on NEW and before the teardown: **no regression run, and the devnet accounts and 5 programs are still open.**

NEW = 97abf93 `percolator.so` a162bb5c (130,528 B). CONTROL = fb14c64 69f85b93 (128,592 B). On-chain bytes match the local ELFs (`logs/02-verify.txt`). "pass" means the outcome matched the review's prediction, including the predicted R1 / R2 problems.

| vector | control | new | Op 12 CU (ctl / new) |
|---|---|---|---|
| V1 #265 repro (portEq 25.00 vs totMm 9.10, leg 2.45 vs 4.55) | OK (de-hedged) | 116 | 5,880 / 2,913 |
| V2 genuinely unhealthy portfolio | OK | OK | 5,880 / 6,155 |
| V3a take the healthy leg of an unhealthy portfolio | 116 | **OK** | 2,471 / 6,148 |
| V4 R1 (below) | liquidated at 91 | 116 at 91, write-off at 89.5 | |
| V5f omit a flat leg with pending gain | OK | 122 | |
| V6a 8 legs, Mode 1, 23 accounts, 16 refreshes, 1,130 B | OK | OK | 15,549 / 19,380 (tx 33,445 / 37,276) |
| V6b 8 legs, Mode 0, 14 accounts, 737 B | OK | OK | 6,467 / 6,459 |
| R2s / R2x / R2w hedge market stale or WINDDOWN: hedge credits 0 | OK | OK (de-hedge is back) | 5,880 / 6,315 (R2x) |

## V4 (R1), measured
Portfolio V: $25, long 2 MB + short 2 ME opened at 100.
- **At 91:** control liquidates the MB leg (V1) with no shortfall. New returns 116.
- **At 89.5 on new:** MB loss 3.000 vs available 2.525. Mode 1 returns 107. Mode 0 succeeds and charges the **0.475 shortfall to the MB buffer** (insurance 0, fee 0) and ADLs the counterparty's short (adlShort 1.0 -> 0.5). V keeps the ME lock 4.475 + pending gain 21.000 = 25.475.
- **After the ME gain is funded:** V realizes it and **withdraws 20.360709**, still holding the ME short.
- **Not new in kind:** control does the same write-off for a twin (Vt) that nobody liquidated in the window. What the fix removes is the window: on new nobody can liquidate between 91 and per-leg bankruptcy.
