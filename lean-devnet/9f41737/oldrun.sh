#!/usr/bin/env bash
# run a script of the pristine OLD client copy against the devnet mirror; masked output, tee'd to $LOG when set
set -uo pipefail
WT=/home/ubuntu/percolator-cli/.claude/worktrees/agent-a2928829c537baa1c
cd /home/ubuntu/build-tree/staging/cli-911f3c5-reward
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
export R9_MANIFEST="${R9_MANIFEST:-$WT/lean-devnet/9f41737/manifest-r8-mirror.json}"
export R9_KEY_DIR="${R9_KEY_DIR:-$HOME/.config/solana/lean-9f41737-inplace-devnet}"
if [ -n "${LOG:-}" ]; then
  SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" npx tsx "$@" 2>&1 | mask | tee -a "$LOG"
else
  SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" npx tsx "$@" 2>&1 | mask
fi
exit "${PIPESTATUS[0]}"
