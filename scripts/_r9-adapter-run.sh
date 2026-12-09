#!/usr/bin/env bash
# DEVNET ONLY. Wrapper of the reward-module in-place upgrade rehearsal: runs ONE step and tees its masked output into
# lean-devnet/efb6525/reward-adapter/logs/<NN-name>.txt.
#   scripts/_r9-reward-run.sh <NN-name> xr <phase> ... the reward script; xa <phase> ... the adapter script (scripts/_r9-adapter-upgrade-devnet.ts)
#   scripts/_r9-reward-run.sh <NN-name> sol <args> ...      the Agave CLI on devnet with the funder key (-u / -k added)
#   scripts/_r9-reward-run.sh <NN-name> sha <file> ...      sha256sum + byte length of local files
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/lean-devnet/efb6525/reward-adapter"
mkdir -p "$OUT/logs"
LOG="$OUT/logs/$1.txt"; shift
KIND="$1"; shift
SOLANA="${SOLANA_CLI:-$HOME/.local/agave-latest/bin/solana}"
URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g'; }
{
  echo "### $(date -u +%FT%TZ) $KIND $*"
  case "$KIND" in
    xr)  (cd "$ROOT" && R9_ELFS="efb6525 (new2)=/home/ubuntu/build-tree/efb6525/percolator-lean/build/reward_module.so" R9_MANIFEST="$OUT/manifest-devnet.json" R9_OUT="$OUT" npx --no-install tsx scripts/_r9-reward-upgrade-devnet.ts "$@") ;;
    xa)  (cd "$ROOT" && R9_MANIFEST="$OUT/manifest-devnet.json" R9_OUT="$OUT" npx --no-install tsx scripts/_r9-adapter-upgrade-devnet.ts "$@") ;;
    sol) echo "\$ solana $* -u <devnet> -k ~/.config/solana/id.json"; "$SOLANA" "$@" -u "$URL" -k "$HOME/.config/solana/id.json" ;;
    sha) for f in "$@"; do echo "$(sha256sum "$f")  $(stat -c %s "$f") B"; done ;;
    *)   echo "unknown kind $KIND"; false ;;
  esac
  echo "### exit $?"
} 2>&1 | grep --line-buffered -v "npm warn" | mask | tee -a "$LOG"
