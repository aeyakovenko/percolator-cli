#!/usr/bin/env bash
# DEVNET ONLY: one latency-arbitrage REPLAY run per candidate LP net floor (scripts/_r4-amm-arb-replay-devnet.ts).
# For each floor F: UpdateOracleAmm in place (base = reduce = F + LEAN, maxSkew = crossBeta = LEAN), flatten the LP,
# start the REAL keeper on the replayed ticks (stream fast path, oracle key pays, budget governor) and the informed
# taker on the same clock, then stop the keeper. The mirror's oracleAuth must still be the operator key.
#   OUT_DIR=<mirror> TICK_FILE=<ticks.jsonl> scripts/lean-r4-tight-arb-devnet.sh "3 4 6 8"
# Env: SYMBOL (BTC), DURATION_SEC (480), REPLAY_FROM_MS (recorded ms to start at), REPLAY_JUMPS ("60:10,120:-10,..."),
#      LEAN (1), FEED_MOVE_BPS (2), THRESHOLD_BPS (5), TAG (arb). Logs: $OUT_DIR/<TAG>-<F>bps-{params,arb,keeper}.log
set -uo pipefail
OUT_DIR="${OUT_DIR:?set OUT_DIR}"; TICK_FILE="${TICK_FILE:?set TICK_FILE}"
FLOORS="${1:-3 4 6 8}"
SYMBOL="${SYMBOL:-BTC}"; LEAN="${LEAN:-1}"; TAG="${TAG:-arb}"; DUR="${DURATION_SEC:-480}"
cd "$(dirname "$0")/.."
R=scripts/lean-r4-eth-devnet-run.sh
K=scripts/lean-r4-tight-devnet-keepers.sh
export TICK_FILE SYMBOL DURATION_SEC="$DUR"
rc=0
for F in $FLOORS; do
  echo "=== floor $F bps"
  "$K" stop
  AMM_BASE_SPREAD_BPS=$((F + LEAN)) AMM_REDUCE_SPREAD_BPS=$((F + LEAN)) AMM_MAX_SKEW_BPS=$LEAN AMM_CROSS_BETA_BPS=$LEAN "$R" scripts/lean-mainnet-r4-amm-params.ts --live > "$OUT_DIR/$TAG-${F}bps-params.log" 2>&1 || { echo "params failed"; rc=1; continue; }
  tail -n 1 "$OUT_DIR/$TAG-${F}bps-params.log"
  "$R" scripts/_r4-amm-arb-replay-devnet.ts flatten > "$OUT_DIR/$TAG-${F}bps-flatten.log" 2>&1 || { echo "flatten failed"; rc=1; continue; }
  export REPLAY_T0=$(( $(date +%s%3N) + 30000 ))
  rm -rf "$OUT_DIR/budget-$TAG-$F"
  SYMS="$SYMBOL" BUDGET_DIR="$OUT_DIR/budget-$TAG-$F" "$K" start "$TAG-${F}bps" -- --tick-file "$TICK_FILE" > /dev/null
  mv "$OUT_DIR/tight-$TAG-${F}bps-keeper-$SYMBOL.log" "$OUT_DIR/$TAG-${F}bps-keeper.log" 2>/dev/null || true
  "$R" scripts/_r4-amm-arb-replay-devnet.ts run > "$OUT_DIR/$TAG-${F}bps-arb.log" 2>&1 || rc=1
  SYMS="$SYMBOL" "$K" stop
  grep -h "^RESULT" "$OUT_DIR/$TAG-${F}bps-arb.log"
  grep -h "final: feed" "$OUT_DIR/$TAG-${F}bps-keeper.log" | cut -c26-330
done
exit $rc
