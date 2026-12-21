#!/usr/bin/env bash
# DEVNET ONLY. td.sh new|ctl -> logs/teardown-<label>.txt: unwind every account the label's core owns (teardown.ts).
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); . "$D/env.sh"
case "$1" in
  new) CORE=$($S address -k "$K/core-new.json"); FF="$F" ;;
  ctl) CORE=$($S address -k "$K/core-ctl.json"); FF="$FC" ;;
  *) echo "usage: td.sh new|ctl" >&2; exit 64 ;;
esac
cd "$D/../.."
KEYDIR="$K" SMOKE_LABEL=$1 SMOKE_CORE=$CORE SMOKE_FUNDER="$FF" SMOKE_OUT="$D" SOLANA_RPC_URL="$RPC" TD_MAXWAIT_S=${TD_MAXWAIT_S:-900} \
  nice /home/ubuntu/percolator-cli/node_modules/.bin/tsx "$D/teardown.ts" 2>&1 | mask | grep --line-buffered -v 'npm warn' | tee -a "$D/logs/teardown-$1.txt"
