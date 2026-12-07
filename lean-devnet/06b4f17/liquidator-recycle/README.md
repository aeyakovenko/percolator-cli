# Liquidator: fee recycling and capital alarms (06b4f17, devnet proof + mainnet dry tick)

`Liquidate` pays the liquidation fee (mode 0 and mode 1) to the liquidator's USDC token account; the takeover
portfolio that sizes the slices only ever loses (unload slippage, the loss of a slice it has to keep). Until now the
fees had to be redeposited by hand. The keeper (`scripts/_lean-liquidator.ts`, plan in `src/lean/liquidator.ts`
`planCapital`) now does it itself and reports what it has left:

| setting | default | |
|---|---|---|
| `RECYCLE` | `on` | on every tick that sent no liquidation and no unload: `DepositCollateral` of the fee token account's balance into the takeover portfolio (the one with the least free capital when there are per-side ones) |
| `RECYCLE_KEEP_USD` / `RECYCLE_MIN_USD` | 0 / 0.05 | what stays in the token account / the smallest deposit worth a transaction |
| `TAKEOVER_MIN_USD` | 30 | ALARM and `--health` 1 while a takeover portfolio's free capital (equity less the initial margin of what it holds: what the next slice is sized from) is below this |
| `LIQ_SOL_MIN` | 0.05 | ALARM and `--health` 1 while the liquidator key holds less SOL (without a takeover portfolio — round 4 — the floor stays `MIN_SOL` 0.02) |
| `TOPUP_FROM_FUNDER` | `off` | on: when free capital is below the floor, deposit from `FUNDER_KEYPAIR`'s USDC ATA (default `~/.config/solana/id.json`) until the portfolio's equity is `TOPUP_TARGET_USD` (80), at most `TOPUP_MAX_USD_PER_DAY` (50), leaving `FUNDER_KEEP_USD` (0). **Never sent on chain here**: unit-tested plan, and one `--dry` tick on the devnet end state with `TOPUP_FROM_FUNDER=on TOPUP_TARGET_USD=100` (`7-topup-dry.txt`: equity $85.77 -> `DRY would TOP UP … with $14.227186 … (simulation OK)`, funder co-signing) |

The health file has a `capital` object: `alarms` (`sol` / `capital` / `portfolio` / `funder`; non-empty = code 1),
the fee token balance, per takeover portfolio `equity` / `free` / `held`, and the totals recycled / topped up.

## Devnet run (`run.sh "hold:12,to:50.3@450,hold:25"`)

The run-A market of `../proof/takeover/` as that run left it (`0-state-before.txt`): victim short 11,747 healthy at
+47.5%, the takeover portfolio holding a 2,978 slice the AMM (at its inventory cap) cannot take, **$17.113555** of
earlier fees in the liquidator's token account. The production keeper ran `--live` (`TAKEOVER_WHEN_STUCK=continue`,
so that the kept slice does not stop the next one) while the driver walked the mark to +50.3%.

| | token account | takeover portfolio capital (equity) | |
|---|---|---|---|
| start | $17.113555 | $54.631011 ($74.896067) | free $34.37; `1-dry-before.txt`: `DRY would RECYCLE $17.113555 … (simulation OK)` |
| first live tick: backlog recycled | **$17.113555 -> $0.000000** | **$54.631011 -> $71.744566** ($92.009622) | tx `368pDSGG…Bw6pto`, token delta −$17.113555; done with a held leg and a stale oracle (the deposit needs no refresh) |
| +49.53%: mode-1 slice, 2,981 of 11,747 (victim back above MM after 9 slots) | $0 -> **$1.050747** (the fee) | $42.713296 ($84.722067; the kept slice's loss settled) | tx `5AhpESLQ…K79jsd` |
| next tick: the fee recycled | **$1.050747 -> $0.000000** | **$42.713296 -> $43.764043** ($85.772814) | tx `29BdwYM9…bDgkwi`, token delta −$1.050747, 7.4 s after the slice landed (one refresh tick in between) |

- **Low-capital alarm, as it happened**: both slices are held (the AMM is at its cap), so the free capital is $1.76:
  `ALARM LOW TAKEOVER CAPITAL: … has $1.755273 of free capital (equity $85.772814 less the initial margin of 1 held
  leg(s)) < TAKEOVER_MIN_USD $30.000000: it holds a slice …`, and `--health` on the running keeper returns **1** with
  `"capital":{"alarms":["capital"],…,"free":"1755273","held":1}` (`3-health.txt`).
- **At an explicit threshold** (`4-low-capital-alarm.txt`): one `--dry` tick with `TAKEOVER_MIN_USD=1000` — the same
  alarm, `--health` 1.
- End state (`5-state-after.txt`): fees in the token account $0.000000, takeover portfolio short 5,959 with equity
  $85.772814, victim short 8,766 healthy, conservation OK on all 104 reads of the drive.

Files: `2-liquidator-live.txt` (the keeper's log), `2-drive.txt` (the driver's events), `takeover-A.json` /
`manifest-takeover-A.json` (the run's state and the keeper's manifest, copied from `../proof/takeover/`).

## Mainnet dry tick (`6-mainnet-dry.txt`)

`scripts/lean-r5-liquidator-start.sh --dry` on `lean-mainnet-v2.json` with scratch `LOCK_FILE` / `HEALTH_FILE` /
`BUDGET_DIR` (one tick, nothing sent, the live keeper's files untouched): 4 portfolios, no leg at risk; takeover
portfolio `8HF8rg…` flat with **free $45.000000 of equity $45.000000**, fee ATA $0.000000 (nothing to recycle),
liquidator key 0.29825 SOL; no alarm, `--health` 0 with the new `capital` object.
