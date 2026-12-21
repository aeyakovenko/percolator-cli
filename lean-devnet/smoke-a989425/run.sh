#!/usr/bin/env bash
# DEVNET ONLY. run.sh new|ctl|new2|ctl2 <suite: hdr (new2/ctl2)|amm|liq|keeper|trade|payouts|withdraw|deposits|smoke|w0> -> logs/<suite>-<label>.txt (masked).
# new = a989425 core (8f8b9266, 118,432 B), ctl = de9dd95 core (a505c801, 118,344 B). Helius devnet RPC from ~/.helius.
# new and ctl run off SEPARATE devnet funders so balance / rent checks never mix. amm / keeper read aux.json.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); K="$HOME/.config/solana/lean-a989425-smoke-devnet"
case "$1" in
  new) CORE=8vj1rFtU5vpUReJkrcTfGo8oMzWs1FrrefR15LRBU9a9; SHA=$(sha256sum /home/ubuntu/build-tree/frozen-a989425/percolator.so | cut -d' ' -f1); LEN=118432; F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json" ;;
  ctl) CORE=DkkzMVA2rFZK3ng4ZCgmmesq1hLnbtPLJoRh3MpegbFJ; SHA=$(sha256sum /home/ubuntu/build-tree/frozen-de9dd95/percolator.so | cut -d' ' -f1); LEN=118344; F="$K/funder-ctl.json" ;;
  new2) CORE=BKEWHM1BCYUheMrp5crkvrz67mmmzPMTt3uL9Gc6A1Bv; SHA=$(sha256sum /home/ubuntu/build-tree/frozen-a989425/percolator.so | cut -d' ' -f1); LEN=118432; F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json" ;;   # delta run (hdr), fresh ids
  ctl2) CORE=BZzj3L3jBNjdCDa6fJsRhyXxVHZqF15gKbBrtwiweajT; SHA=$(sha256sum /home/ubuntu/build-tree/frozen-de9dd95/percolator.so | cut -d' ' -f1); LEN=118344; F="$K/funder-ctl.json" ;;
  *) echo "usage: run.sh new|ctl|new2|ctl2 <suite>" >&2; exit 64 ;;
esac
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$(curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | sed -E 's/.*"result":"([^"]+)".*/\1/')" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
mkdir -p "$D/logs"; S=${2:-amm}
cd /home/ubuntu/percolator-cli
SMOKE_LABEL=$1 SMOKE_CORE=$CORE SMOKE_SHA=$SHA SMOKE_LEN=$LEN SMOKE_FUNDER="$F" SMOKE_OUT="$D" SOLANA_RPC_URL="$RPC" \
  nice npx tsx "$D/$S.ts" 2>&1 | sed -u -E 's/api-key=[^ &"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' | tee "$D/logs/$S-$1.txt"
