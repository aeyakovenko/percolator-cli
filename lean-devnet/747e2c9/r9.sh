#!/usr/bin/env bash
# DEVNET ONLY: the round 8 -> 9 migration rehearsal on the pins of abi.ts (747e2c9), on a FRESH round-8 mirror shaped like
# mainnet today (lean-devnet/747e2c9/manifest-r8-mirror3.json, its own test USDC mint: nobody else moves that token).
#   r9.sh deploy <log>              the mirror: the six live round-8 ELFs (2bb0aa2) from the pristine round-8 client copy
#   r9.sh old <log> <script> [args] a script of the round-8 client copy on the mirror (canary, keepers start / stop)
#   r9.sh run <log> <script> [args] a script of THIS checkout on the mirror (R9_MANIFEST overridable)
#   r9.sh upgrade <log> <program> <rev>   in-place upgrade of one of the mirror's programs
#   r9.sh migrate <log> [args]      scripts/lean-mainnet-r9-migrate.ts --devnet [args]
#   r9.sh keepers <log> start|stop  keepers + liquidator of THIS checkout on the NEW manifest
# Output (masked) is tee'd to lean-devnet/747e2c9/r9/<log>.txt. Extra env is passed through.
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
OLDC=/home/ubuntu/build-tree/staging/cli-911f3c5-reward
D="$WT/lean-devnet/747e2c9"; mkdir -p "$D/r9"
export R9_KEY_DIR="${R9M_KEYS:-$HOME/.config/solana/lean-747e2c9-r8mirror-devnet}"
MIRROR="${R9M_MIRROR:-$D/manifest-r8-mirror3.json}"; NEWM="${R9M_NEW:-$D/manifest-v6-devnet.json}"   # R9M_*: another mirror (the top-up rehearsal on mirror4)
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
CMD="$1"; LOG="$D/r9/$2.txt"; shift 2
case "$CMD" in
  deploy)
    cd "$OLDC"
    V2_KEY_DIR="$R9_KEY_DIR" V2_MANIFEST="$MIRROR" V2_BUILD_DIR=/home/ubuntu/build-tree/2bb0aa2/percolator-lean/build V2_ROUND=8 IM_BPS=500 MM_BPS=250 INS_COOLDOWN_SLOTS=0 INS_WITHDRAW_DELAY_SLOTS=250 \
      VAULT_LOCKUP_SLOTS=150 PRIZE_USD="${PRIZE_USD:-250}" BUFFER_USD="${PRIZE_USD:-250}" BUFFER_AUTH=wallet LIQ_LAYOUT=shared LIQ_USD=80 SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask | tee "$LOG" ;;
  old)
    cd "$OLDC"
    R9_MANIFEST="$MIRROR" R9_SCRATCH=/tmp/lean-r9-m3-old CANARY_MANIFEST="$MIRROR" CANARY_KEY_DIR="$R9_KEY_DIR" SOLANA_RPC_URL="$RPC" "$@" 2>&1 | mask | tee "$LOG" ;;
  run)
    R9_MANIFEST="${R9_MANIFEST:-$MIRROR}" scripts/lean-r9-devnet.sh run "$@" 2>&1 | tee "$LOG" ;;
  upgrade)
    R9_MANIFEST="$MIRROR" scripts/lean-r9-devnet.sh upgrade "$@" 2>&1 | tee "$LOG" ;;
  keepers)
    R9_SCRATCH=/tmp/lean-r9-m3-new R9_MANIFEST="$NEWM" scripts/lean-r9-devnet.sh "$@" 2>&1 | mask | tee "$LOG" ;;
  migrate)
    export R9_MANIFEST="$MIRROR" R9_NEW_MANIFEST="$NEWM"
    export R9_INS_DELAY_SLOTS=300 R9_BUF_DELAY_SLOTS=300 R9_VAULT_LOCKUP_SLOTS=150 R9_VAULT_DELAY_SLOTS=300 R9_AMM_COOLDOWN_SLOTS=300
    export R9_LIQ_HEALTH=/tmp/lean-r9-m3-new/liquidator-manifest-v6-devnet.health.json
    scripts/lean-r9-devnet.sh run scripts/lean-mainnet-r9-migrate.ts --devnet "$@" 2>&1 | tee "$LOG" ;;
  *) echo "usage: r9.sh deploy|old|run|upgrade|migrate|keepers <log> ..." >&2; exit 64 ;;
esac
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
