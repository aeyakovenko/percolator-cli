<!-- DRAFT for the bounty README (round 5). Merge with the deploy: fill the program ids and the ProgramData addresses from
     lean-mainnet-v2.json (`programs.<name>.id`, `.sha256`, `.upgradeAuthority`).
     -->

## Trust model

**There is one key: the program upgrade authority. Everything else is keyless.**

### What has no key

Nothing in the first nine rows below can be changed, paused, re-pointed or withdrawn by us or anybody else. These are
not burned keys: the round-5 programs (percolator-lean `06b4f17`) have no admin instruction at all — the complete
instruction lists are: core (21 instructions) InitDex, CreateMarket, UpdateOracle, InitPortfolio, Deposit /
WithdrawCollateral, Deposit / WithdrawInsurance, Deposit / WithdrawBuffer, RefreshLeg, Trade, TradeWithMatcher,
Liquidate, ClearDeadLeg, StartWindDown, ResolveMarket, ClaimResolved, CloseAccount, ClaimReward, SetPortfolioMatcher;
adapter InitAdapter, Crank; AMM InitOracleAmm, OracleAmmQuote; insurance module InitPool, Deposit, Withdraw,
CloseReceipt; reward module InitReward, StartEpoch, SubmitBid, SettleEpoch, ClaimQuote — and every role an
instruction checks is set to zero or to a program-derived address when the account is created and can never be
changed afterwards.

| role | value | what that means |
|---|---|---|
| DEX admin | does not exist (the Dex account has no admin field; no create fee, no fee vault) | nobody can list, delist, pause or charge |
| market parameters (IM, MM, fees, maxMove, funding cap, maxFrontBps, staleness) | written once by CreateMarket | no instruction changes them. There is no exit window: once a market is in wind-down anyone closes every open position at the frozen mark at once, and gains are paid by `ClaimResolved` after `ResolveMarket` (both permissionless) |
| funding | **none** (`fundingCfg` 0) | `06b4f17` has no built-in funding: the oracle authority may pass a funding amount with a price update, inside a cap fixed at creation. The cap of these markets is 0 and their oracle authority is the adapter PDA, which never passes funding — positions pay and receive no funding |
| market oracle authority | the oracle-adapter PDA of that market | the mark moves only through the adapter's permissionless crank, from the pinned Pyth feed id, clamped by maxMove |
| oracle adapter config (feed, max age, max conf) | written once, no admin field | nobody can re-point the feed |
| insurance authority | the InsuranceModule pool PDA of that market | insurance leaves only as LP withdrawals of share holders (ours is one receipt among any others) and as fronts the program itself makes |
| InsuranceModule pool (cooldown) | written once by InitPool, in the market's own transaction | no admin |
| bad-debt buffer authority | **zero** | the buffer leaves only as bad-debt payments; what is left at resolve goes to the reward pot |
| reward recipient | the reward-module PDA of that market | trade fees can only be claimed through the reward module's auction; it has no admin |
| OracleAmm ctx owner | none (ownerless from creation) | spreads, caps and the feed of the AMM are fixed; the ctx has no pause instruction |
| closing a market account | anybody, but only a market that is resolved and holds nothing (no positions, insurance, buffer, pot or reward balance) | `CloseAccount` returns the account's rent (~0.003 SOL) to whoever sends it. No funds can be inside; the two round-5 markets cannot reach that state while an insurance LP's dead shares remain |
| AMM LP portfolio, the four prize portfolios, our insurance receipt (owner: the funder wallet); the liquidator's takeover portfolio (owner: the liquidator wallet) | ordinary user accounts | these are the prizes. Their owner can do what any user can do with their own account, within the same margin rules: withdraw free collateral, close positions, withdraw insurance shares — and, for the LP portfolio, unbind it from the AMM (SetPortfolioMatcher), which stops the AMM from quoting |

Outside the programs: the quote token is USDC; its issuer can freeze token accounts.

### The one key

`A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK` — the same wallet that funds the round and owns the prize accounts —
is the **upgrade authority of all five programs** (percolator,
oracle_adapter, reward_module, insurance_module, oracle_amm_matcher). An upgrade replaces a program's code. Whoever
holds this key can therefore, in principle, change any rule above and move any funds the programs hold — yours
included. No rule inside the programs limits it, and an upgrade takes effect in the slot after it lands.

### Check it yourself

Program ids: `lean-mainnet-v2.json` → `programs`.

1. Who can upgrade, and since when: `solana program show <program id>` prints

   ```
   Program Id: <program id>
   Owner: BPFLoaderUpgradeab1e11111111111111111111111
   ProgramData Address: <address>
   Authority: A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK      <- the upgrade key (none = burned)
   Last Deployed In Slot: <slot>                                  <- changes with every upgrade
   Data Length: 97032 (0x17b08) bytes                             <- the size in the table below
   ```
2. What code is running: `solana program dump <program id> out.so && sha256sum out.so`. The dump is exactly `Data
   Length` bytes and its sha256 must equal the constant upstream pins in
   [`Percolator/Verify/MainnetFacts.lean`](https://github.com/aeyakovenko/percolator-lean/blob/06b4f17/Percolator/Verify/MainnetFacts.lean)
   and proves its theorems about (checked this way on the 06b4f17 devnet rehearsal deployment: `percolator` dumped
   97,032 bytes, sha256 `8526e422…`):

   | program | size | sha256 |
   |---|---|---|
   | `percolator.so` | 97032 | `8526e42287f30d959d2fddbf64063954d096ba31ea37677427aa35f73291dafc` |
   | `oracle_adapter.so` | 20048 | `aa40b29e832eca748e04271ed3cd5b28551b21d65cb2ef78c533e589a0715cba` |
   | `reward_module.so` | 23560 | `7f067ab8dfc04e8c7bd3ccbcdf996bd19b493b300cbb8f1298986a60755a279c` |
   | `insurance_module.so` | 15824 | `f9114dfcbe44acd451ae105ea9688d7fdd0b53f0252109cd6cff110d6a8071c2` |
   | `oracle_amm_matcher.so` | 25248 | `943a6756eb1386f7f65536186e83856a0eb2b815dc1edb3e72e8cab5ccc571e1` |

   You can rebuild them from source: percolator-lean `06b4f17` (it pins lean-svm `dd12ad9` in `lakefile.toml`),
   `scripts/build-and-test.sh`. (As shipped the script builds and certifies all ELFs and then stops in its LiteSVM
   step, which reads `../lean-svm/build/noop.so` from a sibling lean-svm checkout: build `Examples.Noop` there first.)
3. The keyless roles: read the accounts. `Market.oracleAuth`, `Market.insuranceAuth`, `Market.bufferAuth` (32 zero
   bytes) and `Market.rewardRecipient` are in every Market account; `npx tsx scripts/lean-v2-deploy.ts` (DRY, sends
   nothing) and the bounty monitor print them, and the monitor raises an alert if a `bufferAuth` is not zero.
