# percolator-lean 2e5f160 (= 220c05d) — Grok F3 / F7 in `oracle_adapter` and `reward_module`: build, live-account check, in-place rehearsal (devnet, 2026-12-09)

Mainnet runs the c1edaff ELFs (round 7, `lean-mainnet-v4.json`). Upstream `2e5f160` changes two of the five deployed
programs. Nothing here was sent to mainnet; the one mainnet item is a read of accounts (`proof/mainnet-readonly.*`).

## Verdict

| | |
|---|---|
| ELFs | `oracle_adapter.so` and `reward_module.so` are new; `percolator.so`, `insurance_module.so`, `oracle_amm_matcher.so` are byte-identical to c1edaff. `220c05d` (lean-svm pin `4effbd6` → `9d624a2`, proofs and docs only) compiles the same five ELFs as 2e5f160, so **2e5f160 stays the candidate**. |
| wire ABI | unchanged: no layout, size, opcode, account list, instruction data or error number moves. |
| live accounts | **safe.** F3 is checked in InitAdapter only; all 8 live adapter cfgs store `maxFeedAge` 60 s anyway. F7 cannot fire: the largest live `ceil(Q·r/1e6)` is 4,813,302 against a bound of 2^62 − 1 (9.6e11 times higher). |
| devnet | both programs switched in place on the round-7 mirror with the production keepers and liquidator running, and rolled back: 0 failed pushes, 0 failed liquidator ticks, three reward epochs (two straddling a switch) paid exactly the client's arithmetic, conservation held in every sample. |
| client | `V2Rev` `"2e5f160"` with the pinned hashes; `V2_REV_LATEST` stays `"08abab6"`. `test:unit` 360 pass, `typecheck` clean. |
| mainnet | two `solana program deploy` calls, no `extend`. Needs the owner's go. |

## 1. Build

`/home/ubuntu/build-tree/2e5f160/` (`elf-only.sh`, `elf-only.log`, `elf.sha256`): a clone at 2e5f160 with the lean-svm
revision its `lake-manifest.json` pins (`4effbd632ec62cd2daa66b7f37abbe3a1ecab35d`), the same lake targets and
`lean-svm build … --certify` lines as `scripts/build-and-test.sh`. ELF-only: no proofs, no LiteSVM suites, no
`cargo test`. All five compile CERTIFIED (lower / opt / refinement). `/home/ubuntu/build-tree/220c05d/` is the same for
220c05d with its pin `9d624a28b0ecfdf946711013b942723acfaaee23`.

| ELF | c1edaff (mainnet) | 2e5f160 = 220c05d |
|---|---|---|
| `percolator.so` | 86,944 B `723105606b8e60285ef1186a20ac4f02583e14515cb58e329aac29d2a3bdc650` | identical |
| `oracle_adapter.so` | 22,224 B `2b94c0adf61de778e4ed596f401df5a9d114329bdf39da2dac293a87ae32d5a0` | **22,240 B `7efbdbb49b3b5ab191c7b6021468124e26656bd371c91d76ca7211981b93fdbf`** |
| `reward_module.so` | 24,040 B `f30c0f6695b210072bee05fcb94ff51664050398f6318da6f2df913c403e9608` | **23,752 B `c43da364ec6a78144d2327883983e2b5ab6a455e91036197d10ea6ac233dabfe`** |
| `insurance_module.so` | 16,264 B `59514756634c1b57434ef37ad046a23384f8551620fab38274538d8ebc533667` | identical |
| `oracle_amm_matcher.so` | 25,912 B `f162e6926b2292fb54dfb71eb0fefe31c7d2f413ff7f4d74b4ab65ad7ab3156f` | identical |

The pin moved twice (b37b7af → 4effbd6 → 9d624a2) and the three untouched programs still reproduce byte for byte, so
the two new hashes come from the source change, not from the compiler. Upstream publishes no hash for these ELFs.

## 2. Source diff c1edaff → 2e5f160

Outside `Percolator/Verify/` four program sources change: `OracleAdapter.lean` (+4 −1), `RewardModule.lean` (+8 −10),
`LimitMatcher.lean` and `PercolatorVault.lean` (not deployed by us). `Layout.lean`, `Core/*`, `InsuranceModule.lean`,
`OracleAmmMatcher.lean`: no diff. 2e5f160 → 220c05d: `lakefile.toml`, `lake-manifest.json`, two docs, proofs.

**F3, `OracleAdapter.lean`.** A new constant `MAX_ORACLE_STALENESS = 9000` and one more conjunct in
`handleInitAdapter`: `maxFeedAge >= 1 && maxFeedAge <= MAX_ORACLE_STALENESS && …`, else `PErr.invalidParams` (103).
That is the whole diff. `maxFeedAge` is written once, at init (`:616`), and read by the crank (`:748`); no instruction
rewrites it. Crank, the funding computation and the CPI to the core are untouched.

**F7, `RewardModule.lean`.** Only `computeVirtBidsU64` changes, and its only caller is `handleStartEpoch` (`:768`).
Before: `min(2^62 − 1, ceil(Q·r/1e6))`. Now: the same ceiling, and `PErr.invalidParams` (103) if it exceeds 2^62 − 1.
For every pot below the bound the stored `virtBids` is the same number. SubmitBid, SettleEpoch (including the next
reserve rate), ClaimQuote and InitReward have no diff.

## 3. The live accounts (mainnet, read-only, slot 479,458,839)

`scripts/_lean-2e5f160-mainnet-readonly.ts` → `proof/mainnet-readonly.{txt,json}`: every account the adapter and the
reward module own, not only the manifest's. 0 problems.

**F3.** The adapter owns 8 accounts, all 312 B Pyth cfgs, none hybrid. Every one stores `maxFeedAge` **60** (seconds;
parser and the raw u64 at offset 104 agree), 150 times under the new cap. A live cfg above the cap would have kept
cranking as well, since the crank does not re-check; it only could not be re-created with the same parameter.
`scripts/lean-v2-deploy.ts` passes 60 to InitAdapter, so new deployments are unaffected.

**F7.** The module owns 54 accounts, 8 of them reward cfgs, quote mint USDC (6 decimals). No epoch is open
(`activeQuote` 0 everywhere).

| cfg | market | reserveRateE6 | pot (rollover + rewardAccrued) | `ceil(Q·r/1e6)` | largest pot accepted at this rate |
|---|---|---|---|---|---|
| `7aHE7qbn…` (BTC, live) | Active | 3,527,696 | $1.364432 | 4,813,302 | 1.3e18 atoms |
| `AEpFw6jG…` (ETH, live) | Active | 119,228 | $1.363658 | 162,587 | any u64 |
| `E6CvPaWt…`, `GBGDHnGX…` (retired round-7 markets) | Active | 3,527,696 / 119,228 | $0.555764 / $0.555800 | 1,960,567 / 66,267 | as above |
| four older cfgs (resolved markets) | Resolved | 4,000 | $0.047 – $0.059 | 188 – 235 | any u64 |

The rate can at most double per healthy epoch, up to `MAX_RATE_E6` = 1e12. Even there StartEpoch only fails for a pot
above **4,611,686,018,427 atoms = $4.61 million**; each of our markets holds about $1,400 in total. At any rate up to
249,999 no u64 pot is rejected at all. So StartEpoch cannot fail on a live cfg, now or after any sequence of epochs.

What the change would mean if it ever fired: the pot cannot be auctioned and, because the rate only moves in
SettleEpoch, that cfg would stay stuck. The old code auctioned such a pot against a saturated reserve instead.

## 4. Client

- `src/lean/abi.ts`: `V2Rev` / `V2_REVS` gain `"2e5f160"` with its pinned ELFs in `V2_CODE_BY_REV` (three of them the
  c1edaff entries); `V2_REV_CAPS` gains `adapterFeedAgeCap` and `rewardVirtBidsReject` (true only at 2e5f160);
  `manifestV2Rev` knows `2e5f160` and maps `220c05d` to it. `V2_REV_LATEST` stays `"08abab6"`.
- `src/lean/reward-module.ts`: `rewardVirtBidsRejected(pot, rate)`. `rewardVirtBids` keeps saturating (equal below
  the bound). The bidder was not changed: it cannot meet a rejected pot.
- `scripts/lean-v2-deploy.ts`, `scripts/_lean-42efdfa-devnet.ts`: build path for `V2_REV=2e5f160`.
- `tests/lean/v2-42efdfa.test.ts`: the revision table, the two caps, the F7 boundary.

## 5. Devnet: in-place upgrade and rollback

`scripts/lean-2e5f160-devnet.sh` on the round-7 mirror of `lean-devnet/42efdfa` (`inplace/manifest-mirror.json`,
percolator `9kDsKCn9…`, all five programs at c1edaff before and after). Production keepers
(`lean-r5-keepers-start.sh`) and liquidator (`lean-r5-liquidator-start.sh`) ran from before the first step until
after the last. Output of every step: `logs/NN-*.txt`; keeper logs: `keepers/`.

| step | result |
|---|---|
| keepers on, c1edaff (`02-`) | the marks were 33,000 / 46,000 slots stale; the keepers ramped them back in about two minutes. 150 s watch: both marks advancing, 37 of 37 conservation samples |
| reward pots (`03-`, `04-`) | bilateral OPEN + CLOSE of $5,000 between two new portfolios per market: $2.00 of trade fees each, open interest back where it was |
| F3 probe on c1edaff (`06-`, simulated) | InitAdapter with `maxFeedAge` 60 / 9000 / 9001 / 1,000,000: all accepted |
| BTC epoch #2 opened on c1edaff (`07-`): StartEpoch + SubmitBid in one transaction `5AMyzv9t…` | pot $2.091721, `virtBids` 4,183,442 = client |
| **adapter → 2e5f160** (`09-`) slot 531237161, **reward → 2e5f160** (`10-`) slot 531237203, keepers running | on-chain sha256 == the 2e5f160 build for both |
| BTC epoch #2 settled and claimed on 2e5f160 (`11-`): `4tH6XWz2…`, `2eRT64Wh…` | quotePaid and payout $1.045860 = client, rate 2,000,000 → 2,000,000 = client |
| F3 probe on 2e5f160 (`12-`, simulated) | 60 and 9000 accepted; 9001 and 1,000,000 → `103 invalidParams` |
| ETH epoch #2, whole cycle on 2e5f160, cfg created by the old code (`13-`, `14-`): `4R2ttzPs…`, `4a6ArTMi…`, `5a9RdZMM…` | pot $2.091745, `virtBids` 4,183,490, paid $1.045872, all = client |
| watch across the switch (`08-`, 200 s) and after it (`17-`, 120 s) | BTC 17 / ETH 18 oracle updates across, 11 / 11 after; mark never older than 88 slots; funding indices moving; conservation 49 of 49 and 30 of 30 |
| snapshot diff (`16-`) | no account changed size or owner, none gone; all 12 adapter cfgs byte-identical |
| BTC epoch #3 opened on 2e5f160 (`18-`) `5PM85oKE…`, then **rollback: reward → c1edaff** slot 531238085, **adapter → c1edaff** slot 531238129 (`20-`, `21-`) | sha256 == the c1edaff build for both |
| BTC epoch #3 settled and claimed on c1edaff (`22-`): `yTSUiCp6…`, `nUKtRc2T…` | paid $0.522930 = client |
| watch across the rollback (`19-`, 180 s); F3 probe (`23-`); end snapshot (`24-`, `25-`) | 13 / 12 oracle updates, conservation 44 of 44; 9001 accepted again; nothing resized, nothing gone |

Keepers over the whole run (`keepers/*.out`, final lines): BTC 81 pushes (53 with a Pyth post, 28 crank-only),
ETH 118 (57 / 61), **0 failed**; the markets' funding indices kept moving in every watch window. Liquidator: 284 ticks,
166 refresh transactions, **0 failed**. No position was at risk during the run, so no liquidation happened.

The mirror's programs are back at c1edaff and its keepers are stopped, as found. What the run left behind: epoch
ids BTC #3 / ETH #2, pots $0.52 / $1.05, five epoch accounts and four empty fee-trade portfolios.

Not run:
- StartEpoch under 2e5f160 at a rate of 1e6 or less. Both mirror cfgs sit at 2,000,000 (the branch with the extra
  pre-check); live ETH (119,228) and the four resolved cfgs take the other branch, which is the unchanged
  `mulDiv64Ceil` followed by the bound check, by reading the source.
- A keeper or liquidator restart while the two programs run 2e5f160.
- The F7 rejection itself. It needs a pot above $4.61 million at the maximum rate; only the unchanged side of the
  boundary ran on chain. The boundary is unit-tested against the Lean formula.
- A liquidation after the switch (the core and the matcher are the same ELFs as before).
- The full `build-and-test.sh` (proofs, LiteSVM suites) for 2e5f160 / 220c05d.

Devnet behaviour to know about: the program-data account ended at exactly the size of the deployed ELF, so the
upgrade of the adapter (22,224 → 22,240 B) and the rollback of the reward module (23,752 → 24,040 B) each needed
`solana program extend` first (the script does it). Mainnet kept its code space at the round-7 upgrade.

## 6. Mainnet steps, if approved

Two programs: `oracle_adapter` `DDBZLhYyyxXsPGnTZXk8ncvY5ePk2zRXb9NpzdWSYMuU` and `reward_module`
`FZvzefaXuLqXgZnWABdshXudXosZi1W8T4U1AEnmDRXV`. Upgrade authority `A3Mu2nQd…` for both.

**No ExtendProgram**: read from chain, the adapter has 30,288 B of code space for a 22,240 B ELF and the reward
module 33,800 B for 23,752 B.

0. Look at upstream's head again. A commit that touches `OracleAdapter.lean`, `RewardModule.lean`, `Layout.lean`,
   `Core/*` or the lean-svm pin needs its ELFs compared with the table above (220c05d, upstream main when this was written, passed).
1. `sha256sum /home/ubuntu/build-tree/2e5f160/percolator-lean/build/{oracle_adapter,reward_module}.so` against the
   table (also pinned in `V2_CODE_BY_REV["2e5f160"]`).
2. `npx tsx scripts/_lean-2e5f160-mainnet-readonly.ts`: stop on any problem, on a program that is not c1edaff, or on
   an open reward epoch you do not want to straddle (a straddled epoch settled correctly on devnet in both
   directions).
3. Keepers running, the order rehearsed: `solana program deploy <oracle_adapter.so> --program-id DDBZ… --upgrade-authority <key>`,
   then the same for `reward_module.so` and `FZvz…`. Each uses a transient buffer (about 0.16 SOL, refunded). A
   crank that lands in the deploy slot can fail once; none did on devnet.
4. Verify both on-chain hashes; in `lean-mainnet-v4.json` rewrite `programs.oracle_adapter` /
   `programs.reward_module` `sha256` + `len`. **Rewrite `commit` to `2e5f160` only once the client commit of this
   branch is on the checkout the production keepers run from** — a client that does not know the revision reads an
   unknown `commit` as `06b4f17` (`manifestV2Rev`), and the Pyth keeper falls back to the manifest when the adapter's
   code hash matches no pinned build (`detectV2Rev`): its funding PREDICTION in the log would then be the 06b4f17
   one. Until then leave `commit` at `c1edaff`; the adapter rules a keeper uses are the same. Running keepers and the
   liquidator went through both switches without a restart; a restart under the new ELFs was not rehearsed.
5. Watch a few cranks and the next reward epoch.
6. Rollback: the c1edaff ELFs back, reward module first, then the adapter. Read each program's code space first
   (the reward module needs 24,040 B).

## Files

- `scripts/lean-2e5f160-devnet.sh` — `start` / `stop`, `set <rev> <program>`, `inplace <phase>`, `x <phase>`
- `scripts/_lean-2e5f160-devnet.ts` — `state`, `watch`, `f3`, `fees`, `reward-open`, `reward-settle`
- `scripts/_lean-2e5f160-mainnet-readonly.ts` — the mainnet read
- `proof/`, `logs/`, `keepers/`, `snap-*.json`, `state-*.json`, `watch-*.json`, `f3-*.json`, `reward-{BTC,ETH}.json`, `upgrades.json`
