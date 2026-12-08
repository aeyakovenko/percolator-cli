# percolator-lean 8dc1bbe — insurance_module #35 / #36: client port, in-place-upgrade rehearsal, fresh smoke (devnet, 2026-12-08)

`8dc1bbe` = `08abab6` (the live round 5) with a new `insurance_module`: late-deposit guards, a receipt signer on the
first deposit, and `cooldownSlots` bound into the pool PDA seeds. Nothing in this directory was sent to mainnet; the
one mainnet item is a read of accounts (`proof/mainnet-pools-readonly.json`).

## Verdict

| | |
|---|---|
| **in-place upgrade of the live module** | **NO. It strands every existing pool.** Rehearsed on a devnet mirror of the live layout: after upgrading only the insurance module to 8dc1bbe, every Withdraw that pays anything from a pool created by 08abab6 fails on chain, deposits into the same pool still succeed, and nothing can re-create the pool. Rolling the module back to the 08abab6 ELF restores every withdraw. |
| on mainnet that would be | **$1,111.46 of insurance** in the BTC and ETH funded pools, all of it on our two receipts ($555.729 each; no third-party receipt exists today), plus anything deposited afterwards. |
| client | ported next to 08abab6. Every default is still the 08abab6 behaviour (the live code); 8dc1bbe is selected per call / with `V2_REV=8dc1bbe`. `V2_REV_LATEST` stays `08abab6`. |
| 8dc1bbe on a fresh deployment | works as read from source: 46 checks ok, 0 failed. |
| recommendation | **leave the live module at 08abab6**; use 8dc1bbe only under NEW program ids (the next deployment). See "Recommendation". |

## Build

`/home/ubuntu/build-tree/8dc1bbe/0bf0352`: the tarball of 8dc1bbe, built fresh with the lean-svm revision its
`lakefile.toml` / `lake-manifest.json` pin (`0bf0352`, the same pin as 08abab6), `scripts/build-and-test.sh` as
shipped, no source modified. Exit 0: the 17 LiteSVM suites pass, `cargo test` 61 passed.

`git diff c53c6f8 8dc1bbe -- Percolator/` outside `Percolator/Verify/` (proofs) is one file,
`Percolator/InsuranceModule.lean`. Our build against the 08abab6 build and against the ELF table of `PROOFS.md` at
8dc1bbe:

| ELF | 08abab6 | 8dc1bbe | |
|---|---|---|---|
| `percolator.so` | 97,416 B `b5c6ff8b…7ad14f` | same | identical |
| `oracle_adapter.so` | 20,368 B `2f060ed9…21a9ef` | same | identical |
| `reward_module.so` | 23,560 B `7f067ab8…55a279c` | same | identical |
| `oracle_amm_matcher.so` | 25,656 B `1fb047e9…56f02f` | same | identical |
| **`insurance_module.so`** | 15,824 B `f9114dfcbe44acd451ae105ea9688d7fdd0b53f0252109cd6cff110d6a8071c2` | **16,256 B `013d3dac31acab3f83adebb193c05a2058e91ec89b1feccf7f848de933e0ff2c`** | **changed, +432 B** |
| `matcher.so`, `limit_matcher.so`, `ewma_oracle.so`, `percolator_vault.so`, `evil_matcher.so` | | same | identical |

All ten equal upstream's table. The four round-5 programs other than the module need no upgrade for 8dc1bbe.

## What changed in the module

| | 08abab6 | 8dc1bbe |
|---|---|---|
| pool address | `PDA(["ins_pool", market])` | `PDA(["ins_pool", market, cooldownSlots u64 LE])` — also at cooldown 0 (eight zero bytes are a seed) |
| InitPool | whoever calls first picks the cooldown (0..7 days) | the cooldown is in the address the market pins as `insuranceAuth`; any other cooldown is another address (506) |
| Withdraw's CPI into core op 9 | signed with `["ins_pool", market, bump]` | signed with `["ins_pool", market, pool.cooldownSlots, bump]` |
| Deposit into a fresh receipt (magic 0) | anybody, for any owner | the receipt account must sign (`MissingRequiredSignature`) |
| Deposit, market status | anything but TOMBSTONED | ACTIVE only (101 `invalidStatus`) |
| Deposit, outstanding front | no check | `insFronted <= floor((insurance + insFronted) * maxFrontBps / 10000)` (103 `invalidParams`) |

No account layout, size, opcode or error number changes. The pool still stores the bump of whatever derivation
created it, and the 8dc1bbe code has one derivation only — that is the whole upgrade problem.

## B. In-place upgrade: can old pools still take deposits and pay withdrawals?

**(a) Deposits: yes. (b) Withdraws: no — every payout fails, for every receipt holder.**

Rehearsal (`scripts/lean-8dc1bbe-devnet.sh mirror`, then `inplace pre | upgrade | post | rollback | after`;
evidence `inplace/rehearsal.json`, logs `logs/inplace-*.log`):

- Mirror: the five programs at 08abab6 on new devnet ids, a DEX, BTC and ETH markets in the mainnet layout
  (`maxFrontBps` 5000, pool cooldown 0, $555.73 of insurance on our receipt, $555.73 donate-only buffer), made by
  `lean-v2-deploy.ts` (`inplace/manifest-08abab6-mirror.json`). Insurance module
  `CeGF5mS62dXhFYzVAGmMWJXtn2EFkyC4mhJ3rcZ1LEUn`, percolator `w7pprGXvXraJKcAD1nEzGtijm9xE9nwK6f15CXcfz3k`.
- **pre** (module = 08abab6, 6 ok): both pools are the 2-seed PDAs. A second LP deposits $20 into a new receipt
  (`3ZwSheKy…mErsj8`) and withdraws $5 (`2JEDoAqA…NDgxZ71XMZdhWs`): the exit works.
- **upgrade**: ExtendProgram by 10,240 B (`3VRsNPkk…fniBwd`), then the 8dc1bbe ELF to the same id
  (`CAPpUR4arLZM1T4noSVJJMAGLS8nVG8e8sbQeXEijnTRpcMD2oLVA5WnSYF9qyKZPBbiZZMds1sgy83mymTSiKZ`, slot 530908739).
  On-chain code sha256 `013d3dac…` afterwards. The other four programs were not touched.
- **post** (module = 8dc1bbe, old pools; every transaction below LANDED, failures included, sent with
  `skipPreflight`):

| old BTC pool `35SeDCCk…2rgniF` / ETH pool `95BGcLt6…3eGqPW` | result | signature |
|---|---|---|
| Deposit $5, our existing receipt | **OK** | `2CFSDtmybbpAwcUXkwFZdM1VCCQFbQiwei551NLXzCcvJQs3Rk2XigrDmFT2vxP3G51WL8fCrR9d33tPW4WANqcU` |
| Deposit $5, second LP's existing receipt | **OK** | `vyEcHDcDUDeLqGar4DU5mzCiU4eMhrzSW3ymUcxgfBhxZBQsVzoE1MHBA4ng6AAt2ZFoBdffW4nfan7A1SbNLSo` |
| Deposit $5, fresh receipt that does not sign | fails `MissingRequiredSignature` (the new rule) | `3KkPi9tWVECCkiJSiBnExci5WaogBq3vFsYnob9brXCb7754BKbYxhz1WfXdJsU3u5CSwnb6awiJyWjvHxNmxKKo` |
| Deposit $5, fresh receipt that signs | **OK** | `oouM25nJ5tqHfqfuRwRaPv6cGCUqFFBbJsFEACGiB9LpmuG5WMLsV2hWmuWoBrsvVuTAb7j66BSrQFw6ghVNCYv` |
| **Withdraw, all our BTC shares** (560,729,000 = $560.729) | **FAILS** `ProgramFailedToComplete` | `3V7qzLd4Ak9SbHz7xC9KsEZZUB6sEe5pA9n5bLfpLKS3rnm1BonzxwvdsBZd23PAgwzBgidbiS9MUnkVW6UHGXuH` |
| Withdraw, 1,000,000 of our BTC shares | **FAILS** same | `3TiDm8kq4bjYkhRJjYDzcvKFkxuqnMKZwZhXizBwzCnwVKPD5RxKj2gvsfxsuq8K3P285HzEmun6mZFZApPZR4yk` |
| Withdraw, all of the second LP's BTC shares | **FAILS** same | `4Cc5NMtXbfvfLUDuijmFMikRqvgWUrrxcrYhr99QyhDeF5soUgVvRnG8SQNEb2cpXn4Trjbu6QJFhLPgU1Fr6TnN` |
| Withdraw, the shares deposited AFTER the upgrade | **FAILS** same | `2Ki4DJoBV1T6gf53VStxtXLwF1UpUhywvWpEQCkm7Q8UdqSiA6Uj8Xm1m66qnq9XfNze8H5zd4vSUWFcKL2gEdEj` |
| **Withdraw, all our ETH shares** (555,729,000) | **FAILS** `PrivilegeEscalation` | `62qLUkbaDS81BwxbiUgJmoe7ek4tLVMkxrAmXau4oetpbFSfv8yprZqvPwPh5SgqR9Qd5AMcSmLnLChyibXoeMDN` |
| Withdraw, 1,000,000 of our ETH shares | **FAILS** same | `57Aj18Ng18Hj623VLRQNWKoXzXgcVhPnVNDmxgc49AQRPD2J7tuydV5oTEgqRKfscuXwNhTApL5JATtjwGqqGHWP` |

  Two error names, one cause. The module signs the CPI with `["ins_pool", market, cooldown, stored bump]`; the
  stored bump belongs to the 2-seed derivation.
  - BTC pool: those bytes hash onto the curve, so the runtime cannot form a program address at all —
    `Could not create program address with signer seeds: Provided seeds do not result in a valid address`.
  - ETH pool: they give some other PDA (`25UyhVgU…EXMu9`), so the pool's signature is refused —
    `95BGcLt6…'s signer privilege escalated` / `Cross-program invocation with unauthorized signer or writable account`.

  Which of the two a pool gets is a coin flip of its key; `scripts/_lean-8dc1bbe-mainnet-pools-readonly.ts` computes
  it locally and matches both devnet pools. Nothing moved in any failed transaction (insurance, shares, token balance
  checked before and after).

  No way around it (simulations): Withdraw naming the 3-seed address as the pool → `IllegalOwner` (no such account);
  InitPool of a 3-seed pool for the old market → 506 `authMismatch` (the market's `insuranceAuth` is frozen at
  CreateMarket); InitPool again on the old address → `AccountAlreadyInitialized`; core `WithdrawInsurance` signed by
  our wallet → 102.

  Stranded at that point: BTC $585.73 on three receipts, ETH $555.73 on one. Conservation held
  (`V == SPL == C + I + R + F + B`, V = $2,252.92).
- **rollback**: the 08abab6 ELF back onto the same id (`z8TPwGGs7yjXFB9PGhPf2BdLY4UnWbjKxkxtqB6t767zZWDVqGNLuZRMQttkg7JuaJQNMbzcLZ3wPE8H4w6ekG1`).
- **after** (module = 08abab6 again): every receipt withdraws in full, including the shares bought during the 8dc1bbe
  window — ours BTC $560.729 (`3K1opq7S…o1xoxRu`), second LP $20 and $5 (`3kUV6Ui9…8AqkwQ`, `2gcVUDVf…Z78JT2`), ours ETH
  $555.729 (`3WHZ2RPY…Ju3oJ8`). Pools end at the 1,000 dead shares, conservation holds.

One exception, read from the source and not exercised: Withdraw burns the shares BEFORE the CPI and skips the CPI
when the payout rounds to 0 (`if payout > 0`). On an old pool under 8dc1bbe a burn that small therefore succeeds and
destroys the shares for nothing; with insurance ≈ totalShares, as in the live pools, that is a burn of 0 or 1 share.
Every burn that pays anything fails as above.

So the stranding lasts exactly as long as the module runs 8dc1bbe, and undoing it needs the upgrade key. While it
lasts the pool is a one-way door: money goes in and cannot come out.

Two checks of the first runs were wrong and were corrected, with the first-run logs kept:
`logs/inplace-3-post.first-run.log` (the script expected only `PrivilegeEscalation`; the BTC pool fails with the
on-curve form, so 4 checks said FAIL on transactions that had failed as they should) and
`logs/inplace-5-after.first-run.log` (it expected the program-data account to stay extended; on devnet its code space
followed the ELF: 15,824 → 16,256 → 15,824 B). The withdraw probes of `post` were sent again in the second run; the
table shows the second run's signatures, the first run's are in its log. `rehearsal.json` lost the `after` payout
amounts on the re-run (they are in the first-run log and in the transactions).

## C. Fresh 8dc1bbe deployment

`scripts/lean-8dc1bbe-devnet.sh fresh` (`V2_REV=8dc1bbe V2_STOP_AFTER=markets`, manifest `manifest-v2-devnet.json`:
16 ok) then `smoke` (**46 ok, 0 failed**; `proof/smoke-8dc1bbe.json`, `logs/fresh-smoke.log`). Insurance module
`5pMHGGpmi3WS5KqcHbczvtbavLeTzthEx5KRKvFmt1TH`, percolator `HBwUa2TLFFZucpKutAGVPNhbeCR2rT86HRCUhP8YqSFg`.

| what | result | signature |
|---|---|---|
| deploy script: CreateMarket + adapter + **InitPool in one transaction**, pool = 3-seed PDA at cooldown 0; nothing at the 2-seed address | BTC pool `uYcvgZrM…aVGEPk`, ETH pool `6nocfe7n…XJLJzv3` | `5NafruLFMfAXVoJuBCzYzXjQ6mH3qFribokJRTHNQZuHnJghFuRoUbu2zUYoi3Gewn2dHroitWQqcvfdUTcPpViu`, `3yh5B7WF7oa6w3jGJApdbtBUEARbtKpVzUJZV2VUfWPfBAytxpW7Wnbxo3oznz8nk2cigt1TVhn6yLsZMR9emW8f` |
| deploy script: receipt created + first $555.73 deposit, **receipt among the signers** | ok | manifest `signatures["BTC.insurance"]`, `["ETH.insurance"]` |
| second LP, new receipt, signed deposit $20 | OK, shares = client prediction | `5TpDUhcZrER86kexyBKibz3JmdX5ESi8eSWw2pJZJ1LWE3CVDmKGsanpcfrfwxRfexY2ARK4fBqKyFWB4Xm3btgW` |
| pre-allocated empty receipt, deposit WITHOUT its signature | fails `MissingRequiredSignature` | `4e56jmRjFMEzUrifYVD7mS8YT5MHiA9xuaiwgCFDMKXPribSruk8fm1wERanARSAGjyibvgWt76676we5khUt32c` |
| same receipt, with its signature | OK | `4EGkXwqiskbXdyzA8h2gTZ1r11C1Zh7qDfsqW2P4eGRdHa5Y6sMLeU46uKMCKZDbDG6gtzQKiPi7XAKK7qwqKNGT` |
| later deposit into an initialized receipt, no receipt signature | OK | `2mPe3YD2yJuQQLL4bS6kyFffBRs66BcrPfJSH7uxws3o4N6LXc5nRfWRaA6LeEnaGeQ1uiTVdncMqzt39xo4wBa8` |
| **Withdraw** $100 of ours; second LP all ($23, $5) | OK, cash = `floor(burn x I / totalShares)` | `3r4VNVTXKiXYTnz3tc9E3iRhb6YNjzGPY4wB4BYTCcpQa2Tw8ziVw7jd7QBuARYDpoJL6T8UbXyq2J8MkTr37S95`, `5wkW6Gs4…3V4LD`, `wTSto1dx…EYJBug` |
| **different cooldown = different pool.** Market CD pins the cooldown-160 pool `5uWQ7CPT…AHoUML`, created without its pool. A stranger's InitPool with the 7-day cooldown / with cooldown 0 / with the 2-seed address | 506 `authMismatch` each (simulated; three different addresses) | — |
| … with the pinned address but the 7-day cooldown in the data | `ProgramFailedToComplete` (simulated) | — |
| … with the pinned cooldown, sent by the stranger | OK, pool `cooldownSlots` 160 | `2EajtRxTynd9V5qWCHvE25LY7z7opu4gepbJj6gpS7DLrvKm4MY8Ca8TzQAKE5zyaCH45Gu1K9xEyKZHJGMVZCP6` |
| CD: Withdraw right after the deposit | fails 505 `cooldownActive` | `3wjauxwYVWoUGNxfgWpReQBd7GMrgmy9JAqCbTCyosefLqmDWvuFDxsbHXwy395qvujcAkkqJMuP25GF2891rX9M` |
| CD: Withdraw after the cooldown (the CPI signs with cooldown 160 in the seeds) | OK, $4.999 | `2fAWa1ppbviuKbgTrLphPQ5gnKsH5mwirhb3faMGrA5pupWcCyEFSWqoy5KTXY4Fvkqk9BzwJQtNtXXX9p8X39tC` |
| **late-deposit guard, front.** Market FRT (`maxFrontBps` 2000, LPs $12 + $8): winner refreshed first → fronted $3 of NAV $20 (cap $4) | deposit OK inside the cap | `2x58eTEe…Gtj4UW` (front), `2t8gFaTw…T4KgGc` (deposit) |
| FRT: an LP withdraws $6.857 of cash while fronted → insurance $11.142858, fronted $3 > cap `floor(14.142858 x 0.2)` = $2.828571. Deposit into an existing receipt | **fails 103**, as the client predicted | `45xxexnkNLCiZSFg3h8E1TXHznaPsdMx6V8KAeSh7p3PNw9As2YtoCpKjk6NHGxBaNyDKZyUBoAJJTB5MkysjCJm` |
| FRT: a new depositor (fresh signed receipt) | **fails 103** | `5wpVB93DXiCK4Tr3zxRXUjpLz85HZcVmFatagnwKDuwQvr7bWm7AiQxcDzuu9QvMJ36bMNMgTv4qfGmoBhrp4xhn` |
| FRT: the loser repays the front, deposit again | OK | `UNLrzvPY…VFYECvF5` (repay), `kHBnU3o4…Waqvow` (deposit) |
| **late-deposit guard, status.** Market RS, oracle stale but still ACTIVE: deposit | OK | `3Nh7r7YhZ95UneYXa46EKN7upNAUdRYPUEwnXXifmvXUCUd8fCNMTdMt3hYwhXivFQLUi16pA933H4HENVJBM4D4` |
| RS after StartWindDown (WINDDOWN): deposit | **fails 101** | `dBqfJTRCfKTbAKR5DyCkgTxEgJ96oLKtb9GWYNWdDnswVpHYQgXXU8ZhgZtr3K1XjPHv9JU1R39AZRQN7wwoBru` |
| RS after ResolveMarket (RESOLVED): deposit | **fails 101** | `3PZUrQeduS4JzVWT9KYavgr4iRWFwDhpVC4zwiJWeiEUvYY6eCYHWba7Wa7V6y1DdXx2TcsE2VvwL6GfVucmwZik` |
| RS RESOLVED: withdraw all | OK, $5.999 — the exit stays open | `35fc5cedL54wXYsP6QWXemncM2aQXsuzoytTFh9NgbhBxH4SKa1SVLYmvtmsAudSUyeZTvLbTcEMywtdqabWAoDg` |
| conservation after BTC, after FRT, at the end; every pool: receipts + 1,000 dead shares = totalShares | holds (`V == SPL == C + I + R + F + B`, V = $2,164.064858 at the end) | — |

Not run: the rest of the deployment (steps 4..7 of `lean-v2-deploy.ts`: AMM, LP, liquidator) and the full v2 smoke —
those programs are the 08abab6 ELFs, already covered in `lean-devnet/08abab6/`. `scripts/_lean-v2-smoke-devnet.ts`
still derives 2-seed pools and is not ported; it does not run against an 8dc1bbe module.

## A. Client

- `src/lean/abi.ts`: `V2Rev` gains `"8dc1bbe"`; `V2_CODE_BY_REV["8dc1bbe"]` (the four old ELFs + the new module);
  `V2_REV_CAPS` gains `insPoolSeedsCooldown`, `insReceiptSigner`, `insLateDepositGuard` (true only for 8dc1bbe);
  `manifestV2Rev` knows the commit; `insModuleRevOfCode(sha256)` maps a module ELF to its rules.
  **`V2_REV_LATEST` stays `"08abab6"`**: the default of the deploy script and of every keeper is the live code.
- `src/lean/insurance-module.ts`: `deriveInsPool(module, market, cooldownSlots?)` (third argument = 3-seed address);
  `insInitPool({ poolSeeds: "cooldown" })`; `insDeposit` / `insWithdraw({ poolCooldownSlots })`;
  `insDeposit({ receiptSigner: true })`; `insPoolSeedsOf`, `insPoolPayable`, `insLateDepositProblem`. The seed scheme
  (a property of the pool) and the receipt signer (a property of the module code) are separate arguments — the
  rehearsal needs an old pool under new code.
- `src/lean/pyth.ts`, `pyth-keeper.ts`: the adapter funding rule is read from `V2_REV_CAPS` instead of comparing the
  revision to the literal `"08abab6"` (an adapter reported as 8dc1bbe is the same ELF and now predicts the same funding).
- `scripts/_r4-eth-lib.ts` `detectV2Rev`: names the earliest revision that has the deployed ELF, so the live adapter /
  core / matcher are still reported as 08abab6.
- `scripts/lean-v2-deploy.ts`: `V2_REV=8dc1bbe` builds from `/home/ubuntu/build-tree/8dc1bbe/0bf0352`, pins the
  3-seed pool as `insuranceAuth`, and marks the receipt as signer of the first deposit.
- Tests: `tests/lean/v2-8dc1bbe.test.ts` (5 tests: revision table, rules, seed derivation, builders incl. the signer
  flag, the guard). `npm run -s test:unit`: 328 pass, 0 fail. `npm run -s typecheck`: clean.

## Mainnet today (read-only, slot 479089968)

`proof/mainnet-pools-readonly.json`, from `scripts/_lean-8dc1bbe-mainnet-pools-readonly.ts` (account reads only):

- insurance module `8sBbYVTLMaxKKo4BRiWQGkeyVoVoZU5ynDkpFcre7qpB`: the 08abab6 ELF, code space 15,824 B (432 B short
  of the 8dc1bbe ELF), upgrade authority `A3Mu2nQd…XNMrCK`.
- BTC `4ENg346o…YttGaf` pool `RiAinCBC…KuC5C3` and ETH `DUM3uwrc…K528oiJ` pool `D756VWqc…Ghksye`: 2-seed PDAs, cooldown
  0, $555.73 of insurance each, nothing fronted, one receipt each, both ours (555,729,000 shares = $555.729).
  **No third-party receipt.** Under 8dc1bbe both would fail with `PrivilegeEscalation`.
- legacy BTC0 / ETH0 pools: 2-seed, $0.001 of dust each (the dead shares), our receipts hold 0 shares.

## Recommendation

**Leave the live insurance module at 08abab6. Do not upgrade it in place. Use 8dc1bbe only under new program ids.**

| option | what it costs | what you get |
|---|---|---|
| **1. leave the module at 08abab6** (recommended) | nothing | the live pools keep paying. What the fixes would have added is small here: the cooldown front-run (#36) only exists at InitPool, and all four pools exist (cooldown 0, immutable); our receipts are initialized; the missing late-deposit guard lets somebody deposit into a WINDDOWN market or under an over-cap front, at the full `I + F` price — by my reading of the share math that hurts the late depositor, not the receipts already there (not verified on chain). |
| 2. upgrade in place as is | **strands $1,111.46** (our two receipts) and whatever is deposited later; the pools keep accepting deposits that can never leave. ExtendProgram rent for the 432 B (0.003 SOL; 0.071 SOL if the 10,240 B minimum is kept) plus a transient ~0.114 SOL deploy buffer. | the new rules on pools nobody can exit. Reversible only with the upgrade key (roll back to 08abab6, shown on devnet). Not acceptable under "never strand funds". |
| 3. withdraw our two receipts first, then upgrade in place | two withdraw transactions; **the $1,111.46 leaves the BTC and ETH markets** — 2 of the 12 prize targets disappear and both markets run with $0.001 of insurance, so nothing can be fronted. It cannot be put back in a way that comes out again: a deposit into the old pools after the upgrade is a donation. Same SOL as option 2. | a module whose only live pools are permanently exit-less. Only makes sense if those two markets are being retired anyway. |
| **4. deploy the 8dc1bbe module under a NEW program id, for future markets** (recommended when the next markets are created) | ~0.1155 SOL of rent for the program (16,256 B) plus the transient buffer. Existing markets cannot switch (their `insuranceAuth` is frozen), so moving the live prizes means new markets — the round-5 migration again: positions closed, a new AMM slot, keepers restarted, and the two $555.73 buffers stay behind (`bufferAuth` none). The manifest has one `insuranceModule` per deployment today; two modules on one DEX need a per-market module id in the manifest and keepers (small client change, not done here). | the fixes where they matter (new pools), nothing stranded, the live round untouched. |
| 5. a module that still signs for 2-seed pools (upstream change: e.g. a seed-version byte in the pool's padding @5..7, 0 = legacy) | a program change plus its proofs; then this rehearsal again | the only route to the new guards on the existing pools. |

If option 2 or 3 is ever chosen anyway: run `scripts/_lean-8dc1bbe-mainnet-pools-readonly.ts` immediately before, and
stop if any receipt of another owner holds shares — withdrawing ours does nothing for them.

## Files

- `scripts/lean-8dc1bbe-devnet.sh` — `mirror`, `inplace <phase>`, `fresh`, `smoke`
- `scripts/_lean-8dc1bbe-ins-devnet.ts` — the rehearsal phases and the fresh smoke (devnet only)
- `scripts/_lean-8dc1bbe-mainnet-pools-readonly.ts` — the mainnet read
- `inplace/manifest-08abab6-mirror.json`, `inplace/rehearsal.json`; `manifest-v2-devnet.json`,
  `proof/smoke-8dc1bbe.json`, `proof/mainnet-pools-readonly.json`; `logs/`
