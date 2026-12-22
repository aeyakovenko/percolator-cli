#!/usr/bin/env bash
# DEVNET ONLY. run.sh deploy|test|close new|ctl. new = incentives bd8bc771 (0406e88), ctl = incentives 4fc407a4 (fb56c7c). No other program is needed.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); K="$HOME/.config/solana/lean-0406e88-smoke-devnet"; S=/home/ubuntu/.local/agave-latest/bin/solana
case "$2" in
  new) SO=/home/ubuntu/build-tree/frozen-0406e88/incentives_module.so; F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json"; W=bd8bc77198694e2cc61d11fa8f47db2bf57822ebf00b0232c9b336f37ff55d08 ;;
  ctl) SO=/home/ubuntu/build-tree/frozen-fb56c7c/incentives_module.so; F="$K/funder-ctl.json"; W=4fc407a4b1f345e4b75f1a47e54785d0bbde15d1c88465f23157016cbc02b8e5 ;;
  *) exit 64 ;;
esac
[ "$(sha256sum "$SO" | cut -d' ' -f1)" = "$W" ] || { echo "wrong sha256 of $SO" >&2; exit 3; }
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$(curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | sed -E 's/.*"result":"([^"]+)".*/\1/')" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
M() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g'; }
case "$1" in
  deploy) "$D/deploy.sh" "inc-$2" "$SO" "$K/inc-$2.json" "$K/buf-inc-$2.json" "$F" > "$D/logs/deploy-inc-$2.txt" 2>&1 ;;
  test) cd /home/ubuntu/percolator-cli
    SMOKE_LABEL=$2 SMOKE_CORE=$($S address -k "$K/inc-$2.json") SMOKE_RSHA=$W SMOKE_RLEN=$(stat -c%s "$SO") SMOKE_FUNDER="$F" SMOKE_OUT="$D" SOLANA_RPC_URL="$RPC" \
      nice npx tsx "$D/inc.ts" 2>&1 | M | grep --line-buffered -v 'npm warn' > "$D/logs/inc-$2.txt" ;;
  close) { echo "== $(date -u +%FT%TZ) close inc-$2"; $S -u "$RPC" -k "$F" program close "$($S address -k "$K/inc-$2.json")" --bypass-warning --commitment confirmed; } 2>&1 | M >> "$D/logs/close.txt" ;;
esac
