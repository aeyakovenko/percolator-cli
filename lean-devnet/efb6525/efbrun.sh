#!/usr/bin/env bash
# DEVNET ONLY: the efb6525-vs-f09ce3f stack of scripts/_r9-efb-devnet.ts (own key dir, own percolator / dex / market)
#   efbrun.sh deploy          the four new programs (efb6525 ELFs) at the key dir's ids (skips one that exists)
#   efbrun.sh ts <args>       scripts/_r9-efb-devnet.ts <args>
#   efbrun.sh upgrade-f09     IN PLACE: the f09ce3f vault + matcher programs of the key dir -> efb6525
set -uo pipefail
WT=/home/ubuntu/percolator-cli/.claude/worktrees/agent-a2928829c537baa1c
cd "$WT"
export R9V_KEY_DIR="$HOME/.config/solana/lean-f09ce3f-vaultport-devnet"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
SOLANA="$HOME/.local/agave-latest/bin/solana"
B=/home/ubuntu/build-tree/efb6525/percolator-lean/build
S=/tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
case "${1:-}" in
  deploy)
    for P in percolator oracle_adapter oracle_amm_matcher percolator_vault; do
      ELF="$B/$P.so"; K="$R9V_KEY_DIR/efb-$P-keypair.json"; ID=$("$SOLANA" address -k "$K")
      echo "== efb-$P $ID ($(stat -c %s "$ELF") B, sha256 $(sha256sum "$ELF" | cut -d' ' -f1))"
      if "$SOLANA" program show "$ID" -u "$RPC" >/dev/null 2>&1; then echo "already deployed"; else
        "$SOLANA" program deploy "$ELF" --program-id "$K" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1 | grep -E '^(Program Id|Signature|Error|error)'; fi
      "$SOLANA" program show "$ID" -u "$RPC" | grep -E 'Authority|Data Length|Last Deployed'
    done 2>&1 | mask ;;
  upgrade-f09)
    for P in percolator_vault oracle_amm_matcher; do
      ELF="$B/$P.so"; ID=$("$SOLANA" address -k "$R9V_KEY_DIR/$P-keypair.json"); LEN=$(stat -c %s "$ELF"); SHA=$(sha256sum "$ELF" | cut -d' ' -f1)
      echo "== $P $ID -> efb6525 ($LEN B, sha256 $SHA) at $(date -u +%FT%TZ)"
      CUR=$("$SOLANA" program show "$ID" -u "$RPC" | awk '/Data Length/ {print $3}'); echo "code space now: $CUR B"
      if [ "$LEN" -gt "$CUR" ]; then ADD=$((LEN - CUR)); [ "$ADD" -lt 10240 ] && ADD=10240; echo "extend by $ADD B (needed $((LEN - CUR)))"; "$SOLANA" program extend "$ID" "$ADD" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1 | grep -E '^(Extended|Error|error)'; fi
      OUT=$("$SOLANA" program write-buffer "$ELF" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1); echo "$OUT" | grep -E '^(Buffer|Error|error)'
      BUFID=$(echo "$OUT" | awk '/^Buffer:/ {print $2}')
      "$SOLANA" program upgrade "$BUFID" "$ID" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1 | grep -E '^(Program Id|Signature|Error|error)'
      "$SOLANA" program dump "$ID" "$S/efbprog-$P.bin" -u "$RPC" >/dev/null 2>&1
      echo "on chain now: first $LEN B sha256 $(head -c "$LEN" "$S/efbprog-$P.bin" | sha256sum | cut -d' ' -f1); non-zero bytes after the ELF: $(tail -c +$((LEN + 1)) "$S/efbprog-$P.bin" | tr -d '\0' | wc -c)"
    done 2>&1 | mask ;;
  ts) shift; SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" npx tsx scripts/_r9-efb-devnet.ts "$@" 2>&1 | mask ;;
  *) echo "usage: deploy | ts <args> | upgrade-f09" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
