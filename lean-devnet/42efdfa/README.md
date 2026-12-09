# percolator-lean 42efdfa → b81cc58 → 55c7815 (= e95f56f = 84f5c80) → c1edaff — Typed-DSL core + #42 / #45 / #46: build, ABI diff, client port, in-place-upgrade rehearsal (devnet, 2026-12-09)

Upstream moved three times while this was being done. `42efdfa` (the Typed-DSL core merge) and `b81cc58` (Program.lean
deleted, proofs only) compile the **same eleven ELFs**; `55c7815` changes two of the five deployed programs again
(`percolator`, `reward_module`). Two later commits change no program source: `e95f56f` (proof files only, not
rebuilt) and `84f5c80`, upstream's head when this was finished, which also moves the lean-svm pin `f9d2737` →
`b37b7af` — built here: **the five deployed ELFs of 84f5c80 are byte-identical to 55c7815's**. Then `c1edaff` changed `OracleAmmMatcher.lean` (and `EwmaOracle.lean`, which we do not deploy): ONE more
of the five ELFs moves. **The candidate is c1edaff = the 55c7815 core / adapter / reward / insurance ELFs + the c1edaff
matcher** (section 7 has what the matcher change means and its devnet run; sections 1–6 were written for 55c7815 and
hold unchanged for the four other programs); everything was run on 42efdfa first and
the parts 55c7815 touches were run again. Nothing in this directory was sent to mainnet; the one mainnet item is a
read of accounts (`proof/mainnet-readonly.json`).

## Verdict

| | |
|---|---|
| wire ABI vs the live code (core / adapter / matcher / reward = 08abab6 ELFs, insurance = 8dc1bbe) | **unchanged.** Every account layout and size, every opcode, account list, instruction-data layout, error number and PDA seed of the five deployed programs is the same. Upstream's own 1,047 lines of instruction builders (`svm-runner/src/main.rs`, `fn ix_*`) are byte-identical between 8dc1bbe and 42efdfa. |
| in-place upgrade of the live round 7 | **compatible; no live account is stranded, mis-read or frozen.** Rehearsed twice on a devnet mirror of the round-7 layout with the production keepers and liquidator running: 8dc1bbe → 42efdfa → back to 8dc1bbe → 42efdfa, then 8dc1bbe → 55c7815. |
| does anything behave differently for the live accounts | **no, today**: every side of every live market has `oi == rawBasis` (never ADL-reduced), and on such a side all the new arithmetic equals the old. Read from mainnet: the stored margins of the cross, the LP and the canary are what both formulas compute. What changes is what happens AFTER a future bankruptcy (see "What changes for the live markets"). |
| #42 / #45 / #46 | reproduced with real transactions on the live core; on 42efdfa the three states are **unreachable** (the liquidation that would create them winds the market down instead). A dust variant of #46 survives 42efdfa / b81cc58 and is closed by **55c7815** — reproduced on all three. |
| client | ported next to 08abab6 / 8dc1bbe as `V2Rev` `"42efdfa"`, `"55c7815"` and `"c1edaff"`; `V2_REV_LATEST` stays `"08abab6"`. `test:unit` 358 pass, `typecheck` clean. |
| recommendation | **upgrade the five live programs in place to c1edaff** (see "Recommended mainnet action"); do not deploy 42efdfa / b81cc58. Needs the owner's go: it is a program change on live markets. |

## 1. Build

`/home/ubuntu/build-tree/<commit>/f9d2737/`: the GitHub tarball of the commit, built with the lean-svm revision its
`lakefile.toml` pins (`f9d2737…`, the same pin at all three commits), `scripts/build-and-test.sh` as shipped, no source
modified. All three: exit 0, the 17 LiteSVM suites pass, `cargo test` 66 passed (the first 55c7815 run was killed
from outside during step 1 and was simply started again; `build-percolator.log` is the complete second run).
`/home/ubuntu/build-tree/84f5c80/b37b7af/` and `/home/ubuntu/build-tree/c1edaff/b37b7af/`: the same for 84f5c80 and
c1edaff with THEIR pin (lean-svm `b37b7af`): exit 0, 17 suites, `cargo test` 66 / 67 passed. 84f5c80's five deployed
ELFs equal 55c7815's; c1edaff's equal them except the matcher. (`quick/` in both trees is an earlier ELF-only pass —
same lake targets and `lean-svm build … --certify` lines, no proofs — that gave the same hashes as the full builds.)
Upstream's head when this was finished, `f706a32`, changes only files under `Percolator/Verify/` on top of c1edaff
(no program source, no pin): not rebuilt.

`percolator.so` is compiled from **`Percolator.Core.Dispatch` (entrypoint `Percolator.Core.entrypoint`)** at 42efdfa,
b81cc58 and 55c7815 (`scripts/build-and-test.sh:23`; `Percolator.lean` imports `Percolator.Core.Dispatch`).
`Percolator/Program.lean` is still in the 42efdfa tree, byte-identical to 8dc1bbe, but nothing compiles it; b81cc58
deletes it. So the fixes exist only in `Percolator/Core/*.lean`, and that is what every devnet run below executed.

The c1edaff matcher: **`oracle_amm_matcher.so` 25,912 B `f162e6926b2292fb54dfb71eb0fefe31c7d2f413ff7f4d74b4ab65ad7ab3156f`**
(the other four deployed ELFs of c1edaff are the 55c7815 ones, byte for byte).

| ELF | live (mainnet round 7) | 42efdfa = b81cc58 | 55c7815 = e95f56f = 84f5c80 |
|---|---|---|---|
| `percolator.so` | 97,416 B `b5c6ff8b…7ad14f` | **86,872 B `60758b03a94858d2444a11398bc04cf3a28d28c70c9e012432a76d1baccf526e`** | **86,944 B `723105606b8e60285ef1186a20ac4f02583e14515cb58e329aac29d2a3bdc650`** |
| `oracle_adapter.so` | 20,368 B `2f060ed9…21a9ef` | **22,224 B `2b94c0adf61de778e4ed596f401df5a9d114329bdf39da2dac293a87ae32d5a0`** | same as 42efdfa |
| `oracle_amm_matcher.so` | 25,656 B `1fb047e9…56f02f` | **25,752 B `f0c785d27c8a18936d78c70b46f6acc90d49224d470035cc08e03ba0aef8ca18`** | same as 42efdfa |
| `reward_module.so` | 23,560 B `7f067ab8…55a279c` | **24,024 B `8d12d590bf36f14d6a8b237fe518b302ed14199ab65ff421b0f5ea3f63659d93`** | **24,040 B `f30c0f6695b210072bee05fcb94ff51664050398f6318da6f2df913c403e9608`** |
| `insurance_module.so` | 16,256 B `013d3dac…e0ff2c` | **16,264 B `59514756634c1b57434ef37ad046a23384f8551620fab38274538d8ebc533667`** | same as 42efdfa |
| `limit_matcher.so`, `ewma_oracle.so` (source unchanged) | `42a92ca7…`, `daf3f3c4…` | identical to 8dc1bbe | identical |
| `matcher.so`, `percolator_vault.so`, `evil_matcher.so` (not deployed) | | new (`09cc29b5…`, `73565ac7…`, `28065314…`) | same as 42efdfa |

All five deployed programs differ from the live ELFs, and all five sources changed. Of the three modules whose own
file did not change, `limit_matcher` and `ewma_oracle` reproduce their 8dc1bbe hashes; `evil_matcher` (a test
fixture, imports `Layout.lean`, which changed) is 8 B larger — so a codegen difference from the new lean-svm pin is
not excluded, only not needed to explain the five.

**Upstream publishes no hash for any of these.** `PROOFS.md` at all three commits still carries the 8dc1bbe table
(`percolator.so` → `Percolator.Program`, 97,416 B, `b5c6ff8b…`; `insurance_module.so` `013d3dac…`), so our build
matches NOTHING in it for the five deployed programs. The only reference is this build: the 42efdfa and b81cc58
trees, built separately, gave the same eleven hashes, and 55c7815 reproduces the nine ELFs whose source it does not
touch.

## 2. ABI diff, precisely

Method: `Percolator/Layout.lean` and the four companion sources diffed as text; the rewritten core compared function
by function against `Program.lean` after normalising the typed accessors (`Market.get_x d` ↔ `loadU64 d MktOff.x`,
…): 24 functions identical, the rest differ only in spelling except the ones listed under "rules"; upstream's test
harness builders diffed.

| | live | 55c7815 |
|---|---|---|
| Dex 136 B, Market 464 B, Portfolio 976 B (header 144 + 8 legs × 104), every field offset | | **identical** (`Layout.lean` now derives the same offsets from `svm_struct`; `dex_offsets_rfl`, `market_offsets_rfl`, `portfolio_offsets_rfl` prove them equal to the old tables) |
| adapter cfg | 312 B | 312 B unchanged for a non-hybrid adapter; a NEW 328 B form (`lastValidBaseSlot` @312, `lastBaseId` @320) is required for hybrid (after-hours) adapters only |
| OracleAmm ctx 1,712 B, reward cfg 400 B, epoch 104 B, bid receipt 120 B, insurance pool 152 B | | identical |
| insurance receipt 88 B | bytes 80..87 padding | bytes 80..87 = `lastDepositSlot` (u64, written by Deposit; the cooldown reads it instead of `lastDepositBucket << 4`) |
| core opcodes 0, 2, 4–14, 16, 17, 19, 21–25; retired 1, 3, 15, 18, 20 | | identical; same account order, same signer / writable requirements, same data layouts (`TypedAccounts.lean` against `src/lean/instructions.ts`; `fn ix_*` identical) |
| module opcodes, their account lists and data | | identical (the module diffs are the rule changes below and nothing else) |
| error numbers | | identical (the core's `PErr` and `IxOp` namespaces are byte-identical; no module adds, removes or renumbers a code) |
| PDA seeds: vault `["dvlt", dex]` (stored bump), oracle auth `["orac", cfg]`, reward auth `["rewm", cfg]`, pool `["ins_pool", market, cooldown u64]` | | identical — the 8dc1bbe pool seeds are kept, so the round-7 pools (3-seed) keep paying. The four round-5 legacy pools (2-seed, $0.001 of dead shares each, RESOLVED markets) are as unpayable as they already are under the live module |

Rules that changed (all in `src/lean/abi.ts` `V2_REV_CAPS` and `src/lean/core-42efdfa.ts`):

| | live | 42efdfa / b81cc58 | 55c7815 |
|---|---|---|---|
| **D1** quantity a leg's margin is computed from | `floor(rawB × adl / 1e9)`, `adl` = the stored `floor(1e9 × oi / raw)` | `ceil(rawB × oi / raw)`; `+ ceil(eff / 2e6)` of margin on an ADL-reduced side | same |
| remainder gates (Trade, bilateral reduce, partial Liquidate) | `floor(rem × adl / 1e9) > 0` | `floor(rem × oi / raw) > 0`; partial Liquidate also needs it (`remCap`, 7f402de) | same |
| **D2** winner's K credit per update | `floor(adl × dK / 1e9)` | `floor(oi × dK / raw)` | same |
| UpdateOracle with funding | two side payments (price, then funding) | ONE net payment | same |
| **D3** mode-0 liquidation that would leave a side at `0 < adl' < 1e6` | ADL (and when `adl'` floors to 0: both sides' OI snapped to 0, #46) | market → WINDDOWN, only the bankrupt leg is closed | same |
| mode-0 liquidation whose cut is ALL the remaining OI while its own side keeps other legs | both sides' OI → 0 (everybody else's leg is dead) | **the same wipe** | market → WINDDOWN, only the bankrupt leg is closed |
| adapter, hybrid mode | 312 B, carries the mark indefinitely | needs 328 B; the carry is bounded by the market's `maxStaleness`; a 312 B hybrid cfg fails every crank | same |
| adapter InitAdapter | | an all-zero pinned Pyth feed id is refused (305) | same |
| insurance Withdraw cooldown | from `lastDepositBucket << 4` | from the exact `lastDepositSlot` @80 | same |
| reward InitReward | | token accounts must have no delegate / close authority; burnMode 0 refuses the native mint and a freeze authority | freeze authority refused in BOTH burn modes; Token-2022 extensions 26 / 28 refused too |
| OracleAmm matcher | adapter cfg must be 312 B | 312 B or 328 B | same |

On a side with `oi == rawBasis` D1, D2 and the gates return exactly the old numbers (unit-tested and read from
mainnet below); the net oracle payment equals the two separate ones there as well.

## 3. What changes for the live round-7 accounts (mainnet, read-only, slot 479,403,558)

`scripts/_lean-42efdfa-mainnet-readonly.ts` → `proof/mainnet-readonly.{txt,json}`: every account the five live
programs own (23 core, 8 adapter cfgs, 54 reward, 18 insurance, 4 OracleAmm ctx), not only the manifest's.

| question | answer from chain |
|---|---|
| is any side of any market ADL-reduced? | **no.** Markets 7 (BTC) and 8 (ETH): long oi 71,483 = raw, short 71,483 = raw; ETH 2,373,912 both. `adl` 1e9 everywhere. The six older markets are empty. |
| margins of the open legs under the new formula | cross `BeHkvUQN…`, LP `ConjRXr1…`, canary `2fGgBryf…`: effective quantity, MM and IM are **the same number** under both formulas at the current mark (6 of 6 open legs `(SAME)` in `proof/mainnet-readonly.txt`). The freshness check `cachedMm == expected` therefore keeps passing after a refresh exactly as today. |
| adapters | 8 cfgs, all 312 B, Pyth, **not hybrid** → cranks unchanged. |
| reward cfgs | 8, all burnMode 1 on wSOL (no freeze authority), vault / escrow / sink without delegate or close authority. All the reward changes are inside `handleInitReward`; an initialized cfg is never re-checked. StartEpoch → SubmitBid → SettleEpoch (dead sink) → ClaimQuote ran on the upgraded mirror on cfgs created by the old code. |
| insurance | the round-7 pools `H5Fa1SwX…` / `ELjXKYsM…` are 3-seed, cooldown 0: Withdraw and Deposit unchanged (cooldown 0 never reads the new field). Our receipts have bytes 80..87 = 0. |
| buffers | op 24 / 25 unchanged (`bufferAuth` = the funder). |
| OracleAmm ctx `BS2XRpCH…` | layout unchanged; the matcher's only change widens what it accepts. |
| code space | `reward_module` has 23,560 B and needs 24,040: **ExtendProgram first** (Agave's minimum, 10,240 B ≈ 0.071 SOL). The other four fit (percolator 107,272 for 86,944; adapter 30,288 / 22,224; insurance 26,064 / 16,264; matcher 35,488 / 25,912). |

Behaviour that does change on the live markets, all of it only after a bankruptcy that the buffer covers:

- **A covered bankruptcy that removes more than 99.9 % of a side's open interest winds the market down** instead of
  ADL-ing the other side to a sliver. Today's BTC market: the cross is 69,455 of 71,483 long units; if it went
  bankrupt alone the canary's 2,028 (2.8 %) stay → ADL as today. Without the canary (or with a remainder under
  0.1 %) the same event would put the market into WINDDOWN: every leg is then closed by anyone at the frozen mark
  (Op 13), gains paid by ClaimResolved. That is the end of that market, not a loss of funds; the production
  liquidator drives that path (`WINDDOWN_CLOSE=on`; run on the upgraded programs in 5c, bed W).
- After any ADL the legs on the reduced side carry slightly MORE margin (exact ceiling + dust margin). A leg that
  was exactly at its limit may need a top-up before it can withdraw or trade; nothing is taken from it.
- Core op 9 / op 25 (insurance / buffer withdrawal) are unchanged: authority, amount <= balance, nothing else.

Nothing is frozen or stranded by the upgrade itself: the rehearsal's first transactions after each program switch
are withdrawals from accounts written by the old code.

## 4. Client (`src/lean`)

- `abi.ts`: `V2Rev` gains `"42efdfa"` and `"55c7815"` with their pinned ELFs (`V2_CODE_BY_REV`); `V2_REV_CAPS` gains
  `coreMath` (`"adlFloor"` / `"exactCeil"`), `oracleNetPay`, `adlMinWindDown`, `liqSameSideGuard`, `adapterHybrid328`,
  `insReceiptSlot`, `rewardInitStrict`. `manifestV2Rev` knows both commits (`b81cc58` → `42efdfa`).
  **`V2_REV_LATEST` stays `"08abab6"`** — every default is the live code.
- `core-42efdfa.ts` (new): `effQtyCeil`, `legCloseCapExact`, `adlDustMargin`, `marginWithAdlFloor`, `legEffQtyBy` /
  `legMarginBy` / `legRemainderCapBy` (either arithmetic), `winnerGainK`, `netOraclePay`, `projectOracleK42`,
  `liquidationHitsAdlMin`.
- `liquidator.ts`: `MktState.coreMath` / `liqSameSideGuard` (absent = the live rules): effective quantity, margins,
  the partial-liquidation gate and the two wind-down branches of mode 0 follow the core that owns the market.
  `scripts/_lean-liquidator.ts` reads the core's revision from its code hash at start and logs it
  (`core …: revision 42efdfa (from its code), arithmetic exactCeil`). **Restart the liquidator after an in-place
  upgrade** (the two arithmetics agree while no side is reduced, so nothing breaks in between).
- `bundle.ts` `projectOracleK(…, coreMath)`; `insurance-module.ts`: `ModuleInsReceipt.lastDepositSlot`,
  `insModuleWithdrawReadyAt(…, exactSlot)`.
- `scripts/lean-v2-deploy.ts`: `V2_REV=42efdfa` / `55c7815` / `c1edaff`.
- Not ported: the 328 B hybrid adapter form (we have no hybrid adapter; `parseAdapterConfig` rejects 328 B);
  `adl-heal.ts` (`planAdlHeal`, the dust-leg gates at :168-169 / :276) and `unwind-plan.ts` (:120), which still
  measure a leg on a REDUCED side with `floor(raw × adl / 1e9)` — on a 42efdfa / 55c7815 core use them only while
  no side is reduced, or expect the chain to gate on `floor(raw × oi / rawSide)` instead.
- Tests: `tests/lean/v2-42efdfa.test.ts` (revision table, rules, D1 / D2 / D3 against the issue numbers, the same-side
  guard, the liquidator simulation on both arithmetics, the receipt slot). `npm run -s test:unit`: 358 pass, 0 fail;
  `npm run -s typecheck`: clean.

## 5. Devnet: the in-place upgrade

`scripts/lean-42efdfa-devnet.sh`. The mirror (`inplace/manifest-mirror.json`): five programs at the LIVE ELFs on new
devnet ids (percolator `9kDsKCn9…`), Dex `3LJ9Kj8z…`, two Pyth-fed markets at IM 500 / MM 250 with 3-seed pools,
insurance and buffer $693.42 each (bufferAuth = the funder), an OracleAmm ctx + LP, one cross portfolio at 95 % of the
IM limit, the shared takeover portfolio, a canary — made by the round-7 runbook (`lean-v2-deploy.ts`, 35 ok) and
`lean-r7-canary.ts` (13 ok). On the same programs and Dex a second copy of the layout on two CUSTOM-feed markets whose
price we drive (`_r7-cross-liq-devnet.ts`, the "bed"), with its own canary. Production keepers
(`lean-r5-keepers-start.sh`) and liquidator (`lean-r5-liquidator-start.sh`) running throughout.

### 5a. 8dc1bbe → 42efdfa (`inplace/logs/0..15`, `inplace/bed/`)

| step | result |
|---|---|
| before (`3-`, `5-`): snapshot of all 24 accounts; insurance / buffer round trip on the old code | 20 ok |
| the bed walked +1 % / +1 %, the bed canary opened; then **the five programs switched one by one, 15–20 s apart, keepers running** (`6-upgrade.log`, `upgrades.json`): matcher `4ik9vo91…` slot 531168271, adapter `49xmA1ng…` 531168351, reward `2Fn7wKvZ…` 531168416, insurance `3mpRAH5w…` 531168485, core `2ZEE7KNb…` 531168551 | on-chain sha256 == the 42efdfa build for all five. The keepers pushed and refreshed through the mixed-version window: 0 failed pushes, 0 failed refreshes (one unrelated `Blockhash not found`) |
| snapshot diff | no account changed size or owner, none disappeared; the accounts nobody touched are byte-identical |
| **money on the new code, accounts written by the old** (`7-`): Withdraw $1 of shares from our existing receipt, Deposit $1 (the receipt's bytes 80..87 go 0 → the slot), a fresh signed receipt in and out, unsigned → `MissingRequiredSignature`; op 25 $1 out and op 24 back, op 25 by a stranger → 102; both markets | **20 ok**, client share arithmetic exact, conservation after every step |
| the mirror canary closed against the AMM and withdrawn (`8-`: OracleAmm fills mode 1, RefreshLeg, WithdrawCollateral) | 3 ok, $9.72 of $10 back |
| **liquidation under a driven price** (`bed/`): both marks +6.5 % without a liquidator → probes: Liquidate of either cross leg in the long form `116 positionHealthy`, without the sibling's refresh `122 stalePortfolioLeg` (as in round 7). Liquidator on (it logs `revision 42efdfa … exactCeil`): first tick refreshes our own winner, **$181.16 FRONTED by insurance**, repaid by the LP's loss in the same tick. Then BTC → +3 % / ETH → +9 %, then 0 % / +12 % | **10 mode-1 takeovers** (8 slices of the cross, both legs of the canary), 16 unload fills into the AMM, **0 failed, bad debt $0, buffers $693.42 / $693.42, conservation 702 of 702 snapshots**; the cross walked down from 67,981 / 2,283,845 to 19,759 / 61,817 units |
| funding | BTC net funding −20,290 → +31,263 atoms per unit across the upgrade, ETH 188 → 1,202: the adapter keeps passing funding, the core keeps applying it |
| reward auction on the upgraded module, cfgs created by the old one (`15-`) | StartEpoch (core op 21) `2Pjroo6y…` / `4EQX2jix…`, bids, SettleEpoch `2q7WE8wk…` / `5L1oFd4S…` (dead sink), ClaimQuote `2Tt7hBRL…`: $1.264951 of the $1.356676 pot |
| **rollback** to the live ELFs after the new code had written state (`10-`, `11-`) | 5 ok; money round trip 20 ok — the old module reads a receipt whose bytes 80..87 are no longer zero |
| forward again (`12-`, `13-`, `14-`) | 5 ok, 20 ok; end snapshot: nothing resized, nothing gone |

Two things the rehearsal showed about the switch itself:

- **In the slot a program is deployed, a transaction that calls it fails** (`UnsupportedProgramId`; one liquidator
  refresh hit it in the third switch and went through on the next tick). Expect a failed crank or refresh per
  program; nothing to do.
- **On devnet the program-data account ended at the size of the new ELF** (core: 97,416 → 86,872 B of code space),
  so the rollback to the 97,416 B ELF needed `solana program extend` first (done by the script: +10,544 B). Mainnet
  did not behave like that at the 12-07 upgrade (the core holds 107,272 B under a 97,416 B ELF today), so this is a
  devnet observation — but read the code space after the upgrade before assuming a rollback fits.

### 5b. 8dc1bbe → 55c7815 (`inplace/logs/20..`, `inplace/bed-V/`)

The definitive run for the candidate. The mirror was rolled back to the live ELFs (`20-`), a NEW bed (`bed-V/`: cross
long 67,751 BTC + short 2,278,155 ETH, its own canary) and the keepers were started under the live code, and then:

| step | result |
|---|---|
| before (`23-`, `24-`): snapshot of 44 accounts, money round trip on the live code | 20 ok |
| the five programs switched in place, keepers running (`25-`): matcher `5HGRaVeo…` slot 531176440, adapter `FLjbbMXj…` 531176523, reward `makfFS7H…` 531176584, insurance `3PA3SaKx…` 531176659, core `2DhK5cPc…` 531176721 | on-chain sha256 == the 55c7815 build for all five. Keepers over the whole run: liquidator 586 ticks / 231 refreshes, **0 failed**; no failed push |
| money on 55c7815, accounts written by the live code (`26-`) | **20 ok** |
| liquidation under a driven price (`bed-V/`): the same script as 5a. Probes: `116 positionHealthy` in the long form (both legs), `122 stalePortfolioLeg` without the sibling's refresh. The liquidator logs `revision 55c7815 (from its code), arithmetic exactCeil, same-side wind-down guard`; first tick: own winner refreshed, **$181.16 FRONTED by insurance**, repaid | **10 mode-1 takeovers** (8 slices of the cross, both canary legs), 18 unload fills, **0 failed, bad debt $0, buffers $693.42 / $693.42, conservation 688 of 688 snapshots**; the cross walked down to 4,900 / 396,710 units |
| end snapshot (`27-`) | nothing resized, nothing gone; untouched accounts byte-identical |

### 5c. Mode 0 on the round-7 layout under 55c7815 (`inplace/bed-W/`, `inplace/bed-X/`)

5a / 5b end with bad debt $0: only mode-1 takeovers ran there. The path 55c7815 changes is the bankrupt one, so two
more beds on the upgraded programs, each with a small 18x victim next to the cross (`bed victim`), BTC walked −6.5 %
without a liquidator, then the production liquidator:

| bed | what happened |
|---|---|
| **X — buffer in place** | `LIQUIDATED mode 0 [bankrupt]` of the victim: bad debt $0.384369, **the buffer paid $0.384369, `prediction MATCH`** (the liquidator's simulation with the 55c7815 arithmetic against the state read back). The market stays ACTIVE with the SHORT side ADL-reduced: oi 67,774 / raw 68,514, adl 989,199,287 — the regime where the new arithmetic differs from the live one. On that market, liquidator on, BTC walked back to 0 %: a mode-1 takeover slice of the cross (19,498 of 67,774), 2 unload fills against the LP's short on the reduced side (68,514 → 48,802), 30 refreshes, **0 failed**, conservation 654 of 654 snapshots. (The −6.5 % jump without a liquidator leaves the cross too deep for the $45 takeover portfolio at first — "UNSERVED … deficit-too-large", as designed in the round-7 rehearsal; it was served as soon as the mark came back.) |
| **W — buffer withdrawn (op 25)** (`scripts/lean-r7-cross-liq-devnet.sh MODE=winddown`) | mode 0 on the victim with an empty buffer → **the BTC market is WINDDOWN in that liquidation** → Op 13 of the cross's BTC leg and of the LP's in the LONG form (the ETH sibling refreshed first, its market trailing) → ResolveMarket → ClaimResolved: the LP's $216.430693 of pending gain paid $216.046325 (the bad debt of $0.384369 is the haircut). ETH untouched and ACTIVE; conservation 307 of 307. One planned transaction failed in simulation and was not sent: an Op 13 for the victim's leg, which the mode-0 liquidation had already closed (`125 legNotFound`) — a stale line in the liquidator's wind-down plan, not a program difference. |

Not run on the round-7 layout: D3 itself (a covered bankruptcy of more than 99.9 % of a side) and the same-side
guard. Both need the dust-sized or whale-sized states of section 6, where they were run on single-leg portfolios.

### 5d. A fresh deployment on the new code

`scripts/lean-42efdfa-devnet.sh fresh` (`V2_REV=42efdfa`, the round-7 runbook end to end on new ids, manifest
`manifest-v2-devnet.json`): **35 ok, 0 failed** — InitDex, CreateMarket + InitAdapter + InitPool, InitReward under
the stricter token-account rules, InitOracleAmm, the 14 opening fills of the cross at 19x, the takeover portfolio.
The same with `V2_REV=55c7815` (`manifest-v2-devnet-55c7815.json`, percolator `EqNUBEsi…`): **35 ok, 0 failed** — InitReward
under the 55c7815 rules accepts our layout (burnMode 1, wSOL: no freeze authority, plain SPL token).

## 6. Issues #42, #45, #46 on devnet, before and after

`scripts/_lean-42efdfa-issues-devnet.ts <rev> <scenario>`: ONE core per revision on its own id (8dc1bbe
`DVbqcGrc…`, 42efdfa `HLaVUFH3…`, 55c7815 `6DnuKEVt…`), markets whose oracle authority is the funder key, every step a
landed transaction (`issues/issues-<rev>.json` has every signature; `issues/run-*.log`). The witnesses of the issues
write collateral into account bytes; here it is deposited through the SPL vault.

| scenario | live core (08abab6 ELF) | 42efdfa (= b81cc58) | 55c7815 |
|---|---|---|---|
| **control**: unreduced $1 market, funding 1 µUSD per unit on a 9,999,999 short | 10 µUSD per update | 10 | 10 |
| **#45** (c2 witness: Alice long 999,999,999 + Carol long 1; nine −2 % moves; Alice liquidated, the $20 buffer pays $16.249) | short side left at oi 1 / raw 1e9, **adl 1**, market ACTIVE. Bob opens short 9,999,999 at exactly IM; the first zero-move funding update charges him **$1.000000 (100,000×)**; the next refresh is `107`; liquidated, **the buffer pays $1.749373** | Alice's liquidation → **WINDDOWN** (only her leg closed; shorts keep oi 1e9 = raw). Bob's open: `101 invalidStatus`. The state does not exist | as 42efdfa: WINDDOWN, `101` |
| **#42** (Carol long 2 → short side oi 2 / raw 1,000,000,001, stored adl 1, true 1.999999998) | Bob opens short 10,000,000 with **$0.625314 where $1.250627 is due (50.0 %)**: accepted, IM stored 625,314. Four +2 % moves, liquidated: **bad debt $1.374687 from the buffer** | WINDDOWN at Alice's liquidation; Bob's open `101` | as 42efdfa |
| **#46** (c1 witness: $100,000 market, whale long 999,999,999 + Eve long 1; seven −2 % moves; whale liquidated; Alice opens long 9,999,999 with $500,000; Eve's $0.10 liquidated) | after Eve: **oi 0 / 0 on an ACTIVE market**, Alice's healthy leg has effective quantity 0; ClearDeadLeg of Alice and of Bob by a stranger: OK | whale's liquidation → WINDDOWN; Alice's open `101`; Eve's Liquidate `101` (a wound-down leg is closed by Op 13 at the frozen mark) | as 42efdfa |
| **floor** (1000 : 1, the deepest ADL that stays ACTIVE: short side oi 1,000,001 / raw 1,000,000,001, adl 1,000,000) | Bob's IM stored 1,250,626 (understated by 1); funding 11 µUSD per update (10 honest + 1 of ceiling) | IM stored **1,250,632** (exact + 5 of dust margin + rounding); funding 11 | as 42efdfa: 1,250,632; 11 |
| **g3** — dust variant of #46: 1000 : 1 ADL leaving oi 1 / raw 1000, then a 1-unit short on the reduced side goes bankrupt by 1 µUSD; its cut `ceil(1 × 1 / 1000) = 1` is all the OI | **oi 0 / 0 on an ACTIVE market**, Carol's and Sam's legs cleared by a stranger | **the same wipe** (oi 0 / 0, ACTIVE, both legs cleared) | Sue's liquidation → **WINDDOWN**; oi stays 1 / 1, short raw 1000 → 999: only her leg is closed. (Op 13 then closes Carol and Sam at the frozen mark, as in any wind-down) |

So: **#42 and #46 as filed are fixed by 42efdfa by making their state unreachable** (D3), and D1 makes the margin
exact on every reduced side that can still exist (`adl ≥ 1e6`). **#45's ceiling is still there** — the loser's K
debit is still `ceil(oi × dK / raw)` — but with `adl ≥ 1e6` it is bounded by one K unit per update, i.e. at most
`rawB / 1e10` micro-USD: +1 µUSD on a $10 position at the floor (measured: 11 instead of 10), covered by the new dust
margin; the 100,000× case needs the adl-1 state. The price-and-funding netting halves the number of ceilings per
update. **The dust variant (g3) is fixed only by 55c7815.**

Conservation (`V == SPL == C + I + R + F + B`) held on every bed at the end of every run.

## 7. c1edaff: the OracleAmm matcher change

`Percolator/OracleAmmMatcher.lean` +13 −2 against 55c7815; no ctx field, size, opcode or error number changes (the
1,712 B ctx and its 16 slots are read at the same offsets; no `AErr` is added).

| | 08abab6 … 55c7815 | c1edaff |
|---|---|---|
| **C-3** REDUCING fill (the taker shrinks the AMM's inventory: every liquidator unload, every close against the AMM) while the market has an ADL haircut (the core passes `isRamping` bit 2) | inventory-skew rebate `min(maxSkew, inv × maxSkew / maxInv)` as always | **skew = 0**: the taker pays the full `reduceSpread` |
| the same without an ADL haircut; every INCREASING fill | | unchanged |
| **F-05** InitOracleAmm | `lastFeedPrice` 0 | seeded from the market's mark |
| a slot BEFORE its first authenticated fill (`lastQuoteSlot == 0`) | a quote with `lastFeedPrice > 0` takes the vol jump from it; nothing is stored without a fill | a quote that is not an authenticated fill takes no vol jump and stores only `lastFeedPrice`; the first real fill is measured against the quote before it |
| a slot that has had a fill | | unchanged |

For the live ctx `BS2XRpCH…` (read from mainnet, `proof/mainnet-readonly.txt`): both slots have had fills
(`lastQuoteSlot` 479,219,680 / 479,219,778), so the first-fill rules never apply to it; **it keeps quoting exactly as
today**. Its `maxSkewBps` is **1** and `reduceSpreadBps` 3: under an ADL haircut a reducing fill gets at most 1 bp
worse for the taker (3 bps of spread instead of 2–3). The liquidator unloads with a limit of mark ∓ 100 bps and the
canary / cross close with their own limits: nothing of ours is priced out by 1 bp. With no ADL haircut on any live
market today, **no fill changes price at the switch**. (The older ctxs `5ckgRVcL…`, `4WkxizaA…`, `FgGaMqX2…` have
slots without a fill; their LPs hold nothing.) `EwmaOracle` is not deployed by us: the live markets are fed by
`oracle_adapter` from Pyth (8 adapter cfgs, all `feedType` 1).

Client: `V2_REV_CAPS.ammAdlNoSkew`; `oracleAmmQuote({ adlNoSkew: true, adlActive: true })` prices a reducing fill
without the rebate (the default stays the live rule). The liquidator does not need it: it sends limit orders, it does
not predict the AMM's price. No unit test was added for this one flag.

Devnet, on the mirror upgraded 55c7815 → c1edaff in place (only the matcher differs: `589y8SPs…`, slot 531184995;
`inplace/logs/40-`), keepers running:

| | result |
|---|---|
| **liquidator unloads on an ADL-reduced market** (bed X: BTC short side oi < raw since the covered bankruptcy of 5c; ctx created by the OLD matcher). BTC walked to −8 % and back with the production liquidator | 2 takeover slices of the cross, **5 unload fills into the AMM — reducing fills under an ADL haircut, the case C-3 changes — 0 failed**, 101 refreshes, the LP's short 48,802 → 5,607; conservation 1,739 of 1,739 snapshots (`bed-X/10-`, `11-`, `liquidator-bed-4-c1edaff.txt`) |
| **a ctx created by the new matcher** (bed Y: InitOracleAmm with the mark seed, then the 14 opening fills of the cross — the first-fill path — then the liquidation drive) | setup ok (ctx, 14 opening fills: long 66,656 BTC + short 2,249,145 ETH); drive: **7 takeover slices, 14 unload fills, 0 failed liquidations / fills / refreshes (66)**, bad debt $0, buffers intact, conservation 557 of 557 (`bed-Y/`). Two `FAILED (simulation) RECYCLE` lines there are the fee recycling of two liquidators sharing one devnet key and one fee account (the mirror's and the bed's ran at once): SPL `insufficient funds`, nothing to do with the programs |

Not rehearsed for c1edaff separately: the rollback of the matcher (the same mechanism as 5a) and a Pyth-fed AMM fill
after the switch on the mirror (the beds use the same matcher program and the same Dex).

## Recommended mainnet action

**In-place upgrade of the five live programs to c1edaff (four of them = the 55c7815 ELFs); not 42efdfa / b81cc58.** Reasons: the wire ABI is unchanged,
no live account is read differently today, the rehearsal including the rollback is clean, 55c7815 closes the g3 wipe
that 42efdfa leaves, its two extra changes do not touch an initialized reward cfg or an unreduced market, and the
c1edaff matcher quotes the live ctx as before (1 bp less rebate on reducing fills, only under an ADL haircut).

This is not an ABI break, but it replaces the code under funded live markets and upstream pins no hash for it, so it
is the owner's call. If yes:

0. Look at upstream's head first: it moved six times while this was written. A commit that touches
   `Percolator/Core/*`, `Layout.lean` or one of the four modules, or moves the lean-svm pin, needs its ELFs compared
   with the five hashes above (84f5c80 passed that check with identical ELFs; c1edaff moved the matcher).
1. Build check: the ELFs in `/home/ubuntu/build-tree/c1edaff/b37b7af/percolator-lean/build` against the hashes above
   (they are in `V2_CODE_BY_REV["c1edaff"]`; `scripts/_lean-42efdfa-devnet.ts set` refuses any other file).
2. `scripts/_lean-42efdfa-mainnet-readonly.ts` again immediately before: stop if any side shows `REDUCED` (then the
   margins of its legs change at the switch and want a look first) or any adapter is hybrid.
3. `solana program extend FZvzefaX… 10240` (reward module; ~0.071 SOL). The other four fit.
4. Deploy in this order, a few slots apart, keepers running: matcher, adapter, reward, insurance, core (the ONE order
   rehearsed, three times; in the 15–20 s between switches the keepers' cranks and refreshes went through — no
   trade, liquidation or module call was sent inside a mixed window). Each needs a transient
   buffer (core ~0.61 SOL, refunded). Expect one failed keeper transaction per switch.
5. Verify the five on-chain hashes; rewrite the manifest's `commit` and `programs.*.sha256` / `len`; restart the
   liquidator (it reads the core's arithmetic at start) and the keepers; run the round-7 smoke.
6. Rollback, if ever: the live ELFs back in the reverse order; check each program's code space first (the core's
   may have been cut to 86,944 B).

Open points that are not blockers: upstream's `PROOFS.md` ELF table is stale (worth asking for a refresh before
pinning); #45's per-update ceiling remains by design; after the upgrade a >99.9 % wipe ends a market — with one
position holding ~97 % of a side that is one more reason to keep the canary (or any second position ≥ 0.1 %) open.

## Files

- `scripts/lean-42efdfa-devnet.sh` — `mirror`, `bed`, `canary`, `start` / `stop`, `liq-bed`, `inplace <phase>`, `fresh`, `issues`
- `scripts/_lean-42efdfa-devnet.ts` — `programs`, `snapshot`, `diff`, `set <rev> <program|all>`, `money`
- `scripts/_lean-42efdfa-issues-devnet.ts` — the issue scenarios; `scripts/_lean-42efdfa-mainnet-readonly.ts` — the mainnet read
- `inplace/` (mirror manifest, snapshots, `upgrades.json`, `money-*.json`, logs, keeper logs, `bed/`, `bed-V/`, `bed-W/`, `bed-X/`, `bed-Y/`),
  `issues/`, `proof/`, `manifest-v2-devnet.json`, `logs/`
