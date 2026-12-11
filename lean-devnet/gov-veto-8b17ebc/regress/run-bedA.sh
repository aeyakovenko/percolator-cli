#!/usr/bin/env bash
# DEVNET ONLY. Regression of the 2728492 governance + genesis flow on percolator-lean 8b17ebc: a read-only SNAPSHOT of
# worktree agent-a31977343bca1428a (its src/ + scripts/, round-9-ABI client for bed A), with
# scripts/_incentive-smoke-gov.ts patched for the 8b17ebc sizes (cfg 200 B, target 144 B), run against bed A of the
# "incentives, fast" smoke with the two 8b17ebc programs deployed by scripts/_gov-veto-devnet.ts (ids in
# $OUT/gov-8b17ebc.json).
#   run-bedA.sh <log> <phase>          phase: gov | genesis   (GOV_REV=8b17ebc)
#   run-bedA.sh <log> keepers start|stop
set -uo pipefail
SNAP=$(cd "$(dirname "$0")" && pwd); cd "$SNAP"
WT=/home/ubuntu/percolator-cli/.claude/worktrees/agent-a3da5b037dac0dda9
OUT="$WT/lean-devnet/gov-veto-8b17ebc/regress"; mkdir -p "$OUT/logs"
LOG="$OUT/logs/$1.txt"; shift
export R9_MANIFEST=/home/ubuntu/percolator-cli/.claude/worktrees/agent-a31977343bca1428a/lean-devnet/incentive-smoke/manifest-a.json
export R9_KEY_DIR="$HOME/.config/solana/lean-incentive-smoke-devnet" V2_KEY_DIR="$HOME/.config/solana/lean-incentive-smoke-devnet"
export R9_SCRATCH="$SNAP/scr-a" IS_OUT="$OUT" IS_BED=a GOV_REV=8b17ebc; mkdir -p "$R9_SCRATCH"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
{
  echo "### $(date -u +%FT%TZ) $*"
  case "$1" in
    keepers) case "$2" in start) scripts/lean-r9-devnet.sh start "$OUT/keepers-a" ;; stop) scripts/lean-r9-devnet.sh stop ;; esac ;;
    *) SOLANA_RPC_URL="$RPC" npx tsx scripts/_incentive-smoke-devnet.ts "$@" ;;
  esac
  echo "### exit $?"
} 2>&1 | mask | tee "$LOG"
