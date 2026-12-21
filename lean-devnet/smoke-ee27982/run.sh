#!/usr/bin/env bash
# DEVNET ONLY. run.sh new|ctl [trade|payouts|withdraw|deposits|smoke|w0] -> logs/<script>-<label>.txt (masked). Helius devnet RPC from ~/.helius.
# new and ctl run off SEPARATE fresh devnet funders so balance / rent checks never mix.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); K="$HOME/.config/solana/lean-ee27982-smoke-devnet"
case "$1" in
  new) CORE=7hWuU63yEmmKD58fBD8jVBdJyCoFvZ9DQJjV67sdyxSu; SHA=$(sha256sum "$D/elf/percolator.so" | cut -d' ' -f1); LEN=$(stat -c%s "$D/elf/percolator.so"); F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json" ;;
  ctl) CORE=FFmyuMSWHZcKU9PzP54Mh1YP5jzkHLtioKDMfq8i9pdc; SHA=72d6df2097ab6b8b134720c9de59e6582422aed08d75947fb74ab62d762d28fa; LEN=115184; F="$K/funder-ctl.json" ;;
  *) echo "usage: run.sh new|ctl [trade|payouts|withdraw|deposits|smoke|w0]" >&2; exit 64 ;;
esac
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$(curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | sed -E 's/.*"result":"([^"]+)".*/\1/')" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
mkdir -p "$D/logs"; S=${2:-withdraw}
cd /home/ubuntu/percolator-cli
SMOKE_LABEL=$1 SMOKE_CORE=$CORE SMOKE_SHA=$SHA SMOKE_LEN=$LEN SMOKE_FUNDER="$F" SMOKE_OUT="$D" SOLANA_RPC_URL="$RPC" \
  nice npx tsx "$D/$S.ts" 2>&1 | sed -u -E 's/api-key=[^ &"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' | tee "$D/logs/$S-$1.txt"
