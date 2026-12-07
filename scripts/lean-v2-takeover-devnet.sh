#!/usr/bin/env bash
# DEVNET ONLY. One run of the partial-takeover proof (scripts/_lean-v2-takeover-devnet.ts) on a market it set up:
# the PRODUCTION liquidator (scripts/_lean-liquidator.ts --live; TAKEOVER_SLICE / UNLOAD at their defaults) runs on the
# run's own manifest while the driver walks the market's price through PHASES; then the end state is reported.
#   usage: lean-v2-takeover-devnet.sh <deploy-manifest.json> <key-dir> <out-dir> <TAG> "<PHASES>"
#   env:   POLL_MS (1500), plus anything the liquidator reads (TAKEOVER_SAFETY_BPS, UNLOAD_SLIPPAGE_BPS, ...)
# The liquidator runs in its OWN session (setsid) with its own lock / health / budget files and only that session is
# signalled at the end: no other keeper on this host is touched. Logs are masked; the RPC key is read from ~/.helius
# into the URL only.
set -uo pipefail
MANI=${1:?deploy manifest}; KEYS=${2:?key dir}; OUT=${3:?out dir}; TAG=${4:?tag}; PHASES=${5:?phases}
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
grep -q '"cluster": "devnet' "$MANI" || { echo "not a devnet manifest" >&2; exit 2; }
LM="$OUT/manifest-takeover-$TAG.json"; [ -r "$LM" ] || { echo "run '_lean-v2-takeover-devnet.ts setup' for TAG=$TAG first" >&2; exit 2; }
T=$(mktemp -d)
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
export MASK='s/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g'
setsid bash -c "LEAN_MANIFEST='$LM' LEAN_RPC_URL='$RPC' LIQUIDATOR_KEYPAIR='$KEYS/liquidator.json' POLL_MS=${POLL_MS:-1500} MIN_INTERVAL_MS=0 BUFFER_MIN_USD=1 BUDGET_SOL_PER_DAY=1 STATS_MS=60000 BUDGET_DIR=$T/liq LOCK_FILE=$T/liq.lock HEALTH_FILE=$T/liq.health npx tsx scripts/_lean-liquidator.ts --live 2>&1 | sed -u -E \"\$MASK\" | grep --line-buffered -v 'npm warn' >> '$OUT/liquidator-$TAG.txt'" &
LPID=$!
sleep 8
V2_MANIFEST=$MANI V2_DEVNET_KEY_DIR=$KEYS OUT=$OUT TAG=$TAG PHASES="$PHASES" SOLANA_RPC_URL="$RPC" npx tsx scripts/_lean-v2-takeover-devnet.ts drive 2>&1 | sed -u -E "$MASK" | grep --line-buffered -v 'npm warn' >> "$OUT/drive-$TAG.txt"
sleep 6
kill -INT -- "-$LPID" 2>/dev/null; sleep 6; kill -TERM -- "-$LPID" 2>/dev/null; wait 2>/dev/null
V2_MANIFEST=$MANI V2_DEVNET_KEY_DIR=$KEYS OUT=$OUT TAG=$TAG SOLANA_RPC_URL="$RPC" npx tsx scripts/_lean-v2-takeover-devnet.ts report 2>&1 | sed -u -E "$MASK" | grep -v 'npm warn' | tee "$OUT/report-$TAG.txt"
echo "TAKEOVER-RUN $TAG done -> $OUT"
