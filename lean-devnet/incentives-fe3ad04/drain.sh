#!/usr/bin/env bash
# DEVNET ONLY. The #94 "drained buffer pool" bed for the percolator-lean fe3ad04 incentives check: a fresh round-11-layout
# deployment (f55ecf6 pins, the six market programs at NEW ids) with mock-Pyth feeds (scripts/_r9-liq9-mock.ts), so that a
# bankruptcy can be driven to charge a chosen bad debt to the BTC market's buffer (bufferAuth = the module buffer pool).
# Same tools as scripts/_r11-liq.sh, with this bed's own key dir / manifest / scratch / evidence dir. No liquidator runs here.
#   drain.sh deploy | bed <args> | run <script.ts> [args] | drive-start | drive-stop
set -uo pipefail
REPO=$(cd "$(dirname "$0")/../.." && pwd); cd "$REPO"
export LIQ_OUT="$REPO/lean-devnet/incentives-fe3ad04/drain"
export R9_MANIFEST="$LIQ_OUT/manifest-drain-devnet.json"
export R9_KEY_DIR="$HOME/.config/solana/lean-fe3ad04-drain-devnet"
export R9_SCRATCH="/tmp/lean-fe3ad04-drain"
export V2_KEY_DIR="$R9_KEY_DIR"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
mkdir -p "$LIQ_OUT" "$R9_SCRATCH"
case "${1:-}" in
  deploy)
    V2_MANIFEST="$R9_MANIFEST" SOLANA_RPC_URL="$RPC" V2_ROUND=11 VAULT_PROBE_USD=20 IM_BPS=500 MM_BPS=250 PRIZE_USD="${PRIZE_USD:-20}" BUFFER_AUTH=module BUFFER_USD="${BUFFER_USD:-5}" LIQ_USD="${LIQ_USD:-20}" \
      INS_WITHDRAW_DELAY_SLOTS=60 BUFFER_WITHDRAW_DELAY_SLOTS=60 VAULT_LOCKUP_SLOTS=150 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 LIQ_LAYOUT=shared \
      npx tsx scripts/_r11-liq-deploy.ts --devnet 2>&1 | mask ;;
  run) shift; R9_MANIFEST="$R9_MANIFEST" R9_KEY_DIR="$R9_KEY_DIR" SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" npx tsx "$@" 2>&1 | mask ;;
  bed) shift; R9_MANIFEST="$R9_MANIFEST" R9_KEY_DIR="$R9_KEY_DIR" SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" npx tsx scripts/_r9-liq9-bed.ts "$@" 2>&1 | mask ;;
  drive-start)
    [ -r "$R9_SCRATCH/driver.lock" ] && kill -0 "$(cat "$R9_SCRATCH/driver.lock")" 2>/dev/null && { echo "driver already runs (pid $(cat "$R9_SCRATCH/driver.lock"))"; exit 0; }
    SOLANA_RPC_URL="$RPC" nohup setsid bash -c "npx tsx scripts/_r9-liq9-drive.ts 2>&1 | sed -u -E 's/api-key=[^ &\"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' >> '$LIQ_OUT/driver-log.txt'" >/dev/null 2>&1 &
    sleep 5; echo "driver started (pid $(cat "$R9_SCRATCH/driver.lock" 2>/dev/null)), log $LIQ_OUT/driver-log.txt" ;;
  drive-stop)
    f="$R9_SCRATCH/driver.lock"; [ -r "$f" ] || { echo "no driver lock"; exit 0; }
    pid=$(cat "$f"); kill -TERM "$pid" 2>/dev/null && echo "driver pid $pid stopped" || echo "driver pid $pid already gone" ;;
  *) echo "usage: $0 deploy | bed <args> | run <script.ts> [args] | drive-start | drive-stop" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
