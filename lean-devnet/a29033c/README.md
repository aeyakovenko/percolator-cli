# percolator-lean a29033c — client port, devnet SMOKE and B1 / B2 regressions (2026-12-06)

Upstream head `a29033c` ("Refactor #1 Pay/#2 Move/#3 PotMutex, fix S10 wind-down deadlock, and rewrite trader-first
docs") replaces `1ec11db` as the client's `abi: "v2"` table. Nothing was sent to mainnet. The r4 (e3e534d) tables,
builders and parser output are untouched (`tests/lean/fixtures/r4-golden.json` unchanged, golden test passes).

## Verdict

**NOT READY for the mainnet v2 deploy as the blockers were stated: B2 is fixed, B1 is unchanged.** If B1 is accepted
as designed (the S8 decision in `/tmp/bugs-history.md`: "creating a new market is the easiest"), nothing else found
here blocks the deploy.

| blocker | verdict | source (a29033c `Percolator/Program.lean`) | devnet |
|---|---|---|---|
| **B1** StartWindDown is permissionless while `deficitMode != 0`, fresh oracle | **NOT FIXED** (not touched) | `:1964-1965` `require (age > maxStale || defMode != 0)` | 4 markets: a non-creator wound down a live market with an oracle 4-8 slots old, right after one bankruptcy (`65mN9GY3…`, `5tCeTVkp…`, `4A6DB7kX…`, `2X7E3x78…`). Before the bankruptcy the same call simulates 105 |
| **B2** ForceClosePair leaves an unfinishable wind-down at a non-exact haircut ratio | **FIXED** | `:2004-2022` ForceClosePair sized by side-total caps; `:1920-1941` ClearDeadLeg sweeps a cap-0 leg; `:1338-1347` `sideCapAndRedU64`; `:1351-1388` `bilateralReduceCore` | 3 markets with the 1ec11db pre-state (ratio 3): each emptied by 1-2 instructions signed only by a stranger, winners paid, ResolveMarket, every portfolio withdrew everything |

What B1 costs, as far as these four runs show: the market stops (mark frozen, `UpdateOracle` 101, no new
positions). In all four cases the mark was still the current price, every solvent party was paid and withdrew, and
the only loss was the bankruptcy's own bad debt ($1.04 of $33.00 winner PnL on FCP / FCS / FCD), which exists
without the wind-down too. Not measured: positions force-closed at the frozen mark after the real price has moved
away from it — whoever is on the wrong side of that gap loses or gains it. What it costs on a bounty:
after one bankruptcy our liquidator does not prevent, anyone ends that BTC or ETH market, and the market, its pool,
reward cfg and the ownerless AMM ctx (its market list is fixed) have to be created again.

## What changed 1ec11db -> a29033c (read from source)

Outside `Percolator/Verify/`, the docs (`README.md`, `INVARIANTS.md`, new `ARCHITECTURE.md`, `PROOFS.md`) and
`svm-runner/src/boring_tests.rs`, **only `Percolator/Program.lean` changed** (295 lines). `Layout.lean` and the eight
other programs are byte-identical: **no account size, offset, opcode, instruction shape or error number moved**, and
only `percolator.so` has a new hash.

| item | 1ec11db | a29033c |
|---|---|---|
| ForceClosePair (op 15) quantity | `min(effL, effS, oiL, oiS)` with `eff = floor(rawLeg x adl / 1e9)` of the stored (already floored) adl; both must be > 0 | **`min(capL, capS)`, `cap = min(oi, floor(rawLeg x oi / rawSide))`** — the mode-1 close cap; a leg closed at its cap burns its whole rawBasis |
| ForceClosePair errors | side oi 0 -> 118; a leg of effective quantity 0 -> 103 | the same numbers: side oi 0 -> 118 `nonzeroOi`; a leg of close cap 0 -> 103. (A leg with rawBasis 0 would be 118 instead of 103, but it is FLAT and fails the side check first) |
| ClearDeadLeg (op 13) in WINDDOWN | stored-adl effective quantity 0 and `oi <= rawSide - rawLeg` | **close cap 0** and `oi <= rawSide - rawLeg` (cap 0 implies the second condition, so a cap-0 leg can always be swept) |
| "#1 Pay" `applySidePay` | inline in UpdateOracle (price move and funding) | one helper; same arithmetic, same order |
| "#2 Move" `creditLegRaw` / `debitLegRaw` / `sideCapAndRedU64` / `bilateralReduceCore` | inline in tradeCore modes 0-3, Liquidate, ForceClosePair | shared helpers. Checked line by line: mode-0 open stores `rawLeg + rawAdd` as before, Liquidate stores `rawB - rawClose` as before (victim and liquidator portfolio cannot alias, `:1841`), mode 1 keeps the "residual effective quantity > 0" rule, ForceClosePair does not |
| "#3 PotMutex" | — | proof only: `realizedPool == 0 || insFronted == 0` on every live market. No settlement code changed |
| StartWindDown, fees, reward routing, insurance, fronting, repay, bankruptcy, resolve write-off | — | unchanged. Fees still go 100% to the reward pot; `V = C + I + R + F` |

The client's settlement, liquidation and insurance arithmetic needed no change.

## Build

- `/home/ubuntu/build-tree/a29033c/percolator-lean` (fresh clone at a29033c), sibling `lean-svm` **2d4ad2f** (fresh
  clone; the revision `INVARIANTS.md` names, still lean-svm's head), `build/noop.so` built with lean-svm's own build
  step, Lean v4.36.0. No source was modified.
- All 9 production ELFs equal the `V2_*_ELF_SHA256` constants of `Percolator/Verify/MainnetFacts.lean`:

| binary | size | sha256 | vs 1ec11db |
|---|---|---|---|
| `percolator.so` | 127288 | `0fc730ce249ab94cd04fa5ceb975ad483e1b418539c69569139f04adb9edd3e4` | **new** (was 130904 B `ce6f2328…`) |
| `oracle_adapter.so` | 19408 | `801830f6b451b4a1d2cadc76dc17f72a0b84b89dbe6477b83b04402bf78fa45d` | same |
| `reward_module.so` | 27520 | `be86c43e88dbfae29a99f1fd2f23cb8e4a0e5663c46ba83525c2bd0c16578521` | same |
| `insurance_module.so` | 17120 | `30bde70eede407feb85f42182e187493317e034d0fbcc49a6bb1e26cdffe5314` | same |
| `oracle_amm_matcher.so` | 25968 | `68624c5d04f53fcd7c7ed2004f17a9c7320e02f5c9af5bf6e4d1814bb48efb7f` | same |
| `percolator_vault.so` | 34456 | `b7642c098be9ad83000e32bb34202012d8f51316f16150777014033323989ef9` | same |
| `ewma_oracle.so` | 22864 | `7565a2479decc2e84cbd1cade31484ac3e012dac07747a0cd480d9822a7d104a` | same |
| `limit_matcher.so` | 16024 | `5782a0f7c675718c4a804abc84e4516896cc4f2c6330e4ade6294cd35fdb49a6` | same |
| `matcher.so` | 6672 | `641f24246afcccb768130d6d87c2679a72fb56fc054aae1ce7065c1c13b704d8` | same |

- `scripts/build-and-test.sh`, unmodified: **exit 0** in 15m43s, HygieneCheck "4017 theorems" (1ec11db: 4080),
  "ALL 17 ... SUITES PASSED 100%" (`build-tree/a29033c/build-percolator.log`). Its `build/*.so` are byte-identical to
  the nine ELFs built first (`elf-early/`).
- `build-and-test.sh` runs `cargo run`, whose Suite 12 still says "44 Boring"; the two new S10 tests are `cargo test`
  cases it does not run. Run separately: `cargo test --release` **46 passed, 0 failed**, including
  `boring_45_s10_winddown_nonexact_adl_terminates` and `boring_46_s10_clear_dead_leg_cap_zero_sweep`
  (`build-tree/a29033c/cargo-test.log`).

## Devnet smoke (`proof/`)

Fresh program ids (keys in `~/.config/solana/lean-a29033c-devnet/`, on-chain sha256 == the build):
percolator `EwEG4S8FbM6tapmQLVos2V8vpJr7dAVrZqgALB24yAPa`, oracle_adapter `FErLdrJ4J3EmatYcUWy4iEMt2R5v7ZS4FaFbdLE7fJ6K`,
reward_module `8SnXWM5UfxxKqUjBMEhm7AfCJZtfXFNbrUrnBRMJMzgz`, insurance_module `5GrK8vfnpJsVhXqtvucqhcuGXXzfZySZYfp2vqmbTRYj`,
oracle_amm_matcher `C7PRQSg1R8bZEEMMpHb9QPViA7NfDCbhVn7WqeaT5eKw`. DEX `6qtXfYF9dLq5ys7EVECJzxyMWdhVkdc767zBpaQaRPT3`.
All signatures are in `manifest-v2-devnet.json` (`signatures`, `smoke.signatures`; `smoke.ledger` has insurance /
insFronted after every step, `smoke.wd` the three regression markets).

| file | what | result |
|---|---|---|
| `1-devnet-deploy.txt` | `INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=48 LIQ_USD=40 scripts/lean-v2-deploy.ts --devnet`: 5 programs, InitDex, BTC + ETH Pyth markets (CreateMarket + InitAdapter + InitPool in one 988 B transaction), insurance as module deposits, reward cfgs, first Pyth cranks, ownerless OracleAmm ctx + LP, prizes, liquidator portfolios | 29 ok, 0 failed |
| `2-devnet-smoke-run.txt` | `scripts/_lean-v2-smoke-devnet.ts`, sections 0-10 in one pass | **182 ok, 0 failed** |
| `3-…`, `3b-…`, `3c-liquidator-keeper-*.txt` | the production keeper `--live --once` (called by the smoke): TST takeover, cross takeover, cross bankruptcy | on-chain event == prediction each time |
| `4-keepers-on-v2-manifest.txt` | crank cron (BTC, ETH), quote keeper `--dry`, liquidator `--dry --once`, reward bidder dry, oi monitor on the v2 manifest (run after the exit, so balances are 0) | run |
| `5-devnet-smoke-exit.txt` | `--exit` | 30 ok, 0 failed |
| `6-mainnet-dry.txt` | `scripts/lean-v2-deploy.ts` DRY with the new default `INSURANCE_AUTH=module` (mainnet plan, reads only) | 11 ok, 0 failed |
| `7-r4-mainnet-readonly-check.txt` | oi monitor + liquidator `--dry --once` on the LIVE `lean-mainnet-r4.json` (read only) | r4 state read as before (the one failed refresh simulation is the unfunded mainnet liquidator key) |

Every step was predicted by the client and was equal on chain. Conservation `V == SPL == C + I + R + F` was checked
after every step, 0 deviations; PotMutex (`R_m == 0` or `insFronted == 0`) held on every market named in a step.

Sections 0-9 are the 1ec11db smoke again and gave the same numbers:

1. **Dual-ABI read**, Pyth cranks on BTC and ETH through the v2 adapter, **AMM trade** (userCross bought 200 BTC
   units, fee 3,732 atoms -> reward pot, insurance unchanged).
2. **Cross on the Pyth markets**: one portfolio, BTC (AMM) + ETH (bilateral) legs, `totalMm $2.00 = 1.00 + 1.00`;
   withdraw without refreshing both legs -> 122; limit `equity $19.988398 - totalIm $2.00`.
3. **InsuranceModule with open interest**: LP2 $5 -> 5,000,000 shares at NAV $20; cooldown 505; foreign owner 111;
   core op 9 by a wallet 102; paid exactly $5.00 back after the cooldown. Removed ops 123; CreateMarket bounds 103;
   S9 `fundE6 = 1` on a `fundingCfg 0` market -> 104.
4. **Mode-1 takeover by our keeper** (TST): solvent under-margined long (eq $4.98 < MM $5.694), mode 0 simulates
   103, keeper took it over, liqFee $0.4745.
5. **Fronting with two LPs** (FRT): front $3.00 -> LP2 leaves while fronted (cash $6.80, forfeits $1.20) -> repay
   $3.00; front $10.00 -> bankrupt loser liquidated mode 0 -> repaid $7.98, **unpaid front $2.02**.
   **Pin regression**: with the front unpaid both LPs withdrew all their cash (`Udi1io6q…`, `4jKUyJsS…`): LP1
   -$0.134189, LP2 -$1.886800, together $2.020989 = the unpaid front + 989 atoms left to the dead shares.
6. **Cross + fronting** (XA / XB): X = long XA + short XB in one portfolio, `totalMm $12`, `totalIm $20`; X's
   winning leg **fronted $3.00** while its loser is unrefreshed; withdrawing the fronted money without refreshing
   the losing leg -> 122, with both refreshed the limit is the net; repay $3.00; keeper **mode-1 takeover** of X's
   XB leg with the XA sibling in the bundle (liqFee $0.1425); Y bankrupt on XB (bad debt $1.6117): CP fronted
   $11.50, the only LP left while fronted (paid $8.499575), keeper mode 0 -> repaid $9.8883, unpaid $1.6117.
7. **InitPool probes** (PM) and the **wallet path** (WAL): unchanged. **Resolve** of FRT and XB: `insFronted` -> 0,
   insurance untouched, deposits 101, TombstoneMarket 119.

### 10. Regressions B1 and B2

Three operator-oracle markets (no insurance, no fronting), each built to the 1ec11db deadlock pre-state: longs of
3.0 in total against short1 1.0 and short2 2.0 (capital $21); at $111 short2 is bankrupt by $1.04 -> Liquidate mode 0
-> **oi 1,000,000 / 1,000,000, raw basis 3,000,000 / 1,000,000, `adlLong` 333,333,333, deficitMode 1** on all three
(equal to the 1ec11db run). The long(s) and short1 are solvent and still open.

**B1.** On each market StartWindDown signed by the liquidator key (not the creator, owner of none of the
portfolios) simulated 105 `oracleNotStale` while the market was healthy. After the one bankruptcy the same key sent
it with the oracle 7-8 slots old (maxStaleness 9,000) and the market went to WINDDOWN. `UpdateOracle` by the oracle
authority then simulates 101: the mark is frozen at $111. Also on XB in section 6 (oracle 4 slots old).

**B2.** After the exit window (10 slots) every transaction below was paid and signed by that stranger only.

| market | long legs | client plan == what ran | 1ec11db rule on the same state |
|---|---|---|---|
| **FCP** `9iuPokwV…` (the exact 1ec11db scenario) | 3,000,000 | ForceClosePair q 1,000,000 -> oi 0/0, raw 0/0 (`4nU6wxbX…`) | closes 999,999 -> oi 1/1, raw 3/1, leg raw 3 / effective 0: stuck |
| **FCS** `HHrCz1Zf…` | 2,000,000 + 1,000,000 (caps 666,666 + 333,333 < oi) | ForceClosePair(long0) q 666,666 -> oi 333,334/333,334, raw 1,000,000/333,334 (`4eYzxZKE…`); ForceClosePair(long1) q 333,334 -> empty (`p9CpjHEc…`) | first close leaves long0 with raw 2 / effective 0; not stuck (ClearDeadLeg took such a leg there) |
| **FCD** `3iwawrvE…` | 2,999,998 + a dust leg of 2 (cap 0) | ForceClosePair on the dust leg simulates 103; ClearDeadLeg(dust) -> raw 2,999,998/1,000,000 (`4YU4t3FJ…`); ForceClosePair(long0) q 1,000,000 -> empty (`NAt98Njm…`) | closes 999,999 -> oi 1/1, long0 raw 1 / effective 0; not stuck (clearable there) |

Each state after each step equalled the client's `forceClosePairV2` / `clearDeadLegV2` result. Then, still without
an owner's signature:

| market | winners paid by RefreshLeg (predicted = actual) | ResolveMarket | deposits -> withdrawn |
|---|---|---|---|
| FCP | long0 pending $33.00 -> **$31.96** (`5ZpszewF…`) | `3Ah5epCW…` | $111.00 -> $110.88 (long0 $91.90, short1 $18.98, short2 $0) |
| FCS | long0 $22.00 -> $21.306666, long1 $11.00 -> $10.653334 | `2RchAJ99…` | $121.00 -> $120.88 |
| FCD | long0 $32.999978 -> $31.959977, dust leg $0.000022 -> $0.000022 | `Pqg4ewuT…` | $116.00 -> $115.879998 |

The difference is exactly the trade fees in the market's reward pot (120,000 / 120,000 / 120,002 atoms; liquidation
fee 0, dust 0). `R_m` 0, `P+` 0, deficitMode back to 0 before resolve: nothing stays in the market. The $31.96 that
1ec11db locked on FCP was paid in the transaction after the single ForceClosePair.

Before the wind-down, ClearDeadLeg of FCD's dust leg on the ACTIVE market simulated 118: a cap-0 leg can only be
removed in WINDDOWN (it exists only on a haircut side, where the wind-down is open to anyone).

**Clean exit**: all positions closed, every LP receipt at 0 shares, C == 0 (`+$396.465082` back to the funder in the
exit pass, $6.1132 in LP2's own account). Vault `$11.337893` = insurance no receipt can claim $11.331273 (XB
$9.888725 + FRT $1.439548 + 3 x 1,000 atoms of dead shares) + reward pots 6,618 atoms + 2 atoms dust — the same
stranded amounts as at 1ec11db.

### Deviations from the request

- "The exact 1ec11db ForceClosePair deadlock scenario" is the same pre-state (same legs, same numbers). The stuck
  state itself (oi 1/1, raw 3/1) cannot be reached on a29033c: ForceClosePair no longer produces it and a mode-1
  trade that would leave it is rejected (103, the residual rule). The client kernel shows a29033c also closes that
  state (`forceClosePairV2` q 1; unit test).
- FCS and FCD were added: with one long leg the cap is the whole open interest, so the exact scenario exercises
  neither the rounding of several caps nor ClearDeadLeg's new branch. Only FCP was a deadlock at 1ec11db (the client's
  1ec11db kernel reports no stuck state for the FCS / FCD leg splits); FCS and FCD test the new code paths, they do
  not reproduce the bug.
- The deploy and the smoke read `elf-early/` (the build-and-test run had not finished); those ELFs are
  byte-identical to `build/`. The mainnet DRY read `build/`.
- `/tmp/bugs.md` does not exist; the "1ec11db devnet smoke" entry was read from `/tmp/bugs-history.md:782-793`.

## Open findings against a29033c

Everything outside `Program.lean` is byte-identical to 1ec11db, so those verdicts carry over. `Program.lean` lines
re-located:

| item | verdict at a29033c | where |
|---|---|---|
| NEW 1 (B1) permissionless wind-down on `deficitMode != 0` | NOT FIXED | Program.lean:1964-1965 |
| NEW 2 (B2) ForceClosePair deadlock | **FIXED** | Program.lean:2004-2022, :1920-1941; devnet section 10 |
| NEW 3 / #17 6.1 a module market can never be tombstoned once a deposit was made | NOT FIXED | Program.lean:2092; devnet: FRT / XB TombstoneMarket 119 |
| source finding 5: effective-0 leg on an ACTIVE market locks `minMm` | NOT FIXED, narrower | Program.lean:1928 / :1939; devnet: FCD dust leg 118 while ACTIVE, swept in WINDDOWN |
| #16 3.2 VaultReceipt / module receipt init without signer | NOT FIXED | PercolatorVault.lean:941-949; InsuranceModule.lean:429-437 |
| #16 3.3 takeover EV gate 0.5x vs 0.25x fee floor | NOT FIXED | PercolatorVault.lean:1144; Program.lean:1791 |
| #16 FLAG_PIN_FID set for a zero feed id | NOT FIXED | OracleAdapter.lean:552-554 |
| #17 4.1 / 4.2 OracleAmm vol through a dust fill per slot | NOT FIXED | OracleAmmMatcher.lean:1053-1055, :866-875 |
| #17 6.2 market CloseAccount has no authority | NOT FIXED | Program.lean:2118-2121 |
| #17 6.3 cachedIm not re-verified | NOT FIXED | Program.lean:261-263 |
| #17 3.3 reward token accounts: close_authority / delegate | NOT FIXED | RewardModule.lean:423-429 |
| unsignable insuranceAuth: donate-only, never swept | NOT FIXED | Program.lean:129-150, :2092 |
| ungated insuranceAuth withdraw (moot in module mode) | NOT FIXED | Program.lean:1185-1212 |
| module: a leaver forfeits its share of the front; a repay after all LPs left goes to the dead shares | NOT FIXED | InsuranceModule.lean:426, :454, :545; devnet sections 5, 6 |
| InitPool first caller picks the cooldown (capped at 7 days) | NOT FIXED | InsuranceModule.lean:334; devnet PM. The deploy script sends InitPool with CreateMarket |

New at a29033c (none is a fund-safety issue):

1. `scripts/build-and-test.sh` does not run the two S10 regression tests (`cargo test` only; Suite 12 still runs 44).
2. Upstream's own caveat (README promise 10): S10 is proven as single-step progress plus abstract bounded
   termination; the link to whole traces is "pending". The client's exhaustive check over 11,436 small two-leg
   states (`abi-v2.test.ts`) and the three devnet markets found no state that does not terminate.
3. Carried over: `MAINNET_*_ELF_SHA256` alias the V2 hashes while mainnet runs e3e534d; `build-and-test.sh` pins no
   lean-svm revision and needs `../lean-svm/build/noop.so`, which it does not build.

## Client changes

- `src/lean/abi.ts`: `LEAN_ABI.v2.commit = "a29033c"`, `V2_CODE.percolator` = 127,288 B `0fc730ce…` (the other four
  unchanged), new cap `windDownSideCap` (v2 true, r4 false), header section "a29033c vs 1ec11db".
- `src/lean/adl-heal.ts`: `forceClosePairV2`, `clearDeadLegV2`, `windDownPlanV2` (the permissionless sequence that
  empties a wind-down), `forceClosePair1ec11db` (the old rule, to show what changed). The r4 kernels are untouched.
- Not changed, because upstream did not change them: builders, parsers, the liquidator simulation, the prize
  monitor, the InsuranceModule client. The OracleAmm revision id and `matcherRev` stay `"1ec11db"` (that ELF is the
  same build).
- `scripts/lean-v2-deploy.ts`: pinned to a29033c (build dir, key dir, manifest dir); **`INSURANCE_AUTH` defaults to
  `module`** in every mode. This removes a mainnet guard: `--live` used to refuse to run without an explicit
  `INSURANCE_AUTH`; now it takes `module` silently (`INS_COOLDOWN_SLOTS` is still required for `--live`).
- `scripts/_lean-v2-smoke-devnet.ts`: section 10 rewritten as the B1 / B2 regressions (three markets, stranger-signed
  wind-down, payout, resolve, full withdrawal); PotMutex added to the per-step conservation check.
- Tests: `abi-v2.test.ts` — new cap, a29033c pin and hash, the wind-down kernels (the devnet states, the 1ec11db
  stuck state, an exhaustive termination check), the a29033c devnet manifest; `fixtures/v2-devnet.json` recaptured
  from the a29033c deployment. `npm run test:unit` 259 / 259, `typecheck`, `typecheck:tests` clean.

## Mainnet DRY plan (`proof/6-mainnet-dry.txt`; nothing sent)

`CONFIRM_MAINNET=yes INS_COOLDOWN_SLOTS=0 npx tsx scripts/lean-v2-deploy.ts --live` (module is the default), on NEW
program ids:

- **SOL ~2.316 available, ~1.203 spent / locked** (program rent 1.11246 kept + 1.11246 transient buffers refunded +
  account rent 0.07058 + fees ~0.02); the funder holds 15.249. Slightly below 1ec11db (2.35 / 1.22): percolator.so is
  3,616 B smaller.
- **USDC $7,142** (5 prizes x $1,388.40 + 2 liquidator portfolios x $100); the funder holds $33.98 — the round-4
  prizes are still on the old DEX. The mainnet liquidator key holds 0 SOL (fund ~0.3).
- Insurance: `module`, pool created in the market's own 988 B transaction, cooldown 0; each insurance prize is
  1,388,399,000 shares on the funder's receipt (1,000 dead shares per market).

Operating rules from the smoke, unchanged: never burn our shares or deposit while `insFronted > 0`. With B1 open,
add: watch `deficitMode` on BTC / ETH; a non-zero value means anyone can end that market.
