#!/usr/bin/env bash
# DEVNET ONLY. run.sh new|ctl <suite> -> logs/<suite>-<label>.txt (masked).
#   new = frozen-97abf93 core a162bb5c (130,528 B) at 9rGgob..; ctl = frozen-fb14c64 core 69f85b93 (128,592 B) at 7QK8cu..
# Adapter / matcher / feed are shared (aux.json). Separate funders per label. Every suite runs with capture.mjs preloaded: each
# Keypair.generate() secret is appended (mode 600) to $K/capture-<suite>-<label>.jsonl so teardown can sign as the throwaway owners.
# v265 additionally persists its own signer keys under $K/keys-<label>/<pubkey>.json.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); . "$D/env.sh"
case "$1" in
  new) CORE=$($S address -k "$K/core-new.json"); E=$NEW; FF="$F" ;;
  ctl) CORE=$($S address -k "$K/core-ctl.json"); E=$CTL; FF="$FC" ;;
  *) echo "usage: run.sh new|ctl <suite>" >&2; exit 64 ;;
esac
SHA=$(sha256sum $E/percolator.so | cut -d' ' -f1); LEN=$(stat -c%s $E/percolator.so)
mkdir -p "$D/logs"; SU=$2
cd "$D/../.."   # the worktree root; @solana/* resolve from the parent checkout's node_modules
CAPTURE_FILE="$K/capture-$SU-$1.jsonl" V_KEYS="$K/keys-$1" NODE_OPTIONS="--import=file://$D/capture.mjs" \
SMOKE_LABEL=$1 SMOKE_CORE=$CORE SMOKE_SHA=$SHA SMOKE_LEN=$LEN SMOKE_FUNDER="$FF" SMOKE_OUT="$D" SOLANA_RPC_URL="$RPC" \
  nice /home/ubuntu/percolator-cli/node_modules/.bin/tsx "$D/$SU.ts" 2>&1 | mask | grep --line-buffered -v 'npm warn' | tee "$D/logs/$SU-$1.txt"
