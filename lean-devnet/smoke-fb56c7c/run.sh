#!/usr/bin/env bash
# DEVNET ONLY. run.sh new|ctl -> logs/rew-<label>.txt (masked). Same Core (fb56c7c) for both; new = reward fc30e969, ctl = reward 166d9b2d.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); K="$HOME/.config/solana/lean-fb56c7c-smoke-devnet"; A="/home/ubuntu/.local/agave-latest/bin/solana address -k"
E=/home/ubuntu/build-tree/frozen-fb56c7c; CORE=$($A $K/core.json)
case "$1" in
  new) RE=$E; F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json" ;;
  ctl) RE=/home/ubuntu/build-tree/frozen-e9019d9; F="$K/funder-ctl.json" ;;
  *) exit 64 ;;
esac
SO=$RE/reward_module.so
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$(curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | sed -E 's/.*"result":"([^"]+)".*/\1/')" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
cd /home/ubuntu/percolator-cli
SMOKE_LABEL=$1 SMOKE_CORE=$CORE SMOKE_CTLCORE=$CORE SMOKE_REWARD=$($A $K/rew-$1.json) SMOKE_RSHA=$(sha256sum $SO | cut -d' ' -f1) SMOKE_RLEN=$(stat -c%s $SO) SMOKE_FUNDER="$F" SMOKE_OUT="$D" SOLANA_RPC_URL="$RPC" \
  nice npx tsx "$D/rew.ts" 2>&1 | sed -u -E 's/api-key=[^ &"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' > "$D/logs/rew-$1.txt"
