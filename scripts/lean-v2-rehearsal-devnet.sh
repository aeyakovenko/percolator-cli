#!/usr/bin/env bash
# DEVNET ONLY. Round-5 rehearsal run on a deployment made by scripts/lean-v2-deploy.ts --devnet (mainnet layout):
# for MINUTES (default 16) the production keepers run on its manifest —
#   2 Pyth oracle keepers (scripts/_lean-quote-keeper.ts --live, ORACLE_SOURCE=pyth, one per market),
#   the liquidator (scripts/_lean-liquidator.ts --live, WINDDOWN_CLOSE=on, BUFFER_MIN_USD),
#   the bounty monitor (scripts/_lean-oi-monitor.ts),
#   and the read-only AMM availability probe (scripts/_lean-v2-amm-probe.ts).
# usage: lean-v2-rehearsal-devnet.sh <manifest.json> <key-dir> <out-dir> [minutes]
# Keeper settings for maxMove 5: THRESHOLD_BPS (default 4), MIN_INTERVAL_MS (2000), MAX_PUSHES_PER_HOUR (1800).
# Every keeper runs in its OWN session (setsid) and only those sessions are signalled at the end: other keepers on this
# host (the mainnet ones) are never touched. Logs are masked (api-key= / Bearer). The RPC key is read from ~/.helius
# into the URL only.
set -uo pipefail
MANI=${1:?manifest}; KEYS=${2:?key dir}; OUT=${3:?out dir}; MIN=${4:-16}
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
grep -q '"cluster": "devnet' "$MANI" || { echo "not a devnet manifest" >&2; exit 2; }
mkdir -p "$OUT"; T=$(mktemp -d)
export LEAN_MANIFEST=$MANI LEAN_RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
export MASK='s/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g'
pids=()
run() { local out=$1; shift; setsid bash -c "$* 2>&1 | sed -u -E \"\$MASK\" | grep --line-buffered -v 'npm warn' > '$out'" & pids+=($!); }
for S in BTC ETH; do
  run "$OUT/keeper-$S.txt" "LEAN_SYMBOL=$S ORACLE_SOURCE=pyth ORACLE_KEYPAIR=$KEYS/liquidator.json PYTH_SEED_TAG=${PYTH_SEED_TAG:-pv} THRESHOLD_BPS=${THRESHOLD_BPS:-4} MIN_INTERVAL_MS=${MIN_INTERVAL_MS:-2000} MAX_PUSHES_PER_HOUR=${MAX_PUSHES_PER_HOUR:-1800} BUDGET_SOL_PER_DAY=${KEEPER_BUDGET_SOL:-5} BUDGET_DIR=$T/qk-$S LOCK_FILE=$T/qk-$S.lock HEALTH_FILE=$T/qk-$S.health STATS_MS=120000 npx tsx scripts/_lean-quote-keeper.ts --live"
done
run "$OUT/liquidator.txt" "LIQUIDATOR_KEYPAIR=$KEYS/liquidator.json WINDDOWN_CLOSE=on BUFFER_MIN_USD=${BUFFER_MIN_USD:-1} BUDGET_DIR=$T/liq LOCK_FILE=$T/liq.lock HEALTH_FILE=$T/liq.health npx tsx scripts/_lean-liquidator.ts --live"
run "$OUT/monitor.txt" "LEAN_POLL_MS=30000 npx tsx scripts/_lean-oi-monitor.ts"
sleep 20
PROBE_MIN=$MIN PROBE_OUT=$OUT/amm-probe.json npx tsx scripts/_lean-v2-amm-probe.ts 2>&1 | sed -u -E "$MASK" | grep --line-buffered -v 'npm warn' > "$OUT/amm-probe.txt"
for p in "${pids[@]}"; do kill -INT -- "-$p" 2>/dev/null; done
sleep 8
for p in "${pids[@]}"; do kill -TERM -- "-$p" 2>/dev/null; done
wait 2>/dev/null
grep -h SUMMARY "$OUT/amm-probe.txt"
echo "REHEARSAL-RUN done -> $OUT"
