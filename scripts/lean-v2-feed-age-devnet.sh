#!/usr/bin/env bash
# DEVNET ONLY. Proof run of the Pyth keeper's FEED-AGE trigger on a round-5 deployment (scripts/lean-v2-deploy.ts --devnet):
# for MINUTES (default 15)
#   BTC keeper  --live with THRESHOLD_BPS=${FLAT_THRESHOLD_BPS:-500}: no gap push can fire, so this is the "market that
#               does not move" — every post it sends is a feed-age post (or the 24-minute liveness heartbeat)
#   ETH keeper  --live with the round-5 defaults (THRESHOLD_BPS 4, MIN_INTERVAL_MS 2000, MAX_PUSHES_PER_HOUR 1800)
#   both with FEED_MAX_AGE_S=30 (FEED_AGE_LEAD_S default) and the budget governor (BUDGET_SOL_PER_DAY 0.5, own directory)
#   the read-only sampler (scripts/_lean-v2-feed-age-devnet.ts, every second: age by the cluster clock)
#   the read-only AMM probe (scripts/_lean-v2-amm-probe.ts, every 8 s: would an AMM fill fail 300?)
# usage: lean-v2-feed-age-devnet.sh <manifest.json> <key-dir> <out-dir> [minutes]
# Every keeper runs in its OWN session (setsid) and only those sessions are signalled at the end: other keepers on this
# host (the mainnet ones) are never touched. Logs are masked (api-key= / Bearer); the RPC key is read from ~/.helius
# into the URL only.
set -uo pipefail
MANI=${1:?manifest}; KEYS=${2:?key dir}; OUT=${3:?out dir}; MIN=${4:-15}
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
grep -q '"cluster": "devnet' "$MANI" || { echo "not a devnet manifest" >&2; exit 2; }
mkdir -p "$OUT"; T=$(mktemp -d)
export LEAN_MANIFEST=$MANI LEAN_RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
export MASK='s/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g'
pids=()
run() { local out=$1; shift; setsid bash -c "$* 2>&1 | sed -u -E \"\$MASK\" | grep --line-buffered -v 'npm warn' > '$out'" & pids+=($!); }
COMMON="ORACLE_SOURCE=pyth ORACLE_KEYPAIR=$KEYS/liquidator.json FEED_MAX_AGE_S=${FEED_MAX_AGE_S:-30} BUDGET_SOL_PER_DAY=${BUDGET_SOL_PER_DAY:-0.5} BUDGET_DIR=$T/budget STATS_MS=120000"
run "$OUT/keeper-BTC-flat.txt" "LEAN_SYMBOL=BTC $COMMON THRESHOLD_BPS=${FLAT_THRESHOLD_BPS:-500} MIN_INTERVAL_MS=2000 MAX_PUSHES_PER_HOUR=1800 LOCK_FILE=$T/qk-BTC.lock HEALTH_FILE=$T/qk-BTC.health npx tsx scripts/_lean-quote-keeper.ts --live"
run "$OUT/keeper-ETH-r5.txt" "LEAN_SYMBOL=ETH $COMMON THRESHOLD_BPS=4 MIN_INTERVAL_MS=2000 MAX_PUSHES_PER_HOUR=1800 LOCK_FILE=$T/qk-ETH.lock HEALTH_FILE=$T/qk-ETH.health npx tsx scripts/_lean-quote-keeper.ts --live"
sleep 45   # the first post of each keeper (the accounts may be hours old)
run "$OUT/amm-probe.txt" "PROBE_MIN=$MIN PROBE_OUT=$OUT/amm-probe.json npx tsx scripts/_lean-v2-amm-probe.ts"
SAMPLE_MIN=$MIN SAMPLE_OUT=$OUT/feed-age.json npx tsx scripts/_lean-v2-feed-age-devnet.ts 2>&1 | sed -u -E "$MASK" | grep --line-buffered -v 'npm warn' > "$OUT/feed-age.txt"
sleep 12
for p in "${pids[@]}"; do kill -INT -- "-$p" 2>/dev/null; done
sleep 8
for p in "${pids[@]}"; do kill -TERM -- "-$p" 2>/dev/null; done
wait 2>/dev/null
grep -h SUMMARY "$OUT/feed-age.txt" "$OUT/amm-probe.txt"
echo "probe results with 300: $(grep -c ' 300' "$OUT/amm-probe.txt" || true)"
echo "FEED-AGE-RUN done -> $OUT"
