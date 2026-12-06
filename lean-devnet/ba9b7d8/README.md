# percolator-lean ba9b7d8 — client port and devnet SMOKE (2026-12-06)

Upstream head `ba9b7d8` ("Extract InsuranceModule PDA program, prove unconditional LP cash floor, and cut -8.7k proof
LoC") replaces `4fcb8ac` (v2.2) as the client's `abi: "v2"` table. Nothing was sent to mainnet. The r4 (e3e534d) tables,
builders and parser output are untouched (`tests/lean/fixtures/r4-golden.json` unchanged, golden test passes).

## Answers first

- **Is the v2.2 unpaid-front pin fixed? Yes, in the core.** Core op 9 `WithdrawInsurance` no longer looks at
  `insFronted`, open interest, ADL state or deposit age. On devnet, with an UNPAID front outstanding on an empty ACTIVE
  market, the remaining insurance was withdrawn in one transaction (v2.2: 119 until resolve): $7.98 on FRT
  (`2ZB5L5by…`), $9.8883 on XB (`31mvsr26…`).
- **Who can withdraw, and how much, while money is fronted?** Only the market's birth-frozen `insuranceAuth`
  (another signer: 102), any amount up to `I_m` (one atom more: 108). The fronted money itself (`insFronted`) is not in
  `I_m` and cannot be withdrawn; it returns to `I_m` only through loser repays.
- **Is unpaid fronted money still a real insurance loss? Yes.** FRT: deposited $37.00, withdrew $34.98, loss
  **$2.02** = the unpaid front. XB (cross portfolios): deposited $20.00, withdrew $18.3883, loss **$1.6117** = the
  unpaid front. ResolveMarket then zeroes `insFronted` and takes nothing from `I_m`.
- **BUT the InsuranceModule (the LP share pool) cannot be used on a real cluster at ba9b7d8** — its pool PDA cannot
  be created (finding 1). The whole smoke therefore runs with `insuranceAuth` = a wallet (core ops 8 / 9); the module is
  covered by unit tests and upstream's LiteSVM suite only.
- **What "at risk" means now:** only what is ALREADY fronted. Everything still in `I_m` can leave at any moment with
  one signature of `insuranceAuth` — also with open interest, also one transaction before a winner would be fronted.

## What changed 4fcb8ac -> ba9b7d8 (read from source)

Outside `Percolator/Verify/` (proofs), README / INVARIANTS and the LiteSVM runner: `Layout.lean`, `Program.lean`, new
`InsuranceModule.lean`, one line in `build-and-test.sh`.

| item | 4fcb8ac | ba9b7d8 |
|---|---|---|
| Market size | 368 B | **400 B**: `insuranceAuth` Pubkey appended @368; every other offset unchanged; `totalInsShares` @200 is reserved zero |
| CreateMarket data | 81 / 113 / 121 / 123 B | same + **`insuranceAuth` @123 = 155 B** (optional; zero / absent = nobody can ever withdraw) |
| core op 8 DepositInsurance | 8 accounts with a receipt, LP shares, donate byte, first deposit >= $1, 119 while fronted | **7 accounts, `[8, amount]`, anyone, no shares**, any status but TOMBSTONED |
| core op 9 WithdrawInsurance | receipt owner burns shares; 119 while `insFronted > 0`; 118 with OI inside 160 slots / off ADL_ONE | **7 accounts, `[9, amount]`, signer must equal `Market.insuranceAuth` (102), amount <= `I_m` (108). No other gate** |
| core InsReceipt (88 B), CloseAccount of a receipt | yes | **removed** |
| `sweepResolvedDust` | dust / orphan insurance routed by `totalInsShares > 0` | routed by `insuranceAuth != 0` (a RESOLVED market with an insuranceAuth keeps its insurance; without one it goes to the reward pot) |
| fronting / repay / bankruptcy / resolve write-off | — | **unchanged byte for byte** (`realizeWinnerPnl`, `creditMarketFromLoser`, `writeOffShortfall`; the client's settlement simulation needed no change) |
| TombstoneMarket | needs `insurance == 0`, `insFronted == 0` | unchanged |
| InsuranceModule | — | **new program** (13,248 B): pool PDA `["ins_pool", market]` (152 B) = the market's `insuranceAuth`; receipts 88 B "INSR" (same size and magic as the r4 core receipt, other offsets). InitPool `[0, bump, cooldownSlots]`; Deposit mints at NAV `I + F` (first deposit > 1000 atoms, 1000 dead shares + any pre-existing insurance locked forever) and CPIs core op 8; Withdraw pays CASH ONLY `floor(burn * I / totalShares)` and CPIs core op 9 signed by the pool PDA; CloseReceipt |
| "unconditional LP cash floor" (T11) | — | a theorem about the module's share pool: after any mix of deposits, withdrawals, fronts, repays and a resolve, cash per share `I_n / S_n` >= `(1 - maxFrontBps / 10000)` x the starting NAV per share. With the runbook's `maxFrontBps 10000` the factor is 0: the floor says nothing |
| Dex 128 B, adapter cfg 312 B, OracleAmm ctx 1,712 B, RewardCfg, Portfolio, InitDex | — | unchanged (their ELFs differ: Market size constant) |

## Build

- `/home/ubuntu/build-tree/ba9b7d8/percolator-lean` (fresh clone at ba9b7d8), sibling `lean-svm` **03d9f4f** (the
  revision the upstream README names; copied from my v2.2 build tree), Lean v4.36.0.
- All 9 production ELFs equal the `V2_*_ELF_SHA256` constants of `Percolator/Verify/MainnetFacts.lean`:

| binary | size | sha256 |
|---|---|---|
| `percolator.so` | 99656 | `a78a9a4b8bd04feb3411c48d7c0f34968af4cc7c32c5fac410a9bd98a35f42b5` |
| `oracle_adapter.so` | 18656 | `a35086265adcff3cae26ea6031fe79affe6a90d4ffc76ac383b75e937d722e81` |
| `reward_module.so` | 21856 | `328296e026c2c21096066bbae484c2ffb1e6ce759b698051f1216322475d4f59` |
| `insurance_module.so` (new) | 13248 | `b24ddc8957df90b32c624deaea088ea5c16724ded27657c279d391be16e14005` |
| `oracle_amm_matcher.so` | 23672 | `6f82e04db47f3f98a6c2a8def70eef3efe1a3adccd1ffc3dfab77f106113ab4f` |
| `percolator_vault.so` | 29640 | `bbc4dfddac1eb52c91746a29ffb016a0b9b46f1aa4292408075545a8cbb39b71` |
| `ewma_oracle.so` | 21984 | `b5dc8e816279a4067f8e1d9308ed30622f7a78d6f86b9fb972bbec67cc814306` |
| `limit_matcher.so` | 14832 | `9c7e547784b217b6db75be0d74be7c6ffe45ab02dda98ead65db4e1b09d878bd` |
| `matcher.so` | 6416 | `ca9ca4fe52ceddffc538b23f62b3eb21a534c7437d520d8a6672795f93db069e` (unchanged) |

- `scripts/build-and-test.sh`, unmodified: **exit 0**, HygieneCheck "3032 theorems", "ALL 17 ... SUITES PASSED 100%"
  (`build-tree/ba9b7d8/build-percolator.log`). The script's `build/*.so` are byte-identical to the nine ELFs built
  first (`elf-early/`).

## Devnet smoke (`proof/`)

Fresh program ids (keys in `~/.config/solana/lean-ba9b7d8-devnet/`, on-chain sha256 == the build):
percolator `5suQBgNhs7VGysUPmpwXHKZnXUjaQxX9r7FLkH6x2n7U`, oracle_adapter `GrtXMfLkj474Y2awkWWotm62F9DidYUuxVV2csNDMWdt`,
reward_module `6NHvrwXiLGZk5pLw6ek2cpiFfh3z7HoDAU2y3u8hBuHY`, insurance_module `Dbt5KrtdyCkoPWC4SAsqsdFhmbYxyruTcqquhuFQ9pxC`,
oracle_amm_matcher `FKwCJCSGW8GdyJX6uhjaH7GzmUPNoB7MvBLnAEcLQGLV`. DEX `9yhzbMS9MvsGHopZ5oBS7EzWsTSVoq32BCAwDDKkoVhV`.
All signatures are in `manifest-v2-devnet.json` (`smoke.signatures`; `smoke.ledger` has insurance / insFronted after
every step).

| file | what | result |
|---|---|---|
| `1-devnet-deploy.txt` | `LIQ_USD=40 scripts/lean-v2-deploy.ts --devnet` (INSURANCE_AUTH=wallet): 5 programs, InitDex, BTC + ETH markets (400 B, 155 B CreateMarket, maxFrontBps 10000, insuranceAuth = funder, Pyth adapter PDA as oracleAuth from birth, reward cfgs), first Pyth cranks, ownerless OracleAmm ctx + LP, prizes, insurance, liquidator portfolios | 27 ok, 0 failed |
| `2a-devnet-smoke-run-pass1.txt` | `scripts/_lean-v2-smoke-devnet.ts`, first pass (sections 0-8.4) | stopped in 8.5; 3 FAIL lines — see "Smoke-script errors" |
| `2b-devnet-smoke-run-pass2.txt` | the same script resumed after fixing it (re-checks, 8.5, 5, 9) | 59 ok, 0 failed |
| `3-…`, `3b-…`, `3c-liquidator-keeper-*.txt` | the production keeper `--live --once` (called by the smoke): TST takeover, cross takeover, cross bankruptcy | on-chain event == prediction each time |
| `4-keepers-on-v2-manifest.txt` | oi monitor `--once` + liquidator `--dry --once` on the new manifest | run; the monitor shows `fronted=` on the live Pyth BTC market |
| `5-devnet-smoke-exit.txt` | `--exit` | 16 ok, 0 failed |
| `6-mainnet-dry.txt` | `scripts/lean-v2-deploy.ts` DRY (mainnet plan, reads only) | 11 ok, 0 failed |
| `7-r4-mainnet-readonly-check.txt` | oi monitor + liquidator `--dry --once` on the LIVE `lean-mainnet-r4.json` (read only) | r4 state read as before (the one failed refresh simulation is the unfunded mainnet liquidator key) |

Every step below was predicted by the client (settlement simulation in `src/lean/liquidator.ts`, margin arithmetic)
and was equal on chain; conservation `V == SPL == C + I + R + F` was checked after every step (v2 has no surplus
bucket: `S` is always 0, `F` is the reward pot printed as `Rew`).

1. **Dual-ABI read**: the r4 devnet mirror (208 / 416 / 352 / 1,744 B) and this deployment (128 / 400 / 312 / 1,712 B)
   parsed in one process. **Pyth cranks** through the v2 adapter on BTC and ETH.
2. **Cross on the Pyth markets**: `userCross` bought 200 BTC units from the AMM LP (trade fee 3,542 atoms -> reward pot,
   insurance unchanged, `3F17ScNN…`) and opened 5,000 ETH units bilaterally (`4ZXUvGyW…`) — one portfolio, two legs:
   `totalMm $2.00 = 1.00 + 1.00`, `totalIm $2.00`. Withdraw: 1 atom without refreshing both legs -> 122; client limit
   (equity - totalIm) - $1 -> OK; + $1 -> rejected (108 here: both legs sit on the $1 `minMm` floor).
3. **Insurance through the core** on BTC with open interest: $5 in, out in the next transaction, wallet net 0 (no
   cooldown). Foreign signer 102, `I + 1` 108, amount 0 103.
4. **Simulations**: removed ops 123; CreateMarket 155 B form: `minMm 0`, zero recipient, `maxFrontBps 10001` -> 103.
   A market created WITHOUT insuranceAuth (TST): op 9 -> 102 for its creator, deposits accepted (donations).
5. **InsuranceModule** on market PM (`insuranceAuth` = the pool PDA `DfnRUfxW…`), all simulated against the deployed
   module: InitPool with the pool account missing -> `IllegalOwner`; after sending the PDA rent (owner System, 0 B)
   -> `IllegalOwner`; module Deposit -> `IllegalOwner`. (System Allocate + Assign of the PDA would need the PDA's
   signature; that is an argument from how PDAs work, the script only shows that no signed transaction can be built —
   an unsigned simulation of it passes because simulation skips signature checks.) Core deposit of 1 atom lands;
   core withdraw -> 102 (creator) / `MissingRequiredSignature` (pool as non-signer). The market is donate-only;
   **1 atom of test USDC and 0.00195 SOL (the lamports sent to the pool PDA) are stranded on devnet**.
   Module ops 0-3 were NOT executed on chain: builders, parsers and share math are unit-tested, the program itself is
   covered by upstream's LiteSVM suite only.
6. **Mode-1 takeover by our keeper** (TST, no fronting): solvent under-margined long (eq $4.98 < MM $5.694), mode 0
   simulates 103, keeper took it over, liqFee $0.4745 (`2tGHB7YB…`).
7. **Fronting, the v2.2 sequence** on operator-oracle market FRT (`FRPhkDtt…`, maxFrontBps 10000, winner long 1.0 /
   loser short 1.0 from $100):

| step | insurance | insFronted | predicted = actual |
|---|---|---|---|
| start | $20.00 | 0 | |
| **A** mark $103, winner refreshed first (`5UJtGeN4…`) | $17.00 | $3.00 | fronted $3.00 |
| A insuranceAuth withdraws ALL of `I` while fronted (`2RzQSjsm…`) | **$0.00** | $3.00 | 4fcb8ac: 119 |
| A loser refreshed (`34gaEiVA…`) | **$3.00** | 0 | repaid $3.00 — the repay lands in `I_m`; no ramp stamp |
| A redeposit $17 | $20.00 | 0 | |
| **B** mark $113: loser (capital $7.98) bankrupt, RefreshLeg 107; winner refreshed first (`3D7783Dn…`) | $10.00 | $10.00 | fronted $10.00 |
| B insuranceAuth withdraws the remaining $10 | $0.00 | $10.00 | |
| B Liquidate mode 0 on the loser (`5korQHos…`) | $7.98 | **$2.02** | repaid $7.98, bad debt $2.02 = ADL shortfall, unpaid $2.02; deficitMode 1, oi 0/0 |
| B ClearDeadLeg: market EMPTY, ACTIVE (the v2.2 pin state) | $7.98 | $2.02 | |
| **PIN REGRESSION**: WithdrawInsurance $7.98 (`2ZB5L5by…`) | **$0.00** | $2.02 | paid. Owner: in $37.00, out $34.98, **loss $2.02** |
| B $5 deposited next to the unpaid front | $5.00 | $2.02 | |
| **9** oracle stale -> StartWindDown -> ResolveMarket | **$5.00** | **0** | the write-off zeroes `insFronted`, takes nothing from `I_m`; $5 withdrawn from the RESOLVED market |

8. **Cross margin + fronting** on operator-oracle markets XA (`CSp9dfwo…`) / XB (`AwbTCHDV…`), $20 insurance each:

| step | result (predicted = actual) |
|---|---|
| 8.1 X ($25): long XA 1.0 + short XB 1.0 in ONE portfolio | `totalMm $12 = 6 + 6`, `totalIm $20 = 10 + 10`; withdraw limit `capital + lockedMm - totalIm = $4.96`: no leg refresh -> 122, $4.96 -> OK, 1 atom more -> 107 |
| 8.2 XA $103: X's winning leg refreshed while its loser CP is unrefreshed (`4N4yDVwf…`) | **fronted $3.00** from XA insurance ($20 -> $17, F $3); X's shared free capital $12.96 -> $15.78 ($0.18 went into the leg's higher locked MM) |
| 8.3 XB $103: X's other leg is at -$3 unsettled | withdrawing the fronted $3 WITHOUT refreshing -> 122 (every open leg must be refreshed in the same slot, which settles the XB loss first); with both legs refreshed the limit is the NET: $4.36 (equity $24.96 - totalIm $20.60) -> OK, 1 atom more -> 107. X really withdrew $1 with the loser leg open (`Gm5ER4Uq…`) |
| 8.2 CP (XA loser) refreshed (`5bJvXKCT…`) | **repaid $3.00**; XA insurance back at $20, F 0 |
| 8.4 XB $114: X's short XB leg solvent, under-margined (eq $6.78 < MM $6.84: the $6.18 locked by its XA leg is not available to XB) | keeper **mode-1 takeover** with the XA sibling refreshed in the bundle (`ozL2893Q…`), liqFee $0.1425, adl / oi unchanged; X keeps its XA leg |
| 8.5 Y ($13): long XA 0.5 + long XB 0.5 (from $114); XB $91 | Y bankrupt on XB: bad debt $1.6117 (its XA leg's $3.09 locked margin is not available), RefreshLeg 107 |
| 8.5 CP (cross portfolio, XB winner) refreshed first (`16WCX9Pb…`) | **fronted $11.50**: XB insurance $20 -> $8.50, F $11.50 |
| 8.5 insuranceAuth withdraws the remaining $8.50 while fronted (`5d6Y2uuZ…`) | XB insurance $0, F $11.50 |
| 8.5 keeper **Liquidate mode 0** on Y's XB leg, XA sibling in the bundle (`rnK59XLC…`) | repaid $9.8883, **unpaid front $1.6117**, deficitMode 1, oi 0/0; Y keeps its XA leg (locked $3.09, capital 0) |
| 8.5 WithdrawInsurance $9.8883 with the front unpaid, market ACTIVE (`31mvsr26…`) | paid. Owner: in $20.00, out $18.3883, **loss $1.6117** |
| 9 XB: StartWindDown with a fresh oracle -> 105; stale -> wind-down -> resolve | `insFronted` $1.6117 -> 0 |

9. **Clean exit**: all positions closed, all collateral and all insurance withdrawn (`+$396.108362` back). Vault
   `$0.006339` = reward pots 6,334 atoms (reward module only) + 1 stranded atom (PM) + 4 atoms residual dust.

### Smoke-script errors found on the way (not program behaviour)

Deviations from the requested scenario: "a winning leg's PnL supports the other leg" and the withdraw limit under an
underwater leg were shown on the operator-oracle pair XA / XB (Pyth prices cannot be steered), on BTC / ETH only the
shared margin and the withdraw limit; the mode-1 takeover (X: long XA + short XB) and the mode-0 bankruptcy with an
unpaid front (Y: long XA + long XB) are two different cross portfolios, and Y was never itself the fronted winner
(the fronted winners were X on XA and the cross portfolio CP on XB). Pass 1's "deposit by a stranger" simulation line
proves nothing (unfunded fee payer: the program never ran).

Pass 1 printed three FAIL lines; all three were mistakes of the smoke script, fixed before pass 2:
(1) "max + $1" on the Pyth cross portfolio expected 107, got 108 (both legs are on the `minMm` floor, so the free-capital
check fires first); (2) it looked for the taken-over XB short in the liquidator's "short" portfolio — the keeper puts a
takeover into whichever of its two portfolios can take it (here the "long" one) — pass 2 re-verified the leg there;
(3) as a consequence XB was not emptied and opening Y's XB leg failed with 121 (CP still held the opposite leg).
In 8.4 the mode-0 simulation was sent without the sibling refresh and answered 122, not 103; the 103 for mode 0 on a
solvent leg is shown in section 6. The test fixture was captured during pass 1 (after the bilateral ETH trade).

## Client changes

- `src/lean/abi.ts`: `LEAN_ABI.v2` = ba9b7d8 (Market 400 B, `insuranceAuth: 368`), new `caps.insuranceLp`
  (`"coreShares"` r4 / `"authWithdraw"` v2), `V2_CODE` with 5 programs; the r4-vs-v2 insurance divergence is in the header.
- `src/lean/instructions.ts`: `MarketParamsV2.insuranceAuth` (155 B form, emitted only for a non-zero key);
  `depositInsuranceV2` / `withdrawInsuranceV2` (7 accounts, 9 B). `depositInsurance` / `withdrawInsurance` stay the
  r4 builders, byte-identical.
- `src/lean/insurance-module.ts` (new): pool PDA, InitPool / Deposit / Withdraw / CloseReceipt builders, `parseInsPool`
  / `parseModuleInsReceipt`, exact share math (`insDepositMint`, `insWithdrawPayout`, `insShareValue`: cash vs fronted
  part), cooldown, pool invariants, receipt scan, `INS_POOL_CREATABLE_ON_CHAIN = false`. `events.ts`: tags 51-54.
- `src/lean/parsers.ts`: `Market.insuranceAuth` (present on v2 only: r4 output is frozen by the golden fixture); the
  receipt-share invariant applies to r4 only.
- `src/lean/liquidator.ts`: no logic change (settlement is unchanged upstream); comments.
- `src/lean/prize-monitor.ts` + `scripts/_lean-oi-monitor.ts`: a market spec may carry the manifest's `insuranceAuth`;
  a different on-chain key is an ALERT. A 400 B market is read as v2 by the bounty monitor (400 B was also the
  closed round-3 layout: the legacy `decodePrizeSnapshot` keeps r4 offsets unless told `abi: "v2"`).
- OracleAmm revision id `"4fcb8ac"` renamed to `"ba9b7d8"` (new ELF hash, same quoting, same ctx layout).
- `scripts/lean-v2-deploy.ts`: 5 programs, `INSURANCE_AUTH=wallet|module|none` (default wallet; `module` is refused
  when executing), insurance deposited through core op 8, manifest records `insuranceModule`, per-market
  `insuranceAuth`. `scripts/_lean-v2-smoke-devnet.ts`: rewritten (sections above).
- Tests: `tests/lean/insurance-module.test.ts` (builders vs the Rust `ix_ins_*`, share math vs the `boring_tests.rs`
  vectors, cash-only exit), `abi-v2.test.ts` + re-captured `fixtures/v2-devnet.json` (real ba9b7d8 bytes incl. a
  market with an unpaid front). `npm run test:unit` 254 / 254, `typecheck`, `typecheck:tests` clean.

## Mainnet DRY plan (`proof/6-mainnet-dry.txt`; nothing sent)

Same steps on NEW program ids (`CONFIRM_MAINNET=yes npx tsx scripts/lean-v2-deploy.ts --live`):
SOL ~1.90 available (program rent 0.908 kept + 0.908 transient buffers refunded + account rent 0.064 + fees ~0.02;
~0.99 spent / locked; funder holds 15.25). USDC $7,142 (5 prizes x $1,388.40 + 2 liquidator portfolios x $100); the
funder holds $33.98 — the round-4 prizes are still on the old DEX. The mainnet liquidator key holds 0 SOL (fund ~0.3).
**Open decision before `--live`: `insuranceAuth` is frozen at CreateMarket.** `wallet` (the plan's default) makes the
funder key the owner of both insurance prizes — an operator key in a "no admin" bounty; `none` makes them
unwithdrawable donations (lost only through fronting; a RESOLVED market's rest goes to its reward pot); `module` does
not work at ba9b7d8.

## Program findings (ba9b7d8)

1. **The InsuranceModule pool cannot be created on a real cluster.** `handleInitPool`
   (`Percolator/InsuranceModule.lean:309-316`) requires `pool` to already be owned by the module with >= 152 B at the
   PDA address. The module's only CPIs (`:262`, `:300`) call the percolator program; no program has a System
   CreateAccount / Allocate / Assign for `["ins_pool", market]`, and nobody else can sign for a PDA. The LiteSVM suite
   writes the account directly (`svm-runner/src/boring_tests.rs:205` -> `main.rs:510 create_prog_acc_at` ->
   `svm.set_account`). Shown on devnet (section 5). T11 and the "LP is never locked in" promise describe a program
   that cannot be reached on chain.
2. **A market whose `insuranceAuth` nobody can sign for (the pool PDA today, or any burned key) is donate-only for
   good**: deposits are accepted, nothing can leave (shown on PM). From source, not run: after a resolve its insurance
   is not routed to the reward pot either (`sweepResolvedDust` only does that for a ZERO insuranceAuth), so
   `TombstoneMarket` (needs `insurance == 0`) is unreachable.
3. **The pin is fixed by removing every gate.** Insurance is at risk only for what is already fronted; whoever holds
   `insuranceAuth` can take the rest out at any time (shown: all of `I` while fronted, and with open interest). From
   source, not run: nothing stops it from doing so just before a winner would be fronted. A deposit while a front is
   unpaid is accepted (shown: $5 into FRT with F = $2.02).
4. From source only (module, not reachable on chain): a Withdraw while fronted pays cash only and forfeits the
   leaver's part of `F` to whoever stays — if every LP leaves, a later repay belongs to the 1000 dead shares (nobody);
   a Deposit while fronted is priced at `I + F` but can leave only at cash value ($10 in at 60% fronted -> $6 out);
   the dead shares keep their part of `I_m` for good, so a market whose pool ever took a deposit can be tombstoned only if its insurance was wiped out; `InitPool`
   is permissionless with a caller-chosen immutable `cooldownSlots`, and a value near 2^64 overflows the checked add in
   every Withdraw (the client builder refuses > 30 days).
5. An unpaid front is still written off only at resolve, and StartWindDown needs a stale oracle (105 while fresh,
   shown): on a Pyth-cranked market `insFronted` stays > 0 until later losers repay it. Since ba9b7d8 this blocks
   nothing except `TombstoneMarket`.
6. Still open: `rewardRecipient` is any non-zero key; `MainnetFacts.lean` `MAINNET_*_ELF_SHA256` alias the V2 hashes
   while mainnet runs e3e534d; `build-and-test.sh` pins no lean-svm revision.
