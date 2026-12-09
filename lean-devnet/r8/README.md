# Round 8 — the live bounty moved onto the 2bb0aa2 insurance module (upgraded in place) with a PercolatorVault as the AMM's LP: devnet rehearsal and mainnet dry run (2026-12-09)

Nothing here was sent to mainnet. The mainnet run is `CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r8-migrate.ts --live`
(operator steps at the end).

## Result

| | |
|---|---|
| devnet rehearsal, end to end | **passed**: 94 checks, 0 failed (`logs/07`, `08`, `10`), production keepers and liquidator running throughout |
| third-party STOP | a third party's 88 B receipt with $5 stops the run in the preflight, before anything is sent (`logs/05`); after it left, the run goes through (`logs/06`, `07`) |
| in-place upgrade | one `Upgrade` transaction after the buffer was written and the gate re-checked; on-chain sha256 `0eb4e242…` (`logs/07`) |
| vault as LP | InitVault + SetVaultMatcher, a probe fill before funding, the cross and the canary opened against it, AMM fills, $1 in / locked 501 / out (`logs/08`, `10`) |
| is the vault reversible | **yes**: with the cross open $3,474 of $3,812 (91 %) could leave and $100 did (`logs/14`); after closing the canary and the cross against the vault's ctx ONE WithdrawVault paid all $3,717.71 and closed the receipt; the vault kept $0.001 for its dead shares (`logs/15`) |
| mainnet dry run | 37 checks, 0 failed (`proof/mainnet-dry.txt`): ~$6,938.74 comes back, new target ~$691.57 x 10, ~0.26 SOL spent or locked, ~0.51 SOL needed at the peak |
| ELFs | the six ELFs built at 2bb0aa2 are byte-identical at upstream head 19fb739 (`/home/ubuntu/build-tree/19fb739/elf-only.log`); only `insurance_module.so` differs from the live round, `percolator_vault.so` is new |

| ELF (2bb0aa2 = 19fb739) | bytes | sha256 | mainnet |
|---|---|---|---|
| `percolator.so` | 86,944 | `723105606b8e60285ef1186a20ac4f02583e14515cb58e329aac29d2a3bdc650` | live, unchanged |
| `oracle_adapter.so` | 22,240 | `7efbdbb49b3b5ab191c7b6021468124e26656bd371c91d76ca7211981b93fdbf` | live, unchanged |
| `reward_module.so` | 25,320 | `2adc384279c38235ad9b309cb73f709711f5f49ff4406c8f3e9b432a715828dd` | live, unchanged |
| `oracle_amm_matcher.so` | 25,912 | `f162e6926b2292fb54dfb71eb0fefe31c7d2f413ff7f4d74b4ab65ad7ab3156f` | live, unchanged |
| `insurance_module.so` | 19,120 | `0eb4e2422a8e90fa056d8fa65466776aeac2dd150bd9ea051fcfc5972e2c97a3` | replaces `59514756…` (16,264 B) in place, step 3 |
| `percolator_vault.so` | 31,248 | `2aa0f108032003e0f72e390d2b701c7db80e59bc3af6765d20d1fe2c966ebdcb` | NEW program id, step 4 |

`percolator_vault.so` was not in the 2bb0aa2 ELF-only build; it was built there with the same pinned lean-svm and
`--certify` line (`/home/ubuntu/build-tree/2bb0aa2/elf-vault.sh`, `elf-vault.log`: CERTIFIED). No proofs, no LiteSVM
suites were run for any of the six.

## The mirror

`logs/00`–`04`: a private devnet deployment of the live ELF set (the client at commit `7ffd2fd`, before it was
switched to the new module): two Pyth-fed markets IM 500 / MM 250, 152 B insurance pools with $693.42 on 88 B
receipts, buffers $693.42 with bufferAuth = the funder, the 18.99x cross against an OracleAmm with a wallet-owned
LP, a $10 canary, the liquidator's takeover portfolio — `manifest-r7-mirror.json`. Then, to match mainnet: the
module's code space extended (26,504 B; mainnet has 26,064 B), two empty 88 B receipts of the funder, and a third
party with $5 in the BTC pool.

## The run (`scripts/lean-r8-devnet.sh`, `scripts/lean-mainnet-r8-migrate.ts --devnet`)

| step | what happened | log |
|---|---|---|
| 0 preflight with a third party | **STOP**: "third-party receipts: 1 … the upgrade would freeze them"; nothing sent | `05` |
| 1 close | bilateral Trade mode 1 between the cross / the canary and the old LP (all the funder's): 4 transactions, the LP flat | `07` |
| 2 withdraw | both receipts $693.419 each, CloseReceipt x 4, both buffers (op 25), the three portfolios; the Dex held $82.71 afterwards (the liquidator's $80, dead shares, the old reward pots) | `07` |
| 3 upgrade | gate (no 88 B receipt left, no third party, no open interest), `write-buffer`, the gate again, ONE Upgrade transaction `CK4mKntp…`; hash verified | `07` |
| 4 new markets | recovered $6,941.49 -> TARGET $691.84. `percolator_vault` deployed (new id). Markets with 160 B pools (cooldown 0, withdraw delay 1500: the 5-seed address), $691.84 on 104 B receipts with `minShares`, buffers. The ctx pinned to the vault's portfolio, the vault created and bound in one transaction, $10 probe deposit, the cross bought 100 BTC units from it, then the LP money. Cross opened at 19.50x, canary at 19.89x | `08` |
| 5 manifest | the standing rule checked on the new state: every authority a program address or the funder, bufferAuth = the funder, cross >= 18x | `08` |
| 6 smoke | AMM fills opened and closed on both markets; both cross legs refreshed in one transaction; per pool: unsigned fresh receipt refused, 88 B receipt `InvalidAccountData`, `minShares` + 1 -> 510, $1 deposit, Withdraw without request 511, RequestWithdraw, early Withdraw 513, second request 514, after 1500 slots Withdraw $1.000000 + CloseReceipt; vault: $1, WithdrawVault inside the lockup 501, after it $1.000961 and the receipt closed; a deposit into an old 152 B pool `InvalidAccountData`; op 25 funder OK / other key 102; both keepers and the liquidator seen; funding moved | `10` |
| `--finish-smoke` | a second run finds everything done | `13` |
| vault, inventory open | a burn of all shares 108; the client's `vaultMaxBurn` (91 % of NAV) simulates OK; $100 withdrawn | `14` |
| plain re-run on a changed state | after the unwind (cross, canary and vault empty) a run without arguments goes through steps 0–6 again: 64 checks, 0 failed — a resumed run checks only what cannot change | `17` |
| vault, unwind | canary and cross closed against the vault's ctx in reduce-only slices (19 transactions with the realizations), then all shares burned for $3,717.71 | `15` |

Observed slot time: devnet 240 ms, mainnet 215 ms. **1500 slots is 10 min only at the nominal 400 ms: about 5.4 min
on mainnet today** (6 min on devnet). 10 min of wall clock at today's pace would be about 2,800 slots
(`R8_INS_DELAY_SLOTS` / `R8_VAULT_LOCKUP_SLOTS`); the script uses 1500 as asked.

## What was NOT rehearsed

- **A liquidation while the vault is the LP, and the liquidator's unload into the vault's ctx.** The first one will
  happen on mainnet (the canary is there for it). What was proven is the half without a takeover: reduce-only and
  opening fills of other takers against the vault (smoke, unwind) — the LP side of a matcher fill signs nothing
  whoever owns the portfolio — and the production liquidator refreshing legs next to the vault. No leg was driven
  under maintenance here.
- A Liquidation Vault (PercolatorVault with a paused ctx, `VaultTakeoverLiquidate`): not deployed, see below.
- A rollback of the module. `lean-devnet/1bcb95f` (another branch) rehearsed it: clean only before the first
  deposit under the new code.

## PercolatorVault: why it is used, and under which conditions (source read at 2bb0aa2)

The vault CPIs only into core InitPortfolio, DepositCollateral, WithdrawCollateral, SetPortfolioMatcher and
Liquidate mode 1. Everything else an unwind needs is signer-free in the core (RefreshLeg, ClearDeadLeg,
StartWindDown, ResolveMarket, ClaimResolved, the LP side of TradeWithMatcher). No path was found where quote money
sits in the vault's portfolio and needs a signature nobody can give. What is not recoverable is rent (vault state,
portfolio, ctx, fee token account: about 0.025 SOL).

Conditions we accept:
1. The upgrade authorities of the vault, the matcher and the core are keys over the vault's money (it pins program
   ids, not code). They are ours.
2. A 100 % exit needs the inventory closed. While the cross is open about 91 % can leave. Anybody can open against
   the ctx and hold inventory; then the remedy is to take that leg onto a portfolio of ours (not rehearsed) or the
   market's keyless wind-down.
3. Withdraw only when no vault leg has a pending gain (`posPnl > 0`): the payout excludes it and the burner forfeits
   it. The unwind realizes first. Never burn an amount whose payout rounds to 0.
4. `SetVaultMatcher` is one-shot and does not check that the ctx is pinned to the vault's portfolio (upstream PR
   #51): the runbook refuses to send it unless the ctx on chain is, and proves a fill before funding.
5. Other depositors share the withdrawable headroom first come, first served, and shares are priced at the clamped
   mark.

Issue #50 finding 3 (InitVault does not check the fee token account's close authority / delegate): true, and it
matters only for `VaultTakeoverLiquidate` (a creator could close the account and block takeovers). Deposits and
withdrawals never touch that account. Ours is created by the runbook with the vault's PDA as SPL owner and nothing
else set, and the runbook reads it back (`vaultFeeTokProblems`): only the PDA could change it and the program never
signs such a call.

**No Liquidation Vault.** Its takeover cap is initial margin <= 20 % of equity: $45 takes over $180 of notional,
against $900 for the same $45 in the liquidator's own takeover portfolio, and a whole cross leg (~$3.3k) needs
about $825. Its price gate (feed within half the liquidation fee of the mark, mark updated in the same slot) is
closed while the clamped mark is catching up, which is when liquidations happen. Nothing unloads it automatically.
It is reversible like the AMM vault but does not help at this size.

## Every pool: receipts, delayed exit, what it earns

| pool | receipts | delayed exit | earns |
|---|---|---|---|
| insurance (per market) | yes, 104 B, permissionless | withdraw queue: RequestWithdraw, then Withdraw 1500 slots later. **A matured request never expires**, so an LP that queues everything right after depositing has an instant exit later; the delay binds only LPs who did not queue | no trade fees; repaid fronts, resolve dust |
| AMM LP (PercolatorVault) | yes, 88 B, permissionless | lockup of 1500 slots after the receipt's last deposit (not a queue; a top-up re-locks the whole receipt) | the AMM's spread and fee-on-top (auto-compounding), inventory PnL, funding |
| bad-debt buffer (per market) | no: one key, bufferAuth = the funder | no: core op 25 has no delay | nothing |
| liquidation vault | (not deployed) | same lockup | liquidation fees |

Not possible at 2bb0aa2, each needs a program change: receipts or a delay on the buffer; trade fees or reward-module
proceeds for insurance or vault receipt holders. The fee pot is claimable only with the signature of the market's
birth-frozen `rewardRecipient`, and only the reward module has that CPI. CreateMarket accepts any non-zero
recipient, so pointing it at a pool or a vault is possible and would strand every fee for ever: not done. The only
configuration that pays fees to LPs is a wallet recipient that donates by hand, which is an admin key.

## Client

- `src/lean/insurance-module.ts`: the new module only (160 B / 104 B, `deriveInsPool(…, withdrawDelaySlots)`, `minShares`,
  `insRequestWithdraw`, `insCancelWithdraw`, `insQueuedWithdrawProblem`, errors 510–514). The old sizes exist only in
  the migration script (`OLD_INS`).
- `src/lean/percolator-vault.ts`: InitVault, SetVaultMatcher, DepositVault, WithdrawVault, parsers, share math,
  `vaultMaxBurn`, `setVaultMatcherProblems`, `vaultFeeTokProblems`. No builder for the takeover.
- `src/lean/abi.ts`: `LEAN_REV` 2bb0aa2, six programs in `LEAN_CODE`.
- `scripts/lean-v2-deploy.ts`: `INS_WITHDRAW_DELAY_SLOTS`, `VAULT_LOCKUP_SLOTS`, the vault as LP.
- Defaults: `scripts/lean-live-manifest.sh` / `liveManifestPath` pick `lean-mainnet-v5.json` once it carries
  `round8CompleteAt`, `lean-mainnet-v4.json` until then.
- Tests: `tests/lean/round8-accounts.test.ts` on the accounts of this rehearsal; the golden lost the ten old
  insurance accounts and gained five builder entries. The golden's state is still round 7's: re-record it from
  mainnet after the migration.

## Operator steps (mainnet)

1. Merge this branch. Running keepers, liquidator and monitor keep their loaded code and the round-7 manifest (do not
   restart the monitor before the migration: the new client reports the old 152 B pools as invalid); the
   start scripts keep picking `lean-mainnet-v4.json`. **Do not stop the round-7 keepers.**
2. Work in the checkout cron's start scripts run from: `lean-mainnet-v5.json` is written next to the script, and
   the start scripts look for it there (a run from another worktree would leave the new markets without keepers).
   `scripts/lean-r5-keepers-start.sh --print` and `scripts/lean-r5-liquidator-start.sh --print` must show
   `lean-mainnet-v4.json` now (no settings file may pin `LEAN_MANIFEST`).
   `npx tsx scripts/lean-mainnet-r8-migrate.ts` (dry) once more; read 0b / 0c: no third party.
3. `CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r8-migrate.ts --live --until=3` — close, withdraw, upgrade. It
   stops by itself if a third party appears. Until step 4 deposits, the upgrade can be rolled back with one deploy
   of the c1edaff `insurance_module.so`.
4. `CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r8-migrate.ts --live` — new markets, vault, cross, canary,
   manifest, smoke. When it prints "OPERATOR NOW" (end of step 5) `lean-mainnet-v5.json` is complete: **start the
   keepers and the liquidator** (`scripts/lean-r5-keepers-start.sh`, `scripts/lean-r5-liquidator-start.sh`; cron does
   it within 5 minutes). They start next to the round-7 ones. The smoke waits 7 minutes for them, then about 5.5
   minutes for the queue and the lockup; if a wait runs out, run it again or `--finish-smoke`.
5. After the smoke: stop the round-7 keepers and liquidator (pids in their lock files), restart the monitor,
   `npx tsx scripts/lean-round-readme.ts --write`, commit `lean-mainnet-v5.json` and its state files.
6. The monitor's `ammLp=` is the whole vault's portfolio, not our receipt: other depositors move it. The History
   and canary paragraphs of the repository README are hand-written and still describe round 7 after `--write`.
7. Later: our own insurance exit now needs RequestWithdraw and the wait; the vault receipt can leave 1500 slots
   after its last deposit, fully only after the cross is closed (`scripts/_r8-devnet-vault.ts unwind` is the order).

A preview of the README section, rendered from the devnet manifest: `README-round8-preview.md`.
