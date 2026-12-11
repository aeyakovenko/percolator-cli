#!/usr/bin/env bash
# DEVNET ONLY. Wrapper of scripts/_r10-bugcheck-devnet.ts (own stack, key dir ~/.config/solana/lean-9db4c10-vaultport-devnet;
# no manifest, no lock / pause / state file of any other deployment is touched).
#   _r10-bugcheck-devnet.sh upgrade-matcher     the own stack's oracle_amm_matcher IN PLACE -> the e9d9b6f ELF
#   _r10-bugcheck-devnet.sh <main|c2|c5|bed>    one command of the script, masked, logged to lean-devnet/e9d9b6f/bugcheck/<NN>-<cmd>.txt
#   _r10-bugcheck-devnet.sh results             lean-devnet/e9d9b6f/bugcheck/RESULTS.md
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
export R10_KEY_DIR="$HOME/.config/solana/lean-9db4c10-vaultport-devnet"
OUT=lean-devnet/e9d9b6f/bugcheck; mkdir -p "$OUT"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
SOLANA="$HOME/.local/agave-latest/bin/solana"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
case "${1:-}" in
  upgrade-matcher)
    ELF=/home/ubuntu/build-tree/e9d9b6f/percolator-lean/build/oracle_amm_matcher.so
    {
      ID=$("$SOLANA" address -k "$R10_KEY_DIR/oracle_amm_matcher-keypair.json"); LEN=$(stat -c %s "$ELF"); SHA=$(sha256sum "$ELF" | cut -d' ' -f1)
      echo "== oracle_amm_matcher $ID -> e9d9b6f ($LEN B, sha256 $SHA) at $(date -u +%FT%TZ)"
      CUR=$("$SOLANA" program show "$ID" -u "$RPC" | awk '/Data Length/ {print $3}'); echo "code space now: $CUR B"
      if [ "$LEN" -gt "$CUR" ]; then ADD=$((LEN - CUR)); [ "$ADD" -lt 10240 ] && ADD=10240; echo "extend by $ADD B (needed $((LEN - CUR)))"; "$SOLANA" program extend "$ID" "$ADD" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1 | grep -E '^(Extended|Error|error)'; fi
      OUT2=$("$SOLANA" program write-buffer "$ELF" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1); echo "$OUT2" | grep -E '^(Buffer|Error|error)'
      BUFID=$(echo "$OUT2" | awk '/^Buffer:/ {print $2}')
      "$SOLANA" program upgrade "$BUFID" "$ID" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1 | grep -E '^(Program Id|Signature|Error|error)'
    } 2>&1 | mask | tee "$OUT/00-own-stack-matcher-upgrade-to-e9d9b6f.txt" ;;
  main|c2|c5|bed)
    N=$(case "$1" in main) echo 01;; c2) echo 02;; c5) echo 03;; bed) echo 04;; esac); LOG="$OUT/$N-$1${BUG_SUFFIX:-}.txt"
    BUG_LOG="$LOG" SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" npx tsx scripts/_r10-bugcheck-devnet.ts "$1" 2>&1 | mask > "$LOG" ;;
  results) npx tsx scripts/_r10-bugcheck-devnet.ts results 2>&1 | mask ;;
  *) echo "usage: $0 upgrade-matcher | main | c2 | c5 | bed | results" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
