#!/usr/bin/env bash
# Start the round-4 price-watching quote keepers (BTC and ETH). Each writes the OracleAmm feed in the same tx as
# UpdateOracle. Idempotent and cron-safe: a keeper holds a per-market lock file, so a second instance exits
# immediately while one is alive. Logs: ~/lean-quote-keeper.out (BTC), ~/lean-quote-keeper-eth.out (ETH).
#
# The feed band floor (feed confined to mark +/- (maxMove - floor - 2) bps) is NOT hard-coded any more: the keeper
# reads manifest ammVault.feedBandFloorBps (= LP net floor + trade fee), which scripts/lean-mainnet-r4-amm-params.ts
# rewrites whenever the vault's spread params change. Export FEED_BAND_FLOOR_BPS only to pre-arm a keeper BEFORE a
# change that RAISES the floor. HALF_SPREAD_BPS (default 20) only drives the keeper's stale-quote warning and
# THRESHOLD_BPS (default 10) the mark snap; override them from the environment when the params change.
# ORACLE_SOURCE=pyth (exported by the caller, passed through) drives the mark from real Pyth prices via the oracle_adapter:
# see the header of scripts/_lean-quote-keeper.ts and scripts/lean-mainnet-r4-pyth.ts. Unset = Coinbase+Kraken, unchanged.
#
# TIGHT MODE (opt-in, see lean-devnet/tight-amm/RUNBOOK.md): TIGHT=1 — from the environment or from the optional
# settings file $LEAN_KEEPERS_ENV (default ~/.lean-r4-keepers.env, plain KEY=VALUE lines, sourced here so that a cron
# restart keeps the same mode) — switches both keepers to:
#   FEED_STREAM=1        Hermes price STREAM drives the AMM feed (sub-second fast path; REST poll = fallback)
#   FEED_BOOK_VOL=1      every move write books the move into the vault's vol state (no extra fee)
#   FEE_PAYER=oracle     the oracle key pays (1 signature / feed write; the keeper falls back to the funder with an
#                        ALARM when that key holds < 0.03 SOL)
#   FEED_MOVE_BPS=2  THRESHOLD_BPS=5  MIN_INTERVAL_MS=5000  MAX_PUSHES_PER_HOUR=600
#   BUDGET_SOL_PER_DAY=0.14   ONE hard budget shared by both keepers (governor raises the triggers when spend runs ahead)
# Every one of these can still be overridden from the environment / the settings file. Without TIGHT=1 nothing changes.
set -u
cd "$(dirname "$0")/.."
# PAUSE: while $HOME/.lean-r4-keepers.pause exists nothing is started (e.g. to keep cron from relaunching the keepers
# during a smoke run that needs them stopped). Remove the file to resume.
[ -e "$HOME/.lean-r4-keepers.pause" ] && exit 0
ENV_FILE="${LEAN_KEEPERS_ENV:-$HOME/.lean-r4-keepers.env}"
if [ -r "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
if [ -n "${FEED_BAND_FLOOR_BPS:-}" ]; then export FEED_BAND_FLOOR_BPS; fi
# Pyth-fed (ownerless) AMM: the manifest has no Custom ammFeed — the Pyth account IS the AMM's feed, so the keepers
# must post Pyth often enough that it never ages past the ctx's maxFeedAge (60 s): Pyth-only profile as the default.
PYTH_AMM=$(node -e 'const m=require(process.argv[1]);process.stdout.write(Object.values(m.markets||{}).some(x=>x.ammFeed)?"0":"1")' "$PWD/${LEAN_MANIFEST:-lean-mainnet-r4.json}" 2>/dev/null || echo 0)
if [ "${TIGHT:-0}" = "1" ] && [ "$PYTH_AMM" = "1" ]; then
  export ORACLE_SOURCE="${ORACLE_SOURCE:-pyth}" FEED_ONLY="${FEED_ONLY:-0}" FEED_BOOK_VOL="${FEED_BOOK_VOL:-0}" FEE_PAYER="${FEE_PAYER:-oracle}"
  export MIN_INTERVAL_MS="${MIN_INTERVAL_MS:-1000}" HEARTBEAT_FRACTION="${HEARTBEAT_FRACTION:-0.011}" BUDGET_SOL_PER_DAY="${BUDGET_SOL_PER_DAY:-0.22}"
  export FEED_STREAM="${FEED_STREAM:-1}" MAX_PUSHES_PER_HOUR="${MAX_PUSHES_PER_HOUR:-600}"
  THRESHOLD_BPS="${THRESHOLD_BPS:-2}"; HALF_SPREAD_BPS="${HALF_SPREAD_BPS:-7}"
fi
if [ "${TIGHT:-0}" = "1" ]; then
  export FEED_STREAM="${FEED_STREAM:-1}" FEED_BOOK_VOL="${FEED_BOOK_VOL:-1}" FEE_PAYER="${FEE_PAYER:-oracle}"
  export FEED_MOVE_BPS="${FEED_MOVE_BPS:-2}" MIN_INTERVAL_MS="${MIN_INTERVAL_MS:-5000}" MAX_PUSHES_PER_HOUR="${MAX_PUSHES_PER_HOUR:-600}"
  export BUDGET_SOL_PER_DAY="${BUDGET_SOL_PER_DAY:-0.14}"
  THRESHOLD_BPS="${THRESHOLD_BPS:-5}"; HALF_SPREAD_BPS="${HALF_SPREAD_BPS:-7}"
fi
for pair in "BTC:$HOME/lean-quote-keeper.out" "ETH:$HOME/lean-quote-keeper-eth.out"; do
  sym=${pair%%:*}; log=${pair#*:}
  ORACLE_SOURCE="${ORACLE_SOURCE:-pyth}" LEAN_SYMBOL=$sym HALF_SPREAD_BPS="${HALF_SPREAD_BPS:-20}" THRESHOLD_BPS="${THRESHOLD_BPS:-10}" FEED_MAX_AGE=150 nohup scripts/lean-quote-keeper-run.sh --live >> "$log" 2>&1 &
done
