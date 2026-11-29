#!/usr/bin/env bash
# DEVNET ONLY. Reproduce / diagnose the lean-r4-eth floor test on the 3faf5b3-LAYOUT OracleAmm ctx (the state before the
# b8208ca migration): fresh mirror (core 3faf5b3), ETH expansion live, cranks, then the INSTRUMENTED floor walk N times.
# Each first-attempt anomaly is logged with its exact inputs, tested against "the simulation saw the PREVIOUS feed
# write" and re-sampled 2.5 s later (see the DIAG lines of scripts/_r4-eth-devnet-floor.ts).
#   OUT_DIR=<new scratch dir> lean-upgrade-floor-diag.sh [runs=2]
set -uo pipefail
OUT_DIR="${OUT_DIR:?set OUT_DIR}"; N="${1:-2}"
cd "$(dirname "$0")/.."
R=scripts/lean-r4-eth-devnet-run.sh
mkdir -p "$OUT_DIR"
scripts/lean-r4-eth-devnet-mirror.sh > "$OUT_DIR/mirror.log" 2>&1; tail -n 1 "$OUT_DIR/mirror.log"
"$R" scripts/lean-mainnet-r4-eth.ts --live > "$OUT_DIR/eth-live.log" 2>&1; tail -n 1 "$OUT_DIR/eth-live.log" | cut -c1-200
timeout 120 "$R" scripts/_lean-r4-crank.ts > "$OUT_DIR/crank-btc.log" 2>&1
LEAN_SYMBOL=ETH timeout 120 "$R" scripts/_lean-r4-crank.ts > "$OUT_DIR/crank-eth.log" 2>&1
for i in $(seq 1 "$N"); do
  "$R" scripts/_r4-eth-devnet-floor.ts > "$OUT_DIR/floor-3faf5b3-run$i.log" 2>&1
  echo "run $i: $(tail -n 1 "$OUT_DIR/floor-3faf5b3-run$i.log") | $(grep -c 'DIAG first-attempt anomaly' "$OUT_DIR/floor-3faf5b3-run$i.log") first-attempt anomalies"
done
