#!/usr/bin/env bash
# DEVNET ONLY. Proof of the liquidator's fee recycling + capital alarms (scripts/_lean-liquidator.ts doCapital) on the
# takeover run-A market of the 06b4f17 devnet deployment (../proof/takeover/, state as report-A.txt left it: victim
# short 11,747 healthy at +47.5%, the takeover portfolio holding a 2,978 slice the AMM — at its inventory cap — cannot
# take, and the fees of the earlier runs sitting in the liquidator's token account).
#   usage (from the repo root): lean-devnet/06b4f17/liquidator-recycle/run.sh "<PHASES>"      e.g. "hold:12,to:50.3@450,hold:25"
# The PRODUCTION liquidator runs --live in its own session with scratch lock / health / budget files; only that session
# is signalled at the end. TAKEOVER_WHEN_STUCK=continue: the kept slice of run A must not stop the next one.
# Logs are masked; the RPC key is read from ~/.helius into the URL only.
set -uo pipefail
PHASES=${1:?phases}
OUT=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$OUT/../../.." && pwd); cd "$REPO"
MANI=lean-devnet/06b4f17/manifest-v2-devnet-r5.json; KEYS=$HOME/.config/solana/lean-06b4f17-r5-devnet; LM=$OUT/manifest-takeover-A.json
T=$(mktemp -d)
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
MASK='s/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g'
export LEAN_MANIFEST=$LM LEAN_RPC_URL=$RPC LIQUIDATOR_KEYPAIR=$KEYS/liquidator.json POLL_MS=1500 MIN_INTERVAL_MS=0 BUFFER_MIN_USD=1 BUDGET_SOL_PER_DAY=1 STATS_MS=30000
export BUDGET_DIR=$T/liq LOCK_FILE=$T/liq.lock HEALTH_FILE=$T/liq.health TAKEOVER_WHEN_STUCK=continue
m() { sed -u -E "$MASK" | grep --line-buffered -v 'npm warn'; }
drv() { V2_MANIFEST=$MANI V2_DEVNET_KEY_DIR=$KEYS OUT=$OUT TAG=A SOLANA_RPC_URL="$RPC" npx tsx scripts/_lean-v2-takeover-devnet.ts "$@" 2>&1 | m; }
echo "== 1. DRY tick at the start state (default thresholds): what the new code plans" | tee "$OUT/1-dry-before.txt"
npx tsx scripts/_lean-liquidator.ts --dry --once 2>&1 | m | tee -a "$OUT/1-dry-before.txt"
echo "== 2. LIVE liquidator + price drive: $PHASES"
setsid bash -c "npx tsx scripts/_lean-liquidator.ts --live 2>&1 | sed -u -E '$MASK' | grep --line-buffered -v 'npm warn' >> '$OUT/2-liquidator-live.txt'" &
LPID=$!
sleep 8
PHASES="$PHASES" drv drive >> "$OUT/2-drive.txt"
echo "== 3. --health while the keeper runs (the same HEALTH_FILE)" | tee "$OUT/3-health.txt"
npx tsx scripts/_lean-liquidator.ts --health 2>&1 | m | tee -a "$OUT/3-health.txt"; echo "exit code ${PIPESTATUS[0]}" | tee -a "$OUT/3-health.txt"
kill -INT -- "-$LPID" 2>/dev/null; sleep 6; kill -TERM -- "-$LPID" 2>/dev/null; wait 2>/dev/null
echo "== 4. the low-capital alarm at an explicit threshold: one DRY tick with TAKEOVER_MIN_USD=1000, then --health" | tee "$OUT/4-low-capital-alarm.txt"
TAKEOVER_MIN_USD=1000 HEALTH_FILE=$T/alarm.health npx tsx scripts/_lean-liquidator.ts --dry --once 2>&1 | m | tee -a "$OUT/4-low-capital-alarm.txt"
TAKEOVER_MIN_USD=1000 HEALTH_FILE=$T/alarm.health npx tsx scripts/_lean-liquidator.ts --health 2>&1 | m | tee -a "$OUT/4-low-capital-alarm.txt"; echo "exit code ${PIPESTATUS[0]}" | tee -a "$OUT/4-low-capital-alarm.txt"
drv report | tee "$OUT/5-state-after.txt"
echo "RECYCLE-RUN done -> $OUT"
