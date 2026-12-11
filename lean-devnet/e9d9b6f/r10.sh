#!/usr/bin/env bash
# DEVNET ONLY: the round 9 -> 10 migration rehearsal on the pins of abi.ts, on a FRESH round-9 mirror shaped like mainnet
# today (lean-devnet/e9d9b6f/manifest-r9-mirror.json: the six live ELFs, its own test USDC mint — nobody else moves it).
#   r10.sh deploy <log>              the mirror: the six live round-9 ELFs from the pristine round-9 client copy
#   r10.sh old <log> <cmd> [args]    a command run in the round-9 client copy on the mirror (canary, keepers start / stop)
#   r10.sh third <log> <args>        lean-devnet/9db4c10/r10-third.ts (the third party of the STOP proofs; round-9 client)
#   r10.sh run <log> <script> [args] a script of THIS checkout on the mirror (R9_MANIFEST overridable)
#   r10.sh upgrade <log> <program> <rev>   in-place upgrade of one of the mirror's programs
#   r10.sh migrate <log> [args]      scripts/lean-mainnet-r10-migrate.ts --devnet [args]
#   r10.sh keepers <log> start|stop  keepers + liquidator of THIS checkout on the NEW manifest
# Output (masked) is tee'd to lean-devnet/9db4c10/r10/<log>.txt. Extra env is passed through. R10M_*: another mirror.
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
OLDC=/home/ubuntu/build-tree/staging/cli-1c8ead4
D="$WT/lean-devnet/e9d9b6f"; mkdir -p "$D/r10"
export R9_KEY_DIR="${R10M_KEYS:-$HOME/.config/solana/lean-e9d9b6f-r9mirror-devnet}"
MIRROR="${R10M_MIRROR:-$D/manifest-r9-mirror.json}"; NEWM="${R10M_NEW:-$D/manifest-v7-devnet.json}"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
CMD="$1"; LOG="$D/r10/$2.txt"; shift 2
case "$CMD" in
  deploy)
    cd "$OLDC"
    P="${PRIZE_USD:-250}"
    V2_KEY_DIR="$R9_KEY_DIR" V2_MANIFEST="$MIRROR" V2_BUILD_DIR=/home/ubuntu/build-tree/4f1083d/percolator-lean/build V2_ROUND=9 IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 \
      INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=300 VAULT_LOCKUP_SLOTS=150 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 \
      PRIZE_USD="$P" BUFFER_USD="$P" LIQ_LAYOUT=shared LIQ_USD=80 SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask | tee "$LOG" ;;
  old)
    cd "$OLDC"
    R9_MANIFEST="$MIRROR" R9_SCRATCH=/tmp/lean-r10-e-old CANARY_MANIFEST="$MIRROR" CANARY_KEY_DIR="$R9_KEY_DIR" SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" "$@" 2>&1 | mask | tee "$LOG" ;;
  third)
    R10_MIRROR="$MIRROR" SOLANA_RPC_URL="$RPC" npx tsx "$WT/lean-devnet/9db4c10/r10-third.ts" "$@" 2>&1 | mask | tee "$LOG" ;;
  run)
    R9_MANIFEST="${R9_MANIFEST:-$MIRROR}" scripts/lean-r9-devnet.sh run "$@" 2>&1 | tee "$LOG" ;;
  upgrade)
    R9_MANIFEST="$MIRROR" scripts/lean-r9-devnet.sh upgrade "$@" 2>&1 | tee "$LOG" ;;
  keepers)
    R9_SCRATCH=/tmp/lean-r10-e-new R9_MANIFEST="$NEWM" scripts/lean-r9-devnet.sh "$@" 2>&1 | mask | tee "$LOG" ;;
  migrate)
    export R10_MANIFEST="$MIRROR" R10_NEW_MANIFEST="$NEWM" R10_KEY_DIR="$R9_KEY_DIR"
    export R10_INS_DELAY_SLOTS=300 R10_BUF_DELAY_SLOTS=300 R10_VAULT_LOCKUP_SLOTS=150 R10_VAULT_DELAY_SLOTS=300 R10_AMM_COOLDOWN_SLOTS=300
    export R10_LIQ_HEALTH=/tmp/lean-r10-e-new/liquidator-$(basename "$NEWM" .json).health.json
    SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r10-migrate.ts --devnet "$@" 2>&1 | mask | tee "$LOG" ;;
  *) echo "usage: r10.sh deploy|old|third|run|upgrade|migrate|keepers <log> ..." >&2; exit 64 ;;
esac
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
