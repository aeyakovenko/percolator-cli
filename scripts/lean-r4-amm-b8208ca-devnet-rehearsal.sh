#!/usr/bin/env bash
# DEVNET ONLY: rehearsal of the EXACT mainnet run order for the b8208ca AMM migration (in-place program upgrade), on a
# mirror that is at the current mainnet state (3faf5b3 matcher, 1,584 B ctx bound).  Logs -> $OUT_DIR/reh-*.log
#   1 keepers (new code) started BEFORE the upgrade, pre-armed with FEED_MAX_AGE=150 FEED_BAND_FLOOR_BPS=22 against the
#     OLD manifest — and left running through everything below (never restarted)
#   2 DRY migration            3 upgrade the matcher program in place (the vault goes dark)
#   4 migration --live --no-smoke (ends the dark window; the dark time is measured)
#   5 a taker round trip per market fills again (keepers untouched)
#   6 migration --live (with the smoke) -> 0 setup txs      7 another fill round, then stop the keepers
# Usage: OUT_DIR=<mirror dir> scripts/lean-r4-amm-b8208ca-devnet-rehearsal.sh
set -uo pipefail
OUT_DIR="${OUT_DIR:?set OUT_DIR}"
S="${STAGING:-/home/ubuntu/build-tree/staging}"
cd "$(dirname "$0")/.."
R=scripts/lean-r4-eth-devnet-run.sh
rc=0
run() { local name="$1"; shift; echo "=== $name"; "$@" > "$OUT_DIR/reh-$name.log" 2>&1; local e=$?; tail -n 1 "$OUT_DIR/reh-$name.log" | cut -c1-220; [ $e -eq 0 ] || { echo "    (exit $e)"; rc=1; }; }
cp "$OUT_DIR/manifest.json" "$OUT_DIR/manifest.before-b8208ca.json"
for SYM in BTC ETH; do
  RUN_EXEC=1 LEAN_SYMBOL=$SYM FEED_MAX_AGE=150 FEED_BAND_FLOOR_BPS=22 LOCK_FILE="$OUT_DIR/qk-$SYM.lock" HEALTH_FILE="$OUT_DIR/qk-$SYM.health.json" STATS_MS=30000 \
    nohup "$R" scripts/_lean-quote-keeper.ts --live > "$OUT_DIR/reh-keeper-$SYM.log" 2>&1 &
  echo $! > "$OUT_DIR/qk-$SYM.pid"
done
sleep 15
grep -h "feed-only writes ON" "$OUT_DIR"/reh-keeper-*.log | cut -c1-200
run 1-snapshot "$R" scripts/_r4-amm-b8208ca-devnet-probes.ts snapshot
run 2-dry "$R" scripts/lean-mainnet-r4-amm-b8208ca.ts
run 3-upgrade scripts/lean-r4-eth-devnet-deploy.sh oracle_amm_matcher "$S/b8208ca/oracle_amm_matcher.so"
T0=$(date +%s.%N)
run 4-live-no-smoke "$R" scripts/lean-mainnet-r4-amm-b8208ca.ts --live --no-smoke
T1=$(date +%s.%N)
echo "dark window (program upgrade confirmed -> migration script finished): $(awk "BEGIN { printf \"%.1f\", $T1 - $T0 }") s"
ROUNDS=1 run 5-fills-after "$R" scripts/_r4-amm-b8208ca-devnet-probes.ts live
run 6-live-smoke "$R" scripts/lean-mainnet-r4-amm-b8208ca.ts --live
ROUNDS=2 run 7-fills-again "$R" scripts/_r4-amm-b8208ca-devnet-probes.ts live
for SYM in BTC ETH; do LEAN_SYMBOL=$SYM LOCK_FILE="$OUT_DIR/qk-$SYM.lock" HEALTH_FILE="$OUT_DIR/qk-$SYM.health.json" "$R" scripts/_lean-quote-keeper.ts --health 2>&1 | cut -c1-260; done
for SYM in BTC ETH; do kill "$(cat "$OUT_DIR/qk-$SYM.pid")" 2>/dev/null; done
sleep 3
grep -h "final:" "$OUT_DIR"/reh-keeper-*.log | cut -c1-260
grep -h "ERROR\|FATAL" "$OUT_DIR"/reh-keeper-*.log | head -5 | cut -c1-200
grep -h "setup transactions sent" "$OUT_DIR/reh-4-live-no-smoke.log" "$OUT_DIR/reh-6-live-smoke.log"
exit $rc
