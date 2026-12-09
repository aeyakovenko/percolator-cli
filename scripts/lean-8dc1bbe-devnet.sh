#!/usr/bin/env bash
# DEVNET ONLY. percolator-lean 8dc1bbe (insurance_module #35 / #36): the devnet runs behind lean-devnet/8dc1bbe/README.md.
#   scripts/lean-8dc1bbe-devnet.sh mirror     an 08abab6 deployment in the mainnet layout up to the markets (programs, DEX,
#                                             BTC / ETH markets, their module pools at cooldown 0 and our receipts) — the
#                                             stand-in for the live round 5 -> lean-devnet/8dc1bbe/inplace/manifest-08abab6-mirror.json
#   scripts/lean-8dc1bbe-devnet.sh inplace <pre|upgrade|post|rollback|after>
#                                             the in-place-upgrade rehearsal on the mirror (ONLY its insurance_module is
#                                             upgraded to 8dc1bbe, then rolled back): scripts/_lean-8dc1bbe-ins-devnet.ts
#   scripts/lean-8dc1bbe-devnet.sh fresh      a fresh 8dc1bbe deployment up to the markets (3-seed pools, signed receipts)
#                                             -> lean-devnet/8dc1bbe/manifest-v2-devnet.json
#   scripts/lean-8dc1bbe-devnet.sh smoke      the 8dc1bbe module smoke on the fresh deployment (same script, phase fresh)
#   scripts/lean-8dc1bbe-devnet.sh run <script.ts> [args]   any devnet script with the Helius devnet RPC
# The RPC is the Helius devnet endpoint; its key is read from ~/.helius into the URL only and masked in every output.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
D=lean-devnet/8dc1bbe
export SOLANA_RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
export LEAN_RPC_URL="$SOLANA_RPC_URL"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
# the funded round-5 markets: $555.73 of insurance through the module (cooldown 0) + a $555.73 donate-only buffer, front cap 5000
LAYOUT=(PRIZE_USD=555.73 LIQ_USD=80 LIQ_LAYOUT=shared BUFFER_USD=555.73 BUFFER_AUTH=none PRIZE_LAYOUT=pairs PRIZE_LEVERAGE=2 AMM_CAPS=prize INS_COOLDOWN_SLOTS=0 V2_STOP_AFTER=markets)
MIRROR_KEYS="$HOME/.config/solana/lean-8dc1bbe-inplace-devnet"; MIRROR_MANI="$REPO/$D/inplace/manifest-08abab6-mirror.json"
FRESH_KEYS="$HOME/.config/solana/lean-8dc1bbe-devnet"; FRESH_MANI="$REPO/$D/manifest-v2-devnet.json"
case "${1:-}" in
  mirror)
    mkdir -p "$D/inplace"
    env "${LAYOUT[@]}" V2_REV=08abab6 V2_DEVNET_KEY_DIR="$MIRROR_KEYS" V2_MANIFEST="$MIRROR_MANI" npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask ;;
  inplace)
    INS_MANIFEST="$MIRROR_MANI" INS_KEY_DIR="$MIRROR_KEYS" INS_OUT="$REPO/$D/inplace/rehearsal.json" npx tsx scripts/_lean-8dc1bbe-ins-devnet.ts "${2:?pre|upgrade|post|rollback|after}" 2>&1 | mask ;;
  fresh)
    env "${LAYOUT[@]}" V2_REV=8dc1bbe V2_DEVNET_KEY_DIR="$FRESH_KEYS" V2_MANIFEST="$FRESH_MANI" npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask ;;
  smoke)
    INS_MANIFEST="$FRESH_MANI" INS_KEY_DIR="$FRESH_KEYS" INS_OUT="$REPO/$D/proof/smoke-8dc1bbe.json" npx tsx scripts/_lean-8dc1bbe-ins-devnet.ts fresh 2>&1 | mask ;;
  run)
    shift; npx tsx "$@" 2>&1 | mask ;;
  *) echo "usage: $0 mirror | inplace <pre|upgrade|post|rollback|after> | fresh | smoke | run <script.ts> [args]" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
