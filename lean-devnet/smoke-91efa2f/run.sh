#!/usr/bin/env bash
# DEVNET ONLY. run.sh new|ctl [withdraw|deposits|smoke|w0] -> logs/<script>-<label>.txt (masked). Helius devnet RPC from ~/.helius.
# new and ctl run off SEPARATE fresh devnet funders so balance / rent checks never mix.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); K="$HOME/.config/solana/lean-91efa2f-smoke-devnet"
case "$1" in
  new) CORE=3w4LDCSN6ERnjU9qYHFv9jZ2MUrwd4phMrSAd2phDmFt; SHA=$(sha256sum "$D/elf/percolator.so" | cut -d' ' -f1); LEN=$(stat -c%s "$D/elf/percolator.so"); F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json" ;;
  ctl) CORE=Pf3zQaDXX4Vin7X8xPnMH89EuD7BXCgk6JUjL4AjqjY; SHA=e6438d278fee7442f8416bfac3b727ddec6a33c37faa09e819d691e022912d67; LEN=115280; F="$K/funder-ctl.json" ;;
  *) echo "usage: run.sh new|ctl [withdraw|deposits|smoke|w0]" >&2; exit 64 ;;
esac
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$(curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | sed -E 's/.*"result":"([^"]+)".*/\1/')" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
mkdir -p "$D/logs"; S=${2:-withdraw}
cd /home/ubuntu/percolator-cli
SMOKE_LABEL=$1 SMOKE_CORE=$CORE SMOKE_SHA=$SHA SMOKE_LEN=$LEN SMOKE_FUNDER="$F" SMOKE_OUT="$D" SOLANA_RPC_URL="$RPC" \
  nice npx tsx "$D/$S.ts" 2>&1 | sed -u -E 's/api-key=[^ &"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' | tee "$D/logs/$S-$1.txt"
