#!/usr/bin/env bash
# DEVNET ONLY. run.sh new|ctl [deposits|smoke] -> logs/<script>-<label>.txt (masked). Helius devnet RPC from ~/.helius.
# Run from anywhere; tsx comes from the main percolator-cli checkout's node_modules.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd)
K="$HOME/.config/solana/lean-a8aa05c-smoke-devnet"; F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json"
case "$1" in
  new) CORE=BbJM5gkceVLoh36mwbh86u1Gx5GS2DQAnwpVWbXA55s2; SHA=$(sha256sum "$D/elf/percolator.so" | cut -d' ' -f1); LEN=$(stat -c%s "$D/elf/percolator.so") ;;
  ctl) CORE=3C4VrJHxMh5aNAVdBXiZ554rs48fnxZDfc3AvgN9bfwj; SHA=5fcad54ff16074ef182889a240cda9772efff5b7be807fa81799b8c832ffc5f3; LEN=115168 ;;
  *) echo "usage: run.sh new|ctl [deposits|smoke]" >&2; exit 64 ;;
esac
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$(curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | sed -E 's/.*"result":"([^"]+)".*/\1/')" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
mkdir -p "$D/logs"; S=${2:-deposits}
cd /home/ubuntu/percolator-cli
SMOKE_LABEL=$1 SMOKE_CORE=$CORE SMOKE_SHA=$SHA SMOKE_LEN=$LEN SMOKE_FUNDER="$F" SMOKE_OUT="$D" SOLANA_RPC_URL="$RPC" \
  nice npx tsx "$D/$S.ts" 2>&1 | sed -u -E 's/api-key=[^ &"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' | tee "$D/logs/$S-$1.txt"
