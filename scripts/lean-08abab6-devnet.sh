#!/usr/bin/env bash
# DEVNET ONLY. percolator-lean 08abab6: the devnet runs behind lean-devnet/08abab6/README.md.
#   scripts/lean-08abab6-devnet.sh fresh      a fresh 08abab6 deployment in the mainnet layout WITH funding (cap 5 bps / 8 h,
#                                             adapter fundingBpsPerStep 1) -> lean-devnet/08abab6/manifest-v2-devnet-r5.json
#   scripts/lean-08abab6-devnet.sh mirror     a 06b4f17 deployment in the mainnet layout (the mirror of the live round 5)
#                                             -> lean-devnet/08abab6/rehearsal/manifest-r5-mirror.json
#   scripts/lean-08abab6-devnet.sh migrate    scripts/lean-mainnet-r5-migrate.ts --devnet on the mirror (in-place upgrade to
#                                             08abab6, funded markets, prizes moved) -> rehearsal/manifest-r5-mirror.funded.json
#   scripts/lean-08abab6-devnet.sh run <script.ts> [args]   any devnet script with the Helius devnet RPC in LEAN_RPC_URL /
#                                             SOLANA_RPC_URL (extra environment is passed through)
# The RPC is the Helius devnet endpoint; its key is read from ~/.helius into the URL only and masked in every output.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
D=lean-devnet/08abab6
export SOLANA_RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
export LEAN_RPC_URL="$SOLANA_RPC_URL"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
LAYOUT=(PRIZE_USD=694.20 LIQ_USD=80 LIQ_LAYOUT=shared BUFFER_USD=694.20 BUFFER_AUTH=none PRIZE_LAYOUT=pairs PRIZE_LEVERAGE=2 AMM_CAPS=prize INS_COOLDOWN_SLOTS=0)
case "${1:-}" in
  fresh)
    env "${LAYOUT[@]}" V2_REV=08abab6 V2_DEVNET_KEY_DIR="$HOME/.config/solana/lean-08abab6-r5-devnet" V2_MANIFEST="$REPO/$D/manifest-v2-devnet-r5.json" \
      npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask ;;
  mirror)
    mkdir -p "$D/rehearsal"
    env "${LAYOUT[@]}" V2_REV=06b4f17 V2_DEVNET_KEY_DIR="$HOME/.config/solana/lean-08abab6-mirror-devnet" V2_MANIFEST="$REPO/$D/rehearsal/manifest-r5-mirror.json" \
      npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask ;;
  migrate)
    MIG_MANIFEST="$REPO/$D/rehearsal/manifest-r5-mirror.json" MIG_KEY_DIR="$HOME/.config/solana/lean-08abab6-mirror-devnet" \
      npx tsx scripts/lean-mainnet-r5-migrate.ts --devnet 2>&1 | mask ;;
  run)
    shift; npx tsx "$@" 2>&1 | mask ;;
  *) echo "usage: $0 fresh | mirror | migrate | run <script.ts> [args]" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
