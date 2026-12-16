#!/usr/bin/env bash
# MAINNET DRY of scripts/lean-mainnet-r16-migrate.ts (reads and simulates only; no --live, no CONFIRM_MAINNET), clean env.
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
OUT="${1:-$WT/lean-devnet/r16-rehearsal-85709e4/mainnet-dry.txt}"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
{
  echo "# $(date -u +%FT%TZ) MAINNET DRY (read / simulate only); branch HEAD $(git -C "$WT" rev-parse --short HEAD); lean-mainnet-r16-migrate.ts sha256 $(sha256sum scripts/lean-mainnet-r16-migrate.ts | cut -c1-16); key dir ~/.config/solana/lean-v2-85709e4 before: $([ -e "$HOME/.config/solana/lean-v2-85709e4" ] && echo EXISTS || echo absent)"
  env -u R16_MANIFEST -u R16_NEW_MANIFEST -u R16_KEY_DIR -u R16_STATE -u SOLANA_RPC_URL -u LEAN_RPC_URL -u LEAN_MANIFEST -u CONFIRM_MAINNET timeout 590 npx tsx scripts/lean-mainnet-r16-migrate.ts 2>&1
  echo "exit=$?; key dir after: $([ -e "$HOME/.config/solana/lean-v2-85709e4" ] && echo EXISTS || echo absent)"
} | mask > "$OUT"
