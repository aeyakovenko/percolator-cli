#!/usr/bin/env bash
# DEVNET ONLY: my own f09ce3f vault + matcher deployment (fresh program ids) on the mirror's percolator / dex
#   newrun.sh deploy          deploy the two f09ce3f ELFs at the key dir's program ids (skips a program that exists)
#   newrun.sh ts <args>       scripts/_r9-vault-newabi-devnet.ts <args> with the env set, masked
set -uo pipefail
WT=/home/ubuntu/percolator-cli/.claude/worktrees/agent-a2928829c537baa1c
cd "$WT"
export R9V_KEY_DIR="$HOME/.config/solana/lean-f09ce3f-vaultport-devnet"
export R9_MANIFEST="$WT/lean-devnet/9f41737/manifest-r8-mirror.json"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
SOLANA="$HOME/.local/agave-latest/bin/solana"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
case "${1:-}" in
  deploy)
    for P in percolator_vault oracle_amm_matcher; do
      ELF="/home/ubuntu/build-tree/f09ce3f/percolator-lean/build/$P.so"; K="$R9V_KEY_DIR/$P-keypair.json"; ID=$("$SOLANA" address -k "$K")
      echo "== $P $ID ($(stat -c %s "$ELF") B, sha256 $(sha256sum "$ELF" | cut -d' ' -f1))"
      if "$SOLANA" program show "$ID" -u "$RPC" >/dev/null 2>&1; then echo "already deployed"; else
        "$SOLANA" program deploy "$ELF" --program-id "$K" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1 | grep -E '^(Program Id|Signature|Error|error)'; fi
      "$SOLANA" program show "$ID" -u "$RPC" | grep -E 'Authority|Data Length|Last Deployed'
    done 2>&1 | mask ;;
  ts) shift; SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" npx tsx scripts/_r9-vault-newabi-devnet.ts "$@" 2>&1 | mask ;;
  *) echo "usage: deploy | ts <args>" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
