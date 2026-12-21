#!/usr/bin/env bash
# DEVNET ONLY. run.sh new|ctl -> logs/gov-<label>.txt (masked). Separate fresh funders per program. Helius devnet RPC from ~/.helius.
set -uo pipefail
G=$(cd "$(dirname "$0")" && pwd); K="$HOME/.config/solana/lean-9164c2e-smoke-devnet"
case "$1" in
  new) P=CMkJjgZZ6YezfzR8nJU2pbgBuePutGcmr2ADmRbE8Z31; SHA=327b50f73c69a0795c0c1b4a99bd7e2bc39ed4fb64d8c2bc4b1e0a3e7f8a7c20; F="$K/gov-funder-new.json"; ELF=/home/ubuntu/build-tree/frozen-9164c2e/governance_module.so ;;
  ctl) P=2ivNt4B187tqKcVFFWqu5G1pM1qkwBw8QL7P1Yokpvu4; F="$K/gov-funder-ctl.json"; ELF=/home/ubuntu/build-tree/frozen-91efa2f/governance_module.so ;;
  *) echo "usage: run.sh new|ctl" >&2; exit 64 ;;
esac
SHA=$(sha256sum "$ELF" | cut -d' ' -f1); LEN=$(stat -c%s "$ELF")
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$(curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | sed -E 's/.*"result":"([^"]+)".*/\1/')" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
mkdir -p "$G/logs"; cd /home/ubuntu/percolator-cli
GOV_PERIOD=${GOV_PERIOD:-250} GOV_LABEL=$1 GOV_PROGRAM=$P GOV_SHA=$SHA GOV_LEN=$LEN GOV_FUNDER="$F" GOV_OUT="$G" SOLANA_RPC_URL="$RPC" \
  nice npx tsx "$G/gov.ts" 2>&1 | sed -u -E 's/api-key=[^ &"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' | tee "$G/logs/gov-$1.txt"
