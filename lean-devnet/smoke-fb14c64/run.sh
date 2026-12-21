#!/usr/bin/env bash
# DEVNET ONLY. run.sh new|ctl <suite> -> logs/<suite>-<label>.txt (masked).
# new = frozen-fb14c64: core 69f85b93 (128,592 B) + insurance f452cbdc (28,744 B)
# ctl = frozen-e9019d9: core d43c661b (128,688 B) + insurance c4d66534 (28,672 B)
# The other 6 ELFs are byte-identical in both trees; adapter / matcher / feed are deployed once (aux.json). Separate funders per label.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); K="$HOME/.config/solana/lean-fb14c64-smoke-devnet"
case "$1" in
  new) CORE=6ib2aakCRk1VMEU7NiN4WVNUFUemdBT4DUhrWwcbL4Zy; INS=HMYHRTzYSNVGzn1A6eUgVPiQrejfnz9AwBSRbHP9tgZH; E=/home/ubuntu/build-tree/frozen-fb14c64; F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json" ;;
  ctl) CORE=CnwZGohCvdGHA25W27wDvFYhfnRVhNGqcMFW3QS4GZJZ; INS=BiRXj17NsRvbigzVHPMAuzu82i7uhtKbwLqofBpLXWWF; E=/home/ubuntu/build-tree/frozen-e9019d9; F="$K/funder-ctl.json" ;;
  *) echo "usage: run.sh new|ctl <suite>" >&2; exit 64 ;;
esac
SHA=$(sha256sum $E/percolator.so | cut -d' ' -f1); LEN=$(stat -c%s $E/percolator.so)
ISHA=$(sha256sum $E/insurance_module.so | cut -d' ' -f1); ILEN=$(stat -c%s $E/insurance_module.so)
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$(curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | sed -E 's/.*"result":"([^"]+)".*/\1/')" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
mkdir -p "$D/logs"; S=$2
cd "$D/../.."   # the worktree root; @solana/* resolve from the parent checkout's node_modules
SMOKE_LABEL=$1 SMOKE_CORE=$CORE SMOKE_SHA=$SHA SMOKE_LEN=$LEN SMOKE_INS=$INS SMOKE_ISHA=$ISHA SMOKE_ILEN=$ILEN SMOKE_FUNDER="$F" SMOKE_OUT="$D" SOLANA_RPC_URL="$RPC" \
  nice /home/ubuntu/percolator-cli/node_modules/.bin/tsx "$D/$S.ts" 2>&1 | sed -u -E 's/api-key=[^ &"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' | tee "$D/logs/$S-$1.txt"
