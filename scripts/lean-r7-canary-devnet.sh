#!/usr/bin/env bash
# DEVNET ONLY. After `_r7-cross-liq-devnet.ts setup` (TAG=C, OUT=lean-devnet/r7/canary), a `drive hold:150` in the
# background and `lean-r7-canary.ts --devnet` on the bed manifest: the PRODUCTION liquidator on that manifest, then a
# small move against the canary.   usage: lean-r7-canary-devnet.sh <repo dir> <output file of the hold drive>
set -uo pipefail
cd "$1"
OUT=lean-devnet/r7/canary; KEYS=$HOME/.config/solana/lean-r6-mirror-devnet; LM=$OUT/manifest-bed-C.json
until grep -q "PHASE hold:150 done" "$2"; do sleep 3; done
T=$(mktemp -d)
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
export MASK='s/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g'
bed() { V2_MANIFEST=lean-devnet/r7/manifest-v4-devnet.json V2_DEVNET_KEY_DIR=$KEYS OUT=$OUT TAG=C SOLANA_RPC_URL="$RPC" npx tsx scripts/_r7-cross-liq-devnet.ts "$@" 2>&1 | sed -u -E "$MASK" | grep --line-buffered -v 'npm warn'; }
canary() { CANARY_MANIFEST=$LM CANARY_KEY_DIR=$KEYS/canary-C SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-r7-canary.ts --devnet "$@" 2>&1 | sed -u -E "$MASK" | grep --line-buffered -v 'npm warn'; }
setsid bash -c "LEAN_MANIFEST='$LM' LEAN_RPC_URL='$RPC' LIQUIDATOR_KEYPAIR='$KEYS/liquidator.json' WINDDOWN_CLOSE=on POLL_MS=2000 TAKEOVER_SLICE=on UNLOAD=on TAKEOVER_WHEN_STUCK=stop BUFFER_MIN_USD=1 BUDGET_SOL_PER_DAY=2 STATS_MS=60000 BUDGET_DIR=$T/liq LOCK_FILE=$T/liq.lock HEALTH_FILE=$T/liq.health npx tsx scripts/_lean-liquidator.ts --live 2>&1 | sed -u -E \"\$MASK\" | grep --line-buffered -v 'npm warn' >> '$OUT/liquidator.txt'" &
LPID=$!
sleep 10
PHASES="${PH:-A:-2.62;B:2.62},hold:45" bed drive > $OUT/3-drive-against-the-canary.txt
kill -INT -- "-$LPID" 2>/dev/null; sleep 6; kill -TERM -- "-$LPID" 2>/dev/null; wait 2>/dev/null
canary --status > $OUT/4-canary-status-after.txt
bed report > $OUT/6-bed-report.txt
echo CANARY-LIQ done
