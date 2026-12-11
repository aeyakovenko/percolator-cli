#!/usr/bin/env bash
# DEVNET ONLY: the round 10 -> 11 migration rehearsal on the pins of abi.ts (percolator-lean f55ecf6: percolator_vault only),
# on a FRESH round-10 mirror shaped like mainnet today (lean-devnet/f55ecf6/manifest-r10-mirror.json: the six live round-10
# ELFs = /home/ubuntu/build-tree/e9d9b6f, its own test USDC mint — nobody else moves it).
#   r11.sh deploy <log>              the mirror: the six live round-10 ELFs from the pristine round-10 client copy
#   r11.sh old <log> <cmd> [args]    a command run in the round-10 client copy on the mirror (canary, keepers start / stop)
#   r11.sh third <log> <args>        lean-devnet/f55ecf6/r11-third.ts (the third party of the STOP proofs; round-10 client)
#   r11.sh run <log> <script> [args] a script of THIS checkout on the mirror (R9_MANIFEST overridable)
#   r11.sh runnew <log> <script> [args]  a script of THIS checkout on the NEW (round-11) manifest
#   r11.sh migrate <log> [args]      scripts/lean-mainnet-r11-migrate.ts --devnet [args]
#   r11.sh keepers <log> start|stop  keepers + liquidator of THIS checkout on the NEW manifest
# Output (masked) is tee'd to lean-devnet/f55ecf6/r11/<log>.txt. Extra env is passed through.
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
OLDC=/home/ubuntu/build-tree/staging/cli-93d4fa0
D="$WT/lean-devnet/f55ecf6"; mkdir -p "$D/r11"
export R9_KEY_DIR="${R11M_KEYS:-$HOME/.config/solana/lean-f55ecf6-r10mirror-devnet}"
MIRROR="${R11M_MIRROR:-$D/manifest-r10-mirror.json}"; NEWM="${R11M_NEW:-$D/manifest-v8-devnet.json}"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
CMD="$1"; LOG="$D/r11/$2.txt"; shift 2
case "$CMD" in
  deploy)
    cd "$OLDC"
    P="${PRIZE_USD:-250}"
    V2_KEY_DIR="$R9_KEY_DIR" V2_MANIFEST="$MIRROR" V2_BUILD_DIR=/home/ubuntu/build-tree/e9d9b6f/percolator-lean/build V2_ROUND=10 IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 \
      INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=300 VAULT_LOCKUP_SLOTS=150 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 \
      PRIZE_USD="$P" BUFFER_USD="$P" LIQ_LAYOUT=shared LIQ_USD=80 SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask | tee "$LOG" ;;
  old)
    cd "$OLDC"
    R9_MANIFEST="$MIRROR" R9_SCRATCH=/tmp/lean-r11-old CANARY_MANIFEST="$MIRROR" CANARY_KEY_DIR="$R9_KEY_DIR" SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" "$@" 2>&1 | mask | tee "$LOG" ;;
  third)
    R11_MIRROR="$MIRROR" SOLANA_RPC_URL="$RPC" npx tsx "$D/r11-third.ts" "$@" 2>&1 | mask | tee "$LOG" ;;
  run)
    R9_MANIFEST="${R9_MANIFEST:-$MIRROR}" scripts/lean-r9-devnet.sh run "$@" 2>&1 | tee "$LOG" ;;
  runnew)
    R9_MANIFEST="$NEWM" LEAN_MANIFEST="$NEWM" scripts/lean-r9-devnet.sh run "$@" 2>&1 | tee "$LOG" ;;
  keepers)
    R9_SCRATCH=/tmp/lean-r11-new R9_MANIFEST="$NEWM" scripts/lean-r9-devnet.sh "$@" 2>&1 | mask | tee "$LOG" ;;
  migrate)
    export R11_MANIFEST="$MIRROR" R11_NEW_MANIFEST="$NEWM" R11_KEY_DIR="$R9_KEY_DIR"
    export R11_INS_DELAY_SLOTS=300 R11_BUF_DELAY_SLOTS=300 R11_VAULT_LOCKUP_SLOTS=150 R11_VAULT_DELAY_SLOTS=300 R11_AMM_COOLDOWN_SLOTS=300
    export R11_LIQ_HEALTH=/tmp/lean-r11-new/liquidator-$(basename "$NEWM" .json).health.json
    SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r11-migrate.ts --devnet "$@" 2>&1 | mask | tee "$LOG" ;;
  *) echo "usage: r11.sh deploy|old|third|run|runnew|migrate|keepers <log> ..." >&2; exit 64 ;;
esac
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
