#!/usr/bin/env bash
# DEVNET ONLY. run.sh new|ctl [smoke|w0]  -> logs/<script>-<label>.txt (masked). Helius devnet RPC from ~/.helius (never printed).
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$D/../.." && pwd); cd "$REPO"
K="$HOME/.config/solana/lean-61e4f58-smoke-devnet"
case "$1" in
  new) CORE=89q4yx68c3SWmJ7C3NycyNkGQ3mSn4fTQs5CTjnwTEmw; SHA=5fcad54ff16074ef182889a240cda9772efff5b7be807fa81799b8c832ffc5f3; LEN=115168 ;;
  ctl) CORE=5xASjehPEuoCYQhvgYQgKdnTpZ6EexfNd66UyvVLnCyn; SHA=a79323f143268571169ff496118d9e8149e0eb942297a40779e5280d0d947e26; LEN=113664 ;;
  *) echo "usage: run.sh new|ctl" >&2; exit 64 ;;
esac
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mkdir -p "$D/logs"
SMOKE_LABEL=$1 SMOKE_CORE=$CORE SMOKE_SHA=$SHA SMOKE_LEN=$LEN SMOKE_FUNDER="$K/funder.json" SMOKE_OUT="$D" SOLANA_RPC_URL="$RPC" \
  nice npx tsx "$D/${2:-smoke}.ts" 2>&1 | sed -u -E 's/api-key=[^ &"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' | tee "$D/logs/${2:-smoke}-$1.txt"
