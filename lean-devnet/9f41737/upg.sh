#!/usr/bin/env bash
# DEVNET ONLY: in-place upgrade / rollback of one mirror program (my own copy of lean-r9-devnet.sh upgrade:
# ExtendProgram needs >= 10,240 B per call on agave 4.x; no solana-keygen on this box, so the CLI makes the buffer key)
set -uo pipefail
P="${1:?program}"; REV="${2:?rev}"
KEYS="$HOME/.config/solana/lean-9f41737-inplace-devnet"
ELF="/home/ubuntu/build-tree/$REV/percolator-lean/build/$P.so"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
SOLANA="$HOME/.local/agave-latest/bin/solana"
S=/tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g'; }
ID=$("$SOLANA" address -k "$KEYS/$P-keypair.json"); LEN=$(stat -c %s "$ELF"); SHA=$(sha256sum "$ELF" | cut -d' ' -f1)
{
  echo "== $P $ID -> $REV ($LEN B, sha256 $SHA) at $(date -u +%FT%TZ)"
  CUR=$("$SOLANA" program show "$ID" -u "$RPC" | awk '/Data Length/ {print $3}')
  echo "code space now: $CUR B"
  if [ "$LEN" -gt "$CUR" ]; then
    ADD=$((LEN - CUR)); [ "$ADD" -lt 10240 ] && ADD=10240
    echo "extend by $ADD B (needed $((LEN - CUR)); ExtendProgram takes >= 10240)"
    "$SOLANA" program extend "$ID" "$ADD" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1 | grep -E '^(Extended|Error|error)'
  fi
  OUT=$("$SOLANA" program write-buffer "$ELF" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1); echo "$OUT" | grep -E '^(Buffer|Error|error)'
  BUFID=$(echo "$OUT" | awk '/^Buffer:/ {print $2}')
  "$SOLANA" program dump "$BUFID" "$S/buffer-$P.bin" -u "$RPC" >/dev/null 2>&1
  echo "buffer $BUFID: first $LEN B sha256 $(head -c "$LEN" "$S/buffer-$P.bin" | sha256sum | cut -d' ' -f1) (local ELF $SHA)"
  "$SOLANA" program upgrade "$BUFID" "$ID" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1 | grep -E '^(Program Id|Signature|Error|error)'
  "$SOLANA" program dump "$ID" "$S/prog-$P.bin" -u "$RPC" >/dev/null 2>&1
  echo "on chain now: first $LEN B sha256 $(head -c "$LEN" "$S/prog-$P.bin" | sha256sum | cut -d' ' -f1); non-zero bytes after the ELF: $(tail -c +$((LEN + 1)) "$S/prog-$P.bin" | tr -d '\0' | wc -c)"
  "$SOLANA" program show "$ID" -u "$RPC" | grep -E 'Authority|Data Length|Last Deployed'
} 2>&1 | mask
