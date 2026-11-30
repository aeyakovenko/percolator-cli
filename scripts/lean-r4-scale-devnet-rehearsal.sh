#!/usr/bin/env bash
# DEVNET ONLY: rehearsal of the round-4 scale-up (scripts/lean-mainnet-r4-scale.ts) against a FRESH mirror in the
# current mainnet shape:   OUT_DIR=<new dir> CORE_SO=$STAGING/9431d62/percolator.so bash scripts/lean-upgrade-mirror-current.sh
# Logs -> $OUT_DIR/scale-*.log
#   0 mainnet AMM spread params on the mirror ctx; BTC + ETH keepers (oracle + AMM feed) started; a THIRD-PARTY taker
#     leaves the LP LONG 0.0008 BTC (the mainnet state: the user's BTC re-open starts with a reducing partial fill)
#   1 DRY   2 CRASH TESTS: four --live runs killed right after a setup transaction confirmed, before its bookkeeping
#     (mid-unwind, between the counterparty withdrawal and its CloseAccount, after a deposit, mid re-open)
#   3 --live to completion   4 --live again (must send 0 setup txs)   5 lean-mainnet-r4-amm-b8208ca.ts --live (0 setup txs)
#   6 keepers stopped; FULL UNWIND (everything withdrawable, accounts closed, token supply accounted)   [UNWIND=0 skips]
# Usage: OUT_DIR=<mirror dir> bash scripts/lean-r4-scale-devnet-rehearsal.sh
set -uo pipefail
OUT_DIR="${OUT_DIR:?set OUT_DIR}"
cd "$(dirname "$0")/.."
R="bash scripts/lean-r4-eth-devnet-run.sh"
rc=0
# run <name> <expected exit code> <cmd...>
run() { local name="$1" want="$2"; shift 2; echo "=== $name"; "$@" > "$OUT_DIR/scale-$name.log" 2>&1; local e=$?; grep -E "R4-SCALE|SIMULATED CRASH|AMM-PARAMS|SCALE-PREP|AMM-B8208CA|UNWIND-R4|^ERR" "$OUT_DIR/scale-$name.log" | tail -n 2 | cut -c1-200; [ $e -eq "$want" ] || { echo "    (exit $e, expected $want)"; rc=1; }; }
cp "$OUT_DIR/manifest.json" "$OUT_DIR/manifest.before-scale.json"
AMM_BASE_SPREAD_BPS=13 AMM_REDUCE_SPREAD_BPS=13 AMM_MAX_SKEW_BPS=3 AMM_CROSS_BETA_BPS=3 AMM_IMPACT_BPS=5 AMM_QUAD_IMPACT_BPS=20 AMM_TOXIC_FLOW_MAX_BPS=20 AMM_VOL_MULT_BPS=10000 \
  AMM_BASIS_SURCHARGE_BPS=10000 AMM_CONF_MULT_BPS=10000 AMM_MAX_UTIL_BPS=20000 AMM_EWMA_DECAY_SLOTS=150 AMM_MIN_HALF_SPREAD_BPS=10 run 0a-params 0 $R scripts/lean-mainnet-r4-amm-params.ts --live
for SYM in BTC ETH; do
  RUN_EXEC=1 LEAN_SYMBOL=$SYM LOCK_FILE="$OUT_DIR/qk-$SYM.lock" HEALTH_FILE="$OUT_DIR/qk-$SYM.health.json" STATS_MS=30000 nohup $R scripts/_lean-quote-keeper.ts --live > "$OUT_DIR/scale-keeper-$SYM.log" 2>&1 &
  echo $! > "$OUT_DIR/qk-$SYM.pid"
done
sleep 14
run 0c-prep 0 $R scripts/_r4-scale-devnet-prep.ts
run 1-dry 0 $R scripts/lean-mainnet-r4-scale.ts
SCALE_TEST_CRASH_AFTER_TX=2 run 2a-crash-mid-unwind 99 $R scripts/lean-mainnet-r4-scale.ts --live
SCALE_TEST_CRASH_AFTER_TX=2 run 2b-crash-before-close-account 99 $R scripts/lean-mainnet-r4-scale.ts --live
SCALE_TEST_CRASH_AFTER_TX=5 run 2c-crash-after-deposit 99 $R scripts/lean-mainnet-r4-scale.ts --live
SCALE_TEST_CRASH_AFTER_TX=3 run 2d-crash-mid-reopen 99 $R scripts/lean-mainnet-r4-scale.ts --live
run 3-live 0 $R scripts/lean-mainnet-r4-scale.ts --live
run 4-live-again 0 $R scripts/lean-mainnet-r4-scale.ts --live
run 5-amm-b8208ca-smoke 0 $R scripts/lean-mainnet-r4-amm-b8208ca.ts --live
for SYM in BTC ETH; do kill "$(cat "$OUT_DIR/qk-$SYM.pid")" 2>/dev/null; done
sleep 3
if [ "${UNWIND:-1}" = 1 ]; then run 6-unwind 0 $R scripts/_lean-upgrade-unwind-r4.ts; fi
echo "--- setup transactions per run"
grep -H "setup transactions sent\|SIMULATED CRASH" "$OUT_DIR"/scale-2*.log "$OUT_DIR"/scale-3-live.log "$OUT_DIR"/scale-4-live-again.log "$OUT_DIR"/scale-5-amm-b8208ca-smoke.log | sed -E 's#.*/scale-##' | cut -c1-160
exit $rc
