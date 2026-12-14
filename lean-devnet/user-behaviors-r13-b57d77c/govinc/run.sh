#!/usr/bin/env bash
# DEVNET ONLY. run.sh deploy|gov|inc -> scripts/_ubr13-govinc-devnet.ts; log govinc/<phase>-<tag>.log (RPC key masked)
set -uo pipefail
B=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$B/../../.." && pwd); cd "$REPO"
export SOLANA_RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
npx tsx scripts/_ubr13-govinc-devnet.ts "$@" 2>&1 | sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn' | tee -a "$B/$1-${UB4_TAG:-a}.log"
