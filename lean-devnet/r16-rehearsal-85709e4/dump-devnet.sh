#!/usr/bin/env bash
# DEVNET, read-only: `solana program dump` of the six programs of a rehearsal manifest, truncated to the recorded len,
# sha256 vs pins-85709e4.json (round 16) and vs the frozen ELF dirs; the rest of each program account must be zero.
#   dump-devnet.sh <manifest.json>
set -uo pipefail
M="$1"; D=$(cd "$(dirname "$0")" && pwd); T=$(mktemp -d)
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
SOLANA="${SOLANA_CLI:-$HOME/.local/agave-latest/bin/solana}"
for p in percolator oracle_adapter reward_module insurance_module oracle_amm_matcher percolator_vault; do
  ID=$(node -e 'const m=require(process.argv[1]);console.log(m.programs[process.argv[2]].id)' "$M" "$p")
  LEN=$(node -e 'const m=require(process.argv[1]);console.log(m.programs[process.argv[2]].len)' "$M" "$p")
  PIN=$(node -e 'const m=require(process.argv[1]);console.log(m.code[process.argv[2]].sha256)' "$D/pins-85709e4.json" "$p")
  "$SOLANA" program dump "$ID" "$T/$p.full" -u "$RPC" >/dev/null 2>&1 || { echo "$p dump FAILED"; continue; }
  head -c "$LEN" "$T/$p.full" > "$T/$p.so"
  NZ=$(tail -c +$((LEN+1)) "$T/$p.full" | tr -d '\0' | wc -c)
  S=$(sha256sum "$T/$p.so" | cut -d' ' -f1)
  AUTH=$("$SOLANA" program show "$ID" -u "$RPC" 2>/dev/null | awk '/Authority/{print $2}')
  printf '%-19s %s  %6s  %s  %s 85709e4 pin; == frozen-85709e4 %s; == frozen-a653dcf %s; tail nonzero %s; authority %s\n' "$p" "$ID" "$LEN" "$S" "$([ "$S" = "$PIN" ] && echo == || echo '!=')" \
    "$(cmp -s "$T/$p.so" /home/ubuntu/build-tree/frozen-85709e4/$p.so && echo yes || echo no)" "$(cmp -s "$T/$p.so" /home/ubuntu/build-tree/frozen-a653dcf/$p.so && echo yes || echo no)" "$NZ" "$AUTH"
done 2>&1 | sed -E 's/api-key=[^ &"]+/api-key=***/g'
rm -rf "$T"
