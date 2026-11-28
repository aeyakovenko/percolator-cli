#!/usr/bin/env bash
# DEVNET ONLY: re-check a mirror that has ALREADY been migrated to b8208ca: with the feed-only keepers running,
# run the migration script again (must send 0 setup txs and pass every check) and the anti-spoof / fee-on-top probe.
# Usage: OUT_DIR=<mirror dir> scripts/lean-r4-amm-b8208ca-devnet-recheck.sh     Logs -> $OUT_DIR/b82r-*.log
set -uo pipefail
OUT_DIR="${OUT_DIR:?set OUT_DIR}"
cd "$(dirname "$0")/.."
R=scripts/lean-r4-eth-devnet-run.sh
rc=0
run() { local name="$1"; shift; echo "=== $name"; "$@" > "$OUT_DIR/b82r-$name.log" 2>&1; local e=$?; tail -n 1 "$OUT_DIR/b82r-$name.log" | cut -c1-220; [ $e -eq 0 ] || { echo "    (exit $e)"; rc=1; }; }
for SYM in BTC ETH; do
  RUN_EXEC=1 LEAN_SYMBOL=$SYM LOCK_FILE="$OUT_DIR/qk-$SYM.lock" HEALTH_FILE="$OUT_DIR/qk-$SYM.health.json" STATS_MS=30000 nohup "$R" scripts/_lean-quote-keeper.ts --live > "$OUT_DIR/b82r-keeper-$SYM.log" 2>&1 &
  echo $! > "$OUT_DIR/qk-$SYM.pid"
done
sleep 12
run rerun "$R" scripts/lean-mainnet-r4-amm-b8208ca.ts --live
run spoof "$R" scripts/_r4-amm-b8208ca-devnet-probes.ts spoof
for SYM in BTC ETH; do kill "$(cat "$OUT_DIR/qk-$SYM.pid")" 2>/dev/null; done
sleep 3
grep -h "final:" "$OUT_DIR"/b82r-keeper-*.log | cut -c1-260
grep -h "setup transactions sent" "$OUT_DIR/b82r-rerun.log"
exit $rc
