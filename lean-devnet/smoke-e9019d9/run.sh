#!/usr/bin/env bash
# DEVNET ONLY. run.sh new|ctl <suite> -> logs/<suite>-<label>.txt (masked).
# new = e9019d9 core d43c661b (128,688 B) + reward 166d9b2d (38,768 B); ctl = b524fb4 core 23910543 (128,640 B) + reward db6e906d
# (38,720 B). SMOKE_CTLCORE (the control core) is passed to both labels: rew.ts makes its dexes on it. Separate funders per label.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); K="$HOME/.config/solana/lean-e9019d9-smoke-devnet"
CTLCORE=6Um9Qyu6eCS1o5XajfvpWHww2iJdGx3hUkYJBu6Y97eH
case "$1" in
  new) CORE=C3AamZypx1ebA56vEU7JTCBjHhBoAp3TL7TxVj5Ythyi; REW=B9pHkDpuDyvKhSdPCR8r3cLaVLohr1mxV5xtZjWVUXxC; E=/home/ubuntu/build-tree/frozen-e9019d9; LEN=128688; F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json" ;;
  ctl) CORE=$CTLCORE; REW=CWkjtF9SGe8zAThmeFkYKf7ebxBYP2NUirMKuSUxvLx2; E=/home/ubuntu/build-tree/frozen-b524fb4; LEN=128640; F="$K/funder-ctl.json" ;;
  *) echo "usage: run.sh new|ctl <suite>" >&2; exit 64 ;;
esac
SHA=$(sha256sum $E/percolator.so | cut -d' ' -f1); RSHA=$(sha256sum $E/reward_module.so | cut -d' ' -f1); RLEN=$(stat -c%s $E/reward_module.so)
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$(curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | sed -E 's/.*"result":"([^"]+)".*/\1/')" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
mkdir -p "$D/logs"; S=$2
cd /home/ubuntu/percolator-cli
SMOKE_LABEL=$1 SMOKE_CORE=$CORE SMOKE_SHA=$SHA SMOKE_LEN=$LEN SMOKE_REWARD=$REW SMOKE_RSHA=$RSHA SMOKE_RLEN=$RLEN SMOKE_CTLCORE=$CTLCORE SMOKE_FUNDER="$F" SMOKE_OUT="$D" SOLANA_RPC_URL="$RPC" \
  nice npx tsx "$D/$S.ts" 2>&1 | sed -u -E 's/api-key=[^ &"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' | tee "$D/logs/$S-$1.txt"
