# percolator-lean 1ec11db — client port and devnet SMOKE (2026-12-06)

Upstream head `1ec11db` ("Clean-room PDD security hardening (S4/S5/S6/S8/S9 + #16/#17) & 4,080-theorem proof suite")
replaces `ba9b7d8` as the client's `abi: "v2"` table. Nothing was sent to mainnet. The r4 (e3e534d) tables, builders and
parser output are untouched (`tests/lean/fixtures/r4-golden.json` unchanged, golden test passes).

## Answers first

- **Cross margin works.** One portfolio with a BTC and an ETH leg (live Pyth): `totalMm` / `totalIm` are the sums over
  the legs, a withdrawal needs every open leg refreshed in the same slot (122 otherwise) and is limited to net equity
  minus `totalIm`. Same on the operator-oracle pair XA / XB, including a winning leg next to a losing one.
- **Insurance fronting works**, numbers equal to the client's prediction at every step: a winner refreshed before its
  loser is paid from the market's insurance, the loser's refresh repays it, a bankrupt loser leaves an unpaid front.
- **The InsuranceModule now works on a real cluster** (the ba9b7d8 blocker is fixed): `InitPool` creates its own pool
  PDA. The whole smoke ran with `insuranceAuth` = the module pool: deposits mint shares, withdrawals pay cash
  `floor(shares x I / totalShares)`, also while a front is outstanding. 6 pools were created on devnet.
- **Unpaid fronted money is a real loss, shared by the LPs pro rata** (FRT: two LPs, unpaid front $2.02; they lost
  $0.134189 + $1.886800 = $2.020989 = the front + 989 atoms left to the dead shares).
- **The v2.2 pin stays fixed**: with an unpaid front on an empty ACTIVE market both LPs withdrew all their cash.
- **Two new program findings shown live** (details at the end):
  1. After a bankruptcy **anyone can wind a market down while its oracle is fresh** (new `deficitMode` rule). Shown on
     XB and FCP, signed by a key that is not the creator.
  2. **`ForceClosePair` can leave a wind-down that no permissionless instruction can finish** (FCP: open interest 1/1,
     a leg with raw basis 3 and effective quantity 0). Only a trade signed by both leg owners got it out. ba9b7d8 closed
     this case.
- **Recommended `insuranceAuth` mode: `module`**, pool created in the market's own transaction, cooldown 0 — but I
  would not send `--live` before finding 2 is fixed upstream or accepted. `insuranceAuth` is frozen at CreateMarket.

## What changed ba9b7d8 -> 1ec11db (read from source)

Outside `Percolator/Verify/`, README / INVARIANTS and the LiteSVM runner: `Program.lean`, `InsuranceModule.lean`,
`RewardModule.lean`, `LimitMatcher.lean`, `OracleAmmMatcher.lean`, `PercolatorVault.lean`. **`Layout.lean` is
unchanged**: no account size, no Dex / Market / Portfolio / adapter offset, no opcode and no error number moved.

| item | ba9b7d8 | 1ec11db |
|---|---|---|
| InsuranceModule op 0 InitPool | 5 accounts, 10 B; needed a pre-existing module-owned account at the PDA (impossible) | **7 accounts** `[pool(W), payer(S,W), market, dex, quoteMint, percolatorProgram, System]`, **18 B** `[0, bump, cooldownSlots u64, rentLamports u64]`; System Transfer + PDA-signed Allocate / Assign; `cooldownSlots <= 1,512,000` and `rentLamports >= 2,039,280` (103); pool must be System-owned with 0 B (`AccountAlreadyInitialized` on a second call) |
| OracleAmm ctx (1,712 B) | bytes 112..144 unused quote padding | **`dex` Pubkey @112** (from market 0 at InitOracleAmm); every allowed market and the LP portfolio must be on it (127). A ctx created before 1ec11db holds zeros there and cannot quote |
| OracleAmm quote | state written on first use, on a feed move or on an inventory change | state written **only on an authenticated LP inventory change**; a reducing fill must be mode 1, or mode 4 with no ADL haircut (600) |
| core -> matcher `isRamping` byte | 1 for ramp cooldown or ADL haircut | **3** when an ADL index is below 1e9, 1 for the ramp cooldown, else 0 |
| core margins | margin 0 at effective quantity 0 | a leg with `rawBasis > 0` has `cachedMm` / `cachedIm` >= `minMm` (`syncLegMargins`, `verifyLegFreshAgainstMkt`) |
| core post-ADL rounding | opens mint `ceil(qty x raw / oi)`, close cap `ceil(rawLeg x oi / raw)` | **floor** for both; closing exactly the cap burns the whole leg; a trade may not leave a leg with raw > 0 and effective quantity 0 (103); `oi > raw` on an open is 103 |
| UpdateOracle, `fundingCfg == 0` | caller's `fundE6` accepted inside the clamp budget | **`fundE6` must be 0** (104) |
| DepositInsurance (op 8) | any status but TOMBSTONED | **ACTIVE or WINDDOWN** (101 on RESOLVED; the module Deposit fails the same way) |
| StartWindDown | oracle stale only | oracle stale **or `deficitMode != 0`** |
| ClearDeadLeg | side oi must be 0 | also in WINDDOWN for an effective-0 leg when `oi <= raw - rawLeg` |
| ForceClosePair | effective 0 treated as 1 | **both effective quantities must be > 0** (103) |
| InitDex | — | `vaultPda` may not be a signer (103) |
| RewardModule InitReward | auth PDA not derived | derives and checks `["rewm", cfg, bump]`, rejects a signer |
| RewardModule reserve rate | healthy epoch -> cleared rate; any bid > 0 holds the rate | at most **2x up** per epoch; a bid total below `ceil(Bvirt / 4)` **halves** it like an empty epoch |
| LimitMatcher FillOrders | 2 accounts | **3 accounts** `[ctx, SysvarInstructions, lpPfl]`; `lpPfl.owner == book.owner`, bound to ctx (the client has no LimitMatcher builder) |
| PercolatorVault | — | `ammCtx.dex == vault.dex`, `mkt.dex == vault.dex`; no own PDA hash (the CPI enforces it) |
| fronting / repay / bankruptcy / resolve write-off | — | unchanged (the client's settlement simulation needed no change) |

## Our open findings (/tmp/bugs.md, 2026-12-06) against 1ec11db

Read from the 1ec11db source (file:line under `Percolator/`); "devnet" = also shown in this smoke.

**percolator-lean#16**

| item | verdict | where | note |
|---|---|---|---|
| 4.2 insurance share inflation / dead shares | FIXED | InsuranceModule.lean:447-456 | first deposit > 1000 atoms, 1000 dead shares + any pre-existing insurance locked; devnet: every mint equal to `insDepositMint` |
| 4.1a InitReward auth PDA | FIXED | RewardModule.lean:435-454, :638 | `verifyRewAuthPda` |
| 2a LimitMatcher lpPfl pin | FIXED | LimitMatcher.lean:702, :711-718, :371 | owner, dex, ctx binding and top-level account 3 checked |
| 5a deficit-mode liveness | CHANGED | Program.lean:1956-1957 | wind-down now possible, but for anyone and with a fresh oracle — new finding 1 |
| 3.1 OracleAmm / vault dex pin | FIXED | OracleAmmMatcher.lean:72, :675-678, :1104; PercolatorVault.lean:845, :1107, :1115 | devnet: ctx.dex == our Dex |
| 2b OCO dangling link | FIXED | LimitMatcher.lean:536-561 | both links cleared when either side reaches 0 |
| 3.2 VaultReceipt init without signer | NOT FIXED | PercolatorVault.lean:941-949 | same pattern for the module receipt (InsuranceModule.lean:429-437) |
| 3.3 takeover EV gate 0.5x vs 0.25x fee floor | NOT FIXED | PercolatorVault.lean:1144; Program.lean:1783 | |
| FLAG_PIN_FID set for a zero feed id | NOT FIXED | OracleAdapter.lean:552-554 | file unchanged |

**percolator-lean#17**

| item | verdict | where | note |
|---|---|---|---|
| 4.1 vol pin through unauthenticated Op 2 | CHANGED | OracleAmmMatcher.lean:1053, :866-869 | a bare Op 2 call no longer writes; one dust fill per slot still does (ceil decay unchanged) |
| 4.2 vol suppression (sub-bps instVol) | CHANGED | OracleAmmMatcher.lean:1053-1055, :870-875 | same gate; still reachable with a dust fill per slot |
| 1 residual: zero-margin leg at eff 0 | FIXED | Program.lean:465-467, :262, :1368, :1455-1458, :1531-1533 | minMm floor + residual effective quantity > 0 |
| 2.2 no zero-ADL snap in mode 1 | CHANGED | Program.lean:1432-1441, :1455-1458 | no snap, but floor caps + full-close snap: a mode-1 close can no longer lower the ADL index |
| 6.1 dead shares block Tombstone | NOT FIXED (moved to the module) | InsuranceModule.lean:449-450; Program.lean:2115 | devnet: FRT / XB `TombstoneMarket` -> 119 |
| 6.2 market CloseAccount has no authority | NOT FIXED | Program.lean:2141-2144 | |
| 6.3 cachedIm not re-verified | NOT FIXED | Program.lean:261-263 | |
| 3.3 reward token accounts: close_authority / delegate | NOT FIXED | RewardModule.lean:423-429 | |

**ba9b7d8 smoke findings**

| item | verdict | where | note |
|---|---|---|---|
| 1 InitPool: pool PDA cannot be created | **FIXED** | InsuranceModule.lean:322-375 | devnet: 6 pools created, one of them over a pre-funded PDA |
| 2 unsignable insuranceAuth: donate-only, never swept, no tombstone | NOT FIXED | Program.lean:129-150, :2115 | a pool PDA is now signable by the module; the dead shares' part still stays for good |
| 3 ungated insuranceAuth withdraw | NOT FIXED | Program.lean:1183-1210 | signer + `amount <= I_m` only; devnet: an LP left with $11.50 fronted |
| 4 module design: leaving while fronted forfeits the front; repay to dead shares; deposit at I + F, exit at cash | NOT FIXED | InsuranceModule.lean:426, :454, :545 | devnet numbers in sections 7 and 8.5 |
| 5 InitPool permissionless, caller-chosen immutable cooldown | CHANGED | InsuranceModule.lean:47, :334 | capped at 7 days, still first-caller-decides; devnet: a stranger froze 1,512,000 slots on PM |
| 6 unpaid front written off only at resolve; wind-down needs a stale oracle | CHANGED | Program.lean:144-145, :1957 | write-off still at resolve; wind-down also on deficitMode |

## Build

- `/home/ubuntu/build-tree/1ec11db/percolator-lean` (fresh clone at 1ec11db), sibling `lean-svm` **2d4ad2f** (fresh
  clone; the revision the upstream README names), Lean v4.36.0. 03d9f4f was not tried: every pinned hash changed,
  including `matcher.so` whose source did not, so the compiler changed.
- All 9 production ELFs equal the `V2_*_ELF_SHA256` constants of `Percolator/Verify/MainnetFacts.lean`:

| binary | size | sha256 |
|---|---|---|
| `percolator.so` | 130904 | `ce6f23288ee318599a512498eda3811de57a8a97db4420511c2c5b9635301fea` |
| `oracle_adapter.so` | 19408 | `801830f6b451b4a1d2cadc76dc17f72a0b84b89dbe6477b83b04402bf78fa45d` |
| `reward_module.so` | 27520 | `be86c43e88dbfae29a99f1fd2f23cb8e4a0e5663c46ba83525c2bd0c16578521` |
| `insurance_module.so` | 17120 | `30bde70eede407feb85f42182e187493317e034d0fbcc49a6bb1e26cdffe5314` |
| `oracle_amm_matcher.so` | 25968 | `68624c5d04f53fcd7c7ed2004f17a9c7320e02f5c9af5bf6e4d1814bb48efb7f` |
| `percolator_vault.so` | 34456 | `b7642c098be9ad83000e32bb34202012d8f51316f16150777014033323989ef9` |
| `ewma_oracle.so` | 22864 | `7565a2479decc2e84cbd1cade31484ac3e012dac07747a0cd480d9822a7d104a` |
| `limit_matcher.so` | 16024 | `5782a0f7c675718c4a804abc84e4516896cc4f2c6330e4ade6294cd35fdb49a6` |
| `matcher.so` | 6672 | `641f24246afcccb768130d6d87c2679a72fb56fc054aae1ce7065c1c13b704d8` |

- `scripts/build-and-test.sh`, unmodified: **exit 0**, HygieneCheck "4080 theorems", "ALL 17 ... SUITES PASSED 100%"
  (`build-tree/1ec11db/build-percolator.log`). Its `build/*.so` are byte-identical to the nine ELFs built first
  (`elf-early/`). The first run stopped in the LiteSVM step because the suite reads `../lean-svm/build/noop.so`, which
  a fresh lean-svm clone does not have; after `lake exe lean-svm build Examples.Noop ...` (lean-svm's own build step)
  the second run passed (`build-percolator-run1-noop-missing.log` keeps the first).

## Devnet smoke (`proof/`)

Fresh program ids (keys in `~/.config/solana/lean-1ec11db-devnet/`, on-chain sha256 == the build):
percolator `2tv1CtoDvGk6cDNdopimZKkGtwwLsDN6vb8sZ1bat45o`, oracle_adapter `7Bd9d8ApLhH2zN4PiNkZ4GHPEeKBmELYHvkkKj6qRPUe`,
reward_module `AHVx625hNf3rRJZH1waGp6oY5qxiPTETb6REwWjoyxZS`, insurance_module `5JFBduEuk7nHZLMvVxpJ7oS2UyzxevdbNHy2mXdcKawb`,
oracle_amm_matcher `FvwyPDbiiAmbcCxQ7tZMKp1yKeDwXYkSSCogbZLgdTTm`. DEX `5hwcJ7dxZhJNBNBCYvXvj82upSRAJPZtevP9aoUfgWWM`.
All signatures are in `manifest-v2-devnet.json` (`signatures`, `smoke.signatures`; `smoke.ledger` has insurance /
insFronted after every step, `smoke.lpLedger` what every LP put in and took out per market).

| file | what | result |
|---|---|---|
| `1-devnet-deploy.txt` | `INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=48 LIQ_USD=40 scripts/lean-v2-deploy.ts --devnet`: 5 programs, InitDex, BTC + ETH markets (CreateMarket + InitAdapter + **InitPool in one 988 B transaction**), insurance as module deposits, reward cfgs, first Pyth cranks, ownerless OracleAmm ctx + LP, prizes, liquidator portfolios | 29 ok, 0 failed |
| `2a-devnet-smoke-run-pass1.txt` | `scripts/_lean-v2-smoke-devnet.ts` sections 0-9 | 122 ok, 0 failed |
| `2b-devnet-smoke-run-pass2-forceclose.txt` | the same script run again: section 10 (added after pass 1 from the source review), earlier sections re-checked | 39 ok, 0 failed |
| `3-…`, `3b-…`, `3c-liquidator-keeper-*.txt` | the production keeper `--live --once` (called by the smoke): TST takeover, cross takeover, cross bankruptcy | on-chain event == prediction each time |
| `4-keepers-on-v2-manifest.txt` | oi monitor `--once` (new `insLp=` field: our receipts' shares and cash value) + liquidator `--dry --once` | run |
| `5-devnet-smoke-exit.txt` | `--exit` | 22 ok, 0 failed |
| `6-mainnet-dry.txt`, `6b-mainnet-dry-wallet.txt` | `scripts/lean-v2-deploy.ts` DRY, module and wallet mode (mainnet plan, reads only) | 11 ok, 0 failed each |
| `7-r4-mainnet-readonly-check.txt` | oi monitor + liquidator `--dry --once` on the LIVE `lean-mainnet-r4.json` (read only) | r4 state read as before (the one failed refresh simulation is the unfunded mainnet liquidator key) |

Every step was predicted by the client (settlement simulation, margin arithmetic, module share math) and was equal on
chain. Conservation `V == SPL == C + I + R + F` was checked after every step, 0 deviations.

1. **Dual-ABI read**: the r4 devnet mirror (208 / 416 / 352 / 1,744 B) and this deployment (128 / 400 / 312 / 1,712 B)
   parsed in one process. **Pyth cranks** through the v2 adapter on BTC and ETH. InitDex and the AMM trade below.
2. **Cross on the Pyth markets**: `userCross` bought 200 BTC units from the AMM LP (trade fee 3,508 atoms -> reward
   pot, insurance unchanged, `2Eo2KqHk…`) and opened 5,000 ETH units bilaterally (`ANJf6ZZz…`) — one portfolio, two
   legs: `totalMm $2.00 = 1.00 + 1.00`, `totalIm $2.00`. Withdraw: 1 atom without refreshing both legs -> 122; client
   limit `equity $19.989307 - totalIm $2.00 = $17.989307`, minus $1 -> OK, plus $1 -> rejected (108 here: both legs sit
   on the $1 `minMm` floor, so the free-capital check fires first; 107 is shown in 8.1).
3. **InsuranceModule on BTC with open interest** (pool cooldown 48 slots): a second LP deposited $5 at NAV $20 over
   20,000,000 shares -> 5,000,000 shares; Withdraw at once -> 505 `cooldownActive` (client: 27 slots left); another
   key on its receipt -> 111; core op 9 by the funder wallet -> 102; a core deposit by anyone -> OK (a donation to the
   share holders); second InitPool -> `AccountAlreadyInitialized`; after the cooldown it got exactly $5.00 back.
4. **Simulations**: removed ops 123; CreateMarket 155 B form: `minMm 0`, zero recipient, `maxFrontBps 10001` -> 103.
   A market without insuranceAuth (TST): op 9 -> 102, deposits accepted. **S9**: UpdateOracle with `fundE6 = 1` on a
   `fundingCfg 0` market -> 104, with 0 -> OK.
5. **InitPool probes** (PM: a market whose pool is NOT created in its own transaction): cooldown 1,512,001 -> 103,
   rentLamports 2,039,279 -> 103, wrong bump -> `ProgramFailedToComplete`. The PDA was pre-funded with 329,600
   lamports (a 0-byte System account; the rent-exempt minimum the devnet RPC returned for 0 B) — **InitPool still worked**, sent by a
   STRANGER (the liquidator key, `38gBMgmm…`) with `cooldownSlots = 1,512,000`: the pool is 152 B, module-owned,
   2,039,280 lamports (the payer topped up 1,709,680). A second InitPool by the creator -> `AccountAlreadyInitialized`;
   Deposit + Withdraw in one transaction -> 505: every deposit to that market is locked ~7 days, for good.
   **Wallet path** (WAL, `insuranceAuth` = the funder): $5 in, $5 out in the next transaction, another signer 102,
   `I + 1` 108 — unchanged since ba9b7d8.
6. **Mode-1 takeover by our keeper** (TST): solvent under-margined long (eq $4.98 < MM $5.694), mode 0 simulates 103,
   keeper took it over, liqFee $0.4745 (`67RLw3Wo…`).
7. **Fronting with two LPs** on operator-oracle market FRT (`6Ro1PMxo…`, maxFrontBps 10000, pool cooldown 0; LP1 =
   the funder $12 -> 11,999,000 shares, LP2 = another key $8 -> 8,000,000 shares; winner long 1.0 / loser short 1.0
   from $100):

| step | insurance | insFronted | predicted = actual |
|---|---|---|---|
| start | $20.00 | 0 | totalShares 20,000,000 (1,000 dead) |
| **A** mark $103, winner refreshed first (`2gDFf2PQ…`) | $17.00 | $3.00 | fronted $3.00 |
| A LP2 burns ALL its shares while fronted (`4Fh17qc9…`) | $10.20 | $3.00 | NAV $8.00 = cash $6.80 + $1.20 of the front; paid **$6.80** (4fcb8ac: 119) |
| A loser refreshed (`2xdCynmT…`) | $13.20 | 0 | repaid $3.00 into `I_m`; LP1's shares now worth $13.1989 (it collected LP2's $1.20) |
| A LP2 deposits $6.80 again | $20.00 | 0 | 6,181,818 shares at NAV 1.10; totalShares 18,181,818 |
| **B** mark $113: loser (capital $7.98) bankrupt, RefreshLeg 107; winner refreshed first (`v9kefXZE…`) | $10.00 | $10.00 | fronted $10.00 |
| B Liquidate mode 0 on the loser (`4Xpiq3tq…`) | $17.98 | **$2.02** | repaid $7.98, bad debt $2.02 = ADL shortfall, unpaid $2.02; deficitMode 1, oi 0/0 |
| B StartWindDown, fresh oracle | | | simulated: 105 before the bankruptcy, **OK after it, signed by a stranger** |
| B ClearDeadLeg: market EMPTY, ACTIVE, deficitMode back to 0 | $17.98 | $2.02 | StartWindDown simulates 105 again |
| **PIN REGRESSION**: LP1 burns all (`5sHVnPVk…`), LP2 burns all (`2EgEFziH…`) | **989 atoms** | $2.02 | paid $11.865811 and $6.113200. LP1 **-$0.134189**, LP2 **-$1.886800** over both rounds; sum $2.020989 = unpaid front + 989 atoms of the dead shares |
| B LP1 deposits $5 next to the unpaid front (`4WgoKy4j…`) | $5.000989 | $2.02 | priced at NAV $2.020989 over 1,000 dead shares -> 2,474 shares, worth **$3.561441** in cash |
| **9** oracle stale -> StartWindDown -> ResolveMarket (`2K575NR4…`) | $5.000989 | **0** | the write-off takes nothing from `I_m`; deposits now 101; LP1 withdrew $3.561441; **$1.439548 stays with the dead shares**, TombstoneMarket 119 |

   Before the pin withdrawals LP1's shares were cash $11.865811 + $1.333089 of the front, LP2's $6.113199 + $0.686800:
   the $2.02 is split by shares (11,999,000 : 6,181,818). LP2's larger total loss is the $1.20 it gave up in round A.

8. **Cross margin + fronting** on operator-oracle markets XA (`5rYAo5vN…`) / XB (`G7qfD7bM…`), module pools, LP1 $20
   each:

| step | result (predicted = actual) |
|---|---|
| 8.1 X ($25): long XA 1.0 + short XB 1.0 in ONE portfolio | `totalMm $12 = 6 + 6`, `totalIm $20 = 10 + 10`; withdraw limit `capital + lockedMm - totalIm = $4.96`: no leg refresh -> 122, $4.96 -> OK, 1 atom more -> 107 |
| 8.2 XA $103: X's winning leg refreshed while its loser CP is unrefreshed (`5udsiWbA…`) | **fronted $3.00** from XA insurance ($20 -> $17, F $3); X's shared free capital $12.96 -> $15.78 |
| 8.3 XB $103: X's other leg is at -$3 unsettled | withdrawing the fronted $3 WITHOUT refreshing -> 122; with both legs refreshed the limit is the NET: $4.36 (equity $24.96 - totalIm $20.60) -> OK, 1 atom more -> 107. X really withdrew $1 with the loser leg open (`5xJEEmp1…`) |
| 8.2 CP (XA loser) refreshed (`4cqCARpW…`) | **repaid $3.00**; XA insurance back at $20, F 0 |
| 8.4 XB $114: X's short XB leg solvent, under-margined (eq $6.78 < MM $6.84) | keeper **mode-1 takeover** with the XA sibling refreshed in the bundle (`4Y5BXhzX…`), liqFee $0.1425, adl / oi unchanged; X keeps its XA leg |
| 8.5 Y ($13): long XA 0.5 + long XB 0.5 (from $114); XB $91 | Y bankrupt on XB: bad debt $1.6117 (its XA leg's locked margin is not available), RefreshLeg 107 |
| 8.5 CP (cross portfolio, XB winner) refreshed first (`5azdN7jZ…`) | **fronted $11.50**: XB insurance $20 -> $8.50, F $11.50 |
| 8.5 the only LP burns all its shares while fronted (`2522jMpL…`) | paid **$8.499575**; XB insurance 425 atoms, F $11.50, totalShares 1,000 |
| 8.5 keeper **Liquidate mode 0** on Y's XB leg, XA sibling in the bundle (`2X1NW2am…`) | repaid $9.8883, **unpaid front $1.6117**, deficitMode 1, oi 0/0; Y keeps its XA leg |
| 8.5 where the repay went | XB insurance $9.888725 belongs to the 1,000 dead shares: no receipt can claim it, core op 9 by a wallet -> 102. LP: in $20.00, out $8.499575, **loss $11.500425** = unpaid front $1.6117 + $9.888725 repaid after it left |
| 8.5 **StartWindDown by a stranger, oracle 3 slots old**, deficitMode 1 (`4UKS7Jn7…`) | XB is WINDDOWN (ba9b7d8: 105) |
| 9 XB ResolveMarket (`5YiA5Hx6…`) | `insFronted` $1.6117 -> 0; insurance $9.888725 stays; deposits 101; TombstoneMarket 119 |

10. **ForceClosePair on a haircut side** (FCP, no fronting, no insurance): long 3.0 against short 1.0 + short 2.0;
    at $111 the 2.0 short is bankrupt by $1.04 -> Liquidate mode 0 -> oi 1,000,000 / 1,000,000, raw basis 3,000,000 /
    1,000,000, `adlLong` 333,333,333, deficitMode 1. StartWindDown by a stranger with a fresh oracle, exit window
    (10 slots), then one permissionless ForceClosePair (`2M4AwRqz…`): the long's effective quantity was 999,999, so it
    left **oi 1/1, raw basis 3/1, a long leg with raw basis 3 and effective quantity 0**. Then: ForceClosePair -> 103,
    ClearDeadLeg(long) -> 118, ClearDeadLeg(short) -> 118, ResolveMarket -> 118. In that state **$31.96 of the long's
    profit sat in the market's `R_m`** (Dex R $37.06 against $5.10 before and after), escrowed by deficit mode. A
    mode-1 Trade of qty 1 signed by BOTH owners (`5FBuuSoT…`; both keys are ours) emptied it, the next RefreshLeg paid
    the $31.96 out (C $409.73 -> $441.69) and ResolveMarket passed.
11. **Clean exit**: all positions closed, every LP receipt at 0 shares, all collateral withdrawn (`+$507.105402` back
    to the funder, $6.1132 in LP2's own account). Vault `$11.337571` = insurance no receipt can claim $11.331273 (XB
    $9.888725 + FRT $1.439548 + 3 x 1,000 atoms of dead shares on BTC / ETH / XA) + reward pots 6,296 atoms + 2 atoms
    dust. This is test USDC; on mainnet the same paths strand real money.

### Deviations from the request

- "Bankrupt loser -> mode 0 liquidation -> unpaid front -> real insurance loss" was shown twice with different LP
  behaviour: on FRT the LPs stayed and shared the loss; on XB the LP left while fronted, which also strands the repay.
- The long/short cross portfolio (X) and the bankrupt cross portfolio (Y) are two portfolios, as at ba9b7d8; the
  fronted winners were X on XA and CP on XB.
- "Winning leg supports the losing leg" is shown on the operator-oracle pair (Pyth prices cannot be steered); on
  BTC / ETH only the shared margin and the withdraw limit.
- Section 10 was not in the request. It was added to confirm a source finding and ran as a second pass.
- Pass 1 was sent with the deploy script reading `elf-early/` (the build-and-test run had not finished); those ELFs
  are byte-identical to `build/`.

## Client changes

- `src/lean/abi.ts`: `LEAN_ABI.v2` = 1ec11db (same sizes; `amm.dex: 112`), new caps `activeLegMinMargin`,
  `adlRounding`, `zeroFundingWhenOff`, `windDownOnDeficit`; `V2_CODE` = the five new ELF hashes; the header lists
  every difference to ba9b7d8.
- `src/lean/insurance-module.ts`: `insInitPool` takes `payer` (+ optional `rentLamports`): 7 accounts, 18 B;
  `INS_MAX_COOLDOWN_SLOTS`, `INS_POOL_MIN_RENT_LAMPORTS`; `INS_POOL_CREATABLE_ON_CHAIN = true`.
- `src/lean/parsers.ts` / `constants.ts`: OracleAmm revision id `"ba9b7d8"` -> `"1ec11db"` with the new quote rules
  (`OracleAmmCtx.dex`, `q.adlActive`, `q.lpDex`, state written only on an authenticated inventory change, reducing
  mode rule); new ELF hash. `instructions.ts`: `PropAmmOffer.adlActive` -> isRamping byte 3.
- `src/lean/liquidator.ts`: `simSyncLegMargins` applies the `minMm` floor to an open eff-0 leg on v2. Settlement,
  liquidation and the keeper are otherwise unchanged (upstream did not touch them).
- `src/lean/adl-heal.ts`: stays the r4 kernel; new `postAdlRawAddV2`, `legCloseCapV2`, `applyCloseV2` (floor rounding,
  full-close snap, residual check). `reward-module.ts`: `rewardNextReserveRate(..., abi)` — `"v2"` = the 2x-capped
  rule, default unchanged for the r4 bidder.
- `src/lean/prize-monitor.ts` + `scripts/_lean-oi-monitor.ts`: optional `insPools` extra — per market the pool and OUR
  receipt (owner, size, magic, pool binding, cooldown, receipt owner are checked): shares, cash value, forfeitable
  front; keyed on our shares and cash value. In module mode `ins=` moves when other LPs come and go; `insLp=` is the prize.
- `scripts/lean-v2-deploy.ts`: `INSURANCE_AUTH=module` works: InitPool in the market-birth transaction (size
  checked), `INS_COOLDOWN_SLOTS` (required for `--live`), insurance as a module deposit, pool / receipt recorded and
  verified. `scripts/_lean-v2-smoke-devnet.ts`: rewritten around the module (sections above).
- Tests: `abi-v2.test.ts` (new caps, ctx.dex, 1ec11db quote rules, margin floor, floor rounding, reward rate, module
  monitor; real 1ec11db bytes incl. a pool and a receipt in `fixtures/v2-devnet.json`), `insurance-module.test.ts`
  (InitPool 7 accounts / 18 B against the Rust builder). `npm run test:unit` 257 / 257, `typecheck`,
  `typecheck:tests` clean.

Not ported: there is still no LimitMatcher / PercolatorVault client. The retired ba9b7d8 OracleAmm quote rule is no
longer modelled (a ba9b7d8 ctx parses but must not be traded with this client).

## Mainnet DRY plan (`proof/6-mainnet-dry.txt`; nothing sent)

Same steps on NEW program ids
(`CONFIRM_MAINNET=yes INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 npx tsx scripts/lean-v2-deploy.ts --live`):

- **SOL ~2.35 available** (program rent 1.131 kept + 1.131 transient buffers refunded + account rent 0.071 + fees
  ~0.02; **~1.22 spent / locked**; funder holds 15.25). The programs are ~25% larger than at ba9b7d8 (was 1.90 / 0.99).
  Wallet mode: 2.346 / 1.215.
- **USDC $7,142** (5 prizes x $1,388.40 + 2 liquidator portfolios x $100); the funder holds $33.98 — the round-4
  prizes are still on the old DEX. The mainnet liquidator key holds 0 SOL (fund ~0.3).

**`insuranceAuth` (frozen at CreateMarket) — recommendation: `module`, cooldown 0.**

| mode | who can take the insurance prize | cost |
|---|---|---|
| `module` | our receipt's owner (the funder) for OUR shares only; nobody can take another LP's | 1,000 atoms of dead shares per market; hunters can deposit next to us; the module rules below |
| `wallet` | the funder key, everything, at any time | an operator key over the whole insurance of a "no admin" bounty |
| `none` | nobody | the prize can only leave through fronting; a RESOLVED market's rest goes to the reward pot |

`module` is the closest to round 4 (the prize is LP shares on our receipt) and the only mode with no key over other
people's deposits. Use cooldown 0: the cooldown runs from a receipt's last deposit, so it never binds on a prize that
was deposited once, and it protects nothing here (insurance earns no fees, deposits are priced at `I + F`). The deploy
script sends InitPool with CreateMarket, so nobody can choose the cooldown for us. Operating rules that follow from the
smoke: never burn our shares while `insFronted > 0` (the forfeited part and any later repay go to whoever stays, or to
the dead shares); never deposit while `insFronted > 0`.

**Open before `--live`** (ABI break, so this is your decision): new findings 1 and 2 below. On a live bounty they
mean one bankruptcy that our liquidator does not prevent lets anyone freeze the market at the last mark, and the
wind-down that follows can get stuck with money in it.

## Program findings (1ec11db)

New:

1. **Permissionless wind-down of a live market after any bankruptcy.** `handleStartWindDown` (Program.lean:1956-1957)
   accepts `deficitMode != 0` in place of a stale oracle. `deficitMode` is set by any bankruptcy (:605) and is only
   cleared when the market is completely empty (:562, :996, :1884, :1942, :2046). Shown: XB (`4UKS7Jn7…`, oracle 3
   slots old) and FCP, both signed by a key that is not the creator. After that `UpdateOracle` is rejected (:967), so
   the mark is frozen; positions can only be closed, and after the exit window anyone can ForceClosePair them at that
   mark. From source, not run: an attacker can hold both sides and let its own losing leg go bankrupt; the keeper's
   mode-1 takeover prevents it only while the leg fits a takeover portfolio ($100 covers ~$1,000 of notional) and the
   mark does not jump past the leg's margin between two keeper ticks.
2. **ForceClosePair can leave a wind-down nobody can finish alone.** Program.lean:2000-2002 requires both effective
   quantities > 0 (ba9b7d8 treated 0 as 1). On a side with an ADL haircut the last leg's effective quantity floors
   below the side's open interest (FCP: 999,999 of 1,000,000), ForceClosePair closes that much and leaves oi 1 with a
   leg of raw basis 3 and effective quantity 0. Condition: the side's raw / oi ratio is not exact in the 1e9 ADL index
   (3 here, also 6, 7, 9, ...); a ratio of 2, 4 or 5 closes cleanly, and without a haircut it cannot happen. A ratio of
   3 needs one bankruptcy that removes two thirds of the other side's open interest. ForceClosePair (103), ClearDeadLeg (:1925 / :1931 need
   `oi <= raw - rawLeg`: 118) and ResolveMarket (118) all reject. The market stays in WINDDOWN; in deficit mode the
   winners' escrowed PnL stays locked (:550-553). Shown on devnet (section 10). The only exit is a mode-1 trade of the
   last unit signed by BOTH owners — or a fill against a matcher LP, if one still quotes; not tried.
   Fix: let ClearDeadLeg remove an effective-0 leg together with the side's residual open interest, or keep the old
   "effective 0 counts as 1" in ForceClosePair.
3. **InitPool is still first-caller-decides** (InsuranceModule.lean:334): any cooldown from 0 to 7 days, immutable.
   Shown on PM. A market creator must send InitPool in the CreateMarket transaction; the program does not require it.
4. **Module markets can never be tombstoned once a deposit was made**: the dead shares' part of `I_m` (and anything
   repaid or deposited into a pool whose LPs left) stays after resolve (shown: FRT $1.439548, XB $9.888725,
   TombstoneMarket 119). 6.1 moved, not fixed.
5. From source only: a leg whose effective quantity floors to 0 on an ACTIVE market with side oi > 0 has close cap 0,
   cannot be cleared and now locks `minMm` until a wind-down (Program.lean:1432 / :1523, :465-467, :1925). The
   OracleAmm's vol baseline (`lastFeedPrice`) is frozen at the last fill, so after a quiet drift the first quotes are
   wide until a fill lands (OracleAmmMatcher.lean:1053, :870-875); it fails safe for the LP.

Still open from before: the items marked NOT FIXED / CHANGED in the tables above; `rewardRecipient` is any non-zero
key; `MainnetFacts.lean` `MAINNET_*_ELF_SHA256` alias the V2 hashes while mainnet runs e3e534d; `build-and-test.sh`
pins no lean-svm revision and needs `../lean-svm/build/noop.so`, which it does not build.
