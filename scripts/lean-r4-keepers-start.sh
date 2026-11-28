#!/usr/bin/env bash
# Start the round-4 price-watching quote keepers (BTC and ETH). Each writes the OracleAmm feed in the same tx as
# UpdateOracle. Idempotent and cron-safe: a keeper holds a per-market lock file, so a second instance exits
# immediately while one is alive. Logs: ~/lean-quote-keeper.out (BTC), ~/lean-quote-keeper-eth.out (ETH).
set -u
cd "$(dirname "$0")/.."
for pair in "BTC:$HOME/lean-quote-keeper.out" "ETH:$HOME/lean-quote-keeper-eth.out"; do
  sym=${pair%%:*}; log=${pair#*:}
  LEAN_SYMBOL=$sym HALF_SPREAD_BPS=20 THRESHOLD_BPS=10 FEED_MAX_AGE=150 FEED_BAND_FLOOR_BPS=22 nohup scripts/lean-quote-keeper-run.sh --live >> "$log" 2>&1 &
done
