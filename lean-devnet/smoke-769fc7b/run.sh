#!/usr/bin/env bash
# DEVNET ONLY. run.sh new|ctl|new2|ctl2 [liq|liq2|keeper|shortside|trade|payouts|withdraw|deposits|smoke|w0] (keeper reads aux.json) -> logs/<script>-<label>.txt (masked). Helius devnet RPC from ~/.helius.
# new and ctl run off SEPARATE fresh devnet funders so balance / rent checks never mix.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); K="$HOME/.config/solana/lean-769fc7b-smoke-devnet"
case "$1" in
  new) CORE=3cuQhKhBCCjAYtTMKwTkEMvkQExRDR4g3feHSTtFXkHX; SHA=$(sha256sum "$D/elf/percolator.so" | cut -d' ' -f1); LEN=$(stat -c%s "$D/elf/percolator.so"); F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json" ;;
  ctl) CORE=6y1vUbeMB3fSPZZmwn5xBnJ9kwqxVJiWbuQpyKkApofy; SHA=5aa8bb9c421dd0b104bb69dfd88ffaa4bcb32355427994bec00307f38fcb99e0; LEN=117680; F="$K/funder-ctl.json" ;;
  new2) CORE=Akk7MaA1vBLWtEUPLppCu8BknfSHiCKuYzNXA1zwQQct; SHA=$(sha256sum "$D/../../../../../../build-tree/frozen-de9dd95/percolator.so" 2>/dev/null | cut -d' ' -f1); LEN=118344; F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json" ;;   # short-side delta run (fresh ids)
  ctl2) CORE=G6SqFRgwUz9dwLbyyhi1WhDutPYVcuHWvKETKhbCzyoJ; SHA=5aa8bb9c421dd0b104bb69dfd88ffaa4bcb32355427994bec00307f38fcb99e0; LEN=117680; F="$K/funder-ctl2.json" ;;
  *) echo "usage: run.sh new|ctl|new2|ctl2 [liq|liq2|keeper|shortside|trade|payouts|withdraw|deposits|smoke|w0] (keeper reads aux.json)" >&2; exit 64 ;;
esac
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$(curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | sed -E 's/.*"result":"([^"]+)".*/\1/')" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
mkdir -p "$D/logs"; S=${2:-withdraw}
cd /home/ubuntu/percolator-cli
SMOKE_LABEL=$1 SMOKE_CORE=$CORE SMOKE_SHA=$SHA SMOKE_LEN=$LEN SMOKE_FUNDER="$F" SMOKE_OUT="$D" SOLANA_RPC_URL="$RPC" \
  nice npx tsx "$D/$S.ts" 2>&1 | sed -u -E 's/api-key=[^ &"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' | tee "$D/logs/$S-$1.txt"
