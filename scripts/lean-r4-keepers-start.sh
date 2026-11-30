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
set -u
cd "$(dirname "$0")/.."
if [ -n "${FEED_BAND_FLOOR_BPS:-}" ]; then export FEED_BAND_FLOOR_BPS; fi
for pair in "BTC:$HOME/lean-quote-keeper.out" "ETH:$HOME/lean-quote-keeper-eth.out"; do
  sym=${pair%%:*}; log=${pair#*:}
  ORACLE_SOURCE="${ORACLE_SOURCE:-pyth}" LEAN_SYMBOL=$sym HALF_SPREAD_BPS="${HALF_SPREAD_BPS:-20}" THRESHOLD_BPS="${THRESHOLD_BPS:-10}" FEED_MAX_AGE=150 nohup scripts/lean-quote-keeper-run.sh --live >> "$log" 2>&1 &
done
