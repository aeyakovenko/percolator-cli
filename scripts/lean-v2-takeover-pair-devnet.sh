#!/usr/bin/env bash
# DEVNET ONLY. The LAUNCH LAYOUT of the takeover proof: two markets on ONE OracleAmm ctx / ONE LP with ONE shared
# takeover portfolio (scripts/_lean-v2-takeover-devnet.ts setup-pair), ONE production liquidator
# (scripts/_lean-liquidator.ts --live, round-5 settings) on their joint manifest, and one price driver per market running
# at the same time — both shorts become liquidatable together and draw on the same capital and the same LP.
#   usage: lean-v2-takeover-pair-devnet.sh <deploy-manifest.json> <key-dir> <out-dir> <TAG> <PAIR_TAG> "<PHASES>" ["<PHASES of the pair>"]
#   env:   POLL_MS (2000), plus anything the liquidator reads
# The liquidator runs in its OWN session (setsid) with its own lock / health / budget files and only that session is
# signalled at the end: no other keeper on this host is touched. Logs are masked; the RPC key is read from ~/.helius
# into the URL only.
set -uo pipefail
MANI=${1:?deploy manifest}; KEYS=${2:?key dir}; OUT=${3:?out dir}; TAG=${4:?tag}; TAG2=${5:?pair tag}; PH1=${6:?phases}; PH2=${7:-$PH1}
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
grep -q '"cluster": "devnet' "$MANI" || { echo "not a devnet manifest" >&2; exit 2; }
LM="$OUT/manifest-takeover-$TAG+$TAG2.json"; [ -r "$LM" ] || { echo "run '_lean-v2-takeover-devnet.ts setup-pair' for TAG=$TAG PAIR_TAG=$TAG2 first" >&2; exit 2; }
T=$(mktemp -d)
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
export MASK='s/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g'
setsid bash -c "LEAN_MANIFEST='$LM' LEAN_RPC_URL='$RPC' LIQUIDATOR_KEYPAIR='$KEYS/liquidator.json' WINDDOWN_CLOSE=on POLL_MS=${POLL_MS:-2000} MIN_INTERVAL_MS=0 BUFFER_MIN_USD=100 BUDGET_SOL_PER_DAY=1 STATS_MS=60000 BUDGET_DIR=$T/liq LOCK_FILE=$T/liq.lock HEALTH_FILE=$T/liq.health npx tsx scripts/_lean-liquidator.ts --live 2>&1 | sed -u -E \"\$MASK\" | grep --line-buffered -v 'npm warn' >> '$OUT/liquidator-$TAG+$TAG2.txt'" &
LPID=$!
sleep 8
drive() { V2_MANIFEST=$MANI V2_DEVNET_KEY_DIR=$KEYS OUT=$OUT TAG=$1 PHASES="$2" SOLANA_RPC_URL="$RPC" npx tsx scripts/_lean-v2-takeover-devnet.ts drive 2>&1 | sed -u -E "$MASK" | grep --line-buffered -v 'npm warn' >> "$OUT/drive-$1.txt"; }
drive "$TAG" "$PH1" & D1=$!
drive "$TAG2" "$PH2" & D2=$!
wait $D1 $D2
sleep 6
kill -INT -- "-$LPID" 2>/dev/null; sleep 6; kill -TERM -- "-$LPID" 2>/dev/null; wait 2>/dev/null
for t in "$TAG" "$TAG2"; do
  V2_MANIFEST=$MANI V2_DEVNET_KEY_DIR=$KEYS OUT=$OUT TAG=$t SOLANA_RPC_URL="$RPC" npx tsx scripts/_lean-v2-takeover-devnet.ts report 2>&1 | sed -u -E "$MASK" | grep -v 'npm warn' | tee "$OUT/report-$t.txt"
done
echo "TAKEOVER-PAIR-RUN $TAG+$TAG2 done -> $OUT"
