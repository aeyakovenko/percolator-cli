#!/usr/bin/env bash
# DEVNET ONLY: start / stop the BTC + ETH quote keepers of a rehearsal mirror in the TIGHT configuration
# (Hermes stream fast path, oracle key pays, shared budget governor). Mirrors what scripts/lean-r4-keepers-start.sh
# does on mainnet with TIGHT=1, but against $OUT_DIR/manifest.json and with logs / locks / budget state in $OUT_DIR.
#   OUT_DIR=<mirror> scripts/lean-r4-tight-devnet-keepers.sh start <tag> [-- extra keeper args, e.g. --tick-file f]
#   OUT_DIR=<mirror> scripts/lean-r4-tight-devnet-keepers.sh stop
# Env passes through (FEED_MOVE_BPS, THRESHOLD_BPS, BUDGET_SOL_PER_DAY, BUDGET_DIR, REPLAY_*, SYMS="BTC ETH", ...).
# Logs: $OUT_DIR/tight-<tag>-keeper-<SYM>.log
set -uo pipefail
OUT_DIR="${OUT_DIR:?set OUT_DIR}"
cd "$(dirname "$0")/.."
cmd="${1:?start|stop}"; shift || true
SYMS="${SYMS:-BTC ETH}"
if [ "$cmd" = "stop" ]; then
  for SYM in $SYMS; do [ -f "$OUT_DIR/qk-$SYM.pid" ] && kill "$(cat "$OUT_DIR/qk-$SYM.pid")" 2>/dev/null; done
  for i in $(seq 1 60); do alive=0; for SYM in $SYMS; do [ -f "$OUT_DIR/qk-$SYM.pid" ] && kill -0 "$(cat "$OUT_DIR/qk-$SYM.pid")" 2>/dev/null && alive=1; done; [ $alive -eq 0 ] && break; sleep 1; done
  exit 0
fi
tag="${1:?tag}"; shift || true
[ "${1:-}" = "--" ] && shift
for SYM in $SYMS; do
  RUN_EXEC=1 LEAN_SYMBOL=$SYM ORACLE_SOURCE=pyth FEED_STREAM="${FEED_STREAM:-1}" FEE_PAYER="${FEE_PAYER:-oracle}" \
    FEED_BOOK_VOL="${FEED_BOOK_VOL:-1}" FEED_MOVE_BPS="${FEED_MOVE_BPS:-2}" THRESHOLD_BPS="${THRESHOLD_BPS:-5}" MIN_INTERVAL_MS="${MIN_INTERVAL_MS:-5000}" \
    BUDGET_SOL_PER_DAY="${BUDGET_SOL_PER_DAY:-0.14}" BUDGET_DIR="${BUDGET_DIR:-$OUT_DIR/budget}" \
    LOCK_FILE="$OUT_DIR/qk-$SYM.lock" HEALTH_FILE="$OUT_DIR/qk-$SYM.health.json" STATS_MS="${STATS_MS:-60000}" \
    nohup scripts/lean-r4-eth-devnet-run.sh scripts/_lean-quote-keeper.ts --live "$@" > "$OUT_DIR/tight-$tag-keeper-$SYM.log" 2>&1 &
  echo $! > "$OUT_DIR/qk-$SYM.pid"
done
echo "started ($SYMS) tag $tag"
