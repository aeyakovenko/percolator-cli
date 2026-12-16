#!/usr/bin/env bash
# MAINNET, READ-ONLY: `solana program dump` of the six lean-mainnet-v12.json (round 15) program ids into
# /home/ubuntu/r16-staging/elf-r15-mainnet (the mirror's ELFs), truncated to the recorded len, sha256 vs v12 and vs the
# frozen ELF dirs; the rest of each program account must be zero. Sends nothing. The RPC key is read from ~/.helius into
# the URL only and masked in the output.
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); M="$WT/lean-mainnet-v12.json"; OUT=/home/ubuntu/r16-staging/elf-r15-mainnet; T=$(mktemp -d)
RPC="https://mainnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
SOLANA="${SOLANA_CLI:-$HOME/.local/agave-latest/bin/solana}"
mkdir -p "$OUT"
{
echo "Round-15 mirror ELFs: read-only solana program dump of the six lean-mainnet-v12.json program ids (mainnet, $(date -u +%FT%TZ)),"
echo "truncated to the recorded len (tail of each program account checked all zero). Stored in $OUT."
for p in percolator oracle_adapter reward_module insurance_module oracle_amm_matcher percolator_vault; do
  ID=$(node -e 'const m=require(process.argv[1]);console.log(m.programs[process.argv[2]].id)' "$M" "$p")
  LEN=$(node -e 'const m=require(process.argv[1]);console.log(m.programs[process.argv[2]].len)' "$M" "$p")
  REC=$(node -e 'const m=require(process.argv[1]);console.log(m.programs[process.argv[2]].sha256)' "$M" "$p")
  "$SOLANA" program dump "$ID" "$T/$p.full" -u "$RPC" >/dev/null 2>&1 || { echo "$p DUMP FAILED"; continue; }
  head -c "$LEN" "$T/$p.full" > "$OUT/$p.so"
  NZ=$(tail -c +$((LEN+1)) "$T/$p.full" | tr -d '\0' | wc -c)
  S=$(sha256sum "$OUT/$p.so" | cut -d' ' -f1)
  printf '%-19s %s…  %6s  %s  %s v12; tail nonzero bytes %s; %s frozen-a653dcf; %s frozen-85709e4\n' "$p" "${ID:0:8}" "$LEN" "$S" "$([ "$S" = "$REC" ] && echo == || echo '!=')" "$NZ" \
    "$(cmp -s "$OUT/$p.so" /home/ubuntu/build-tree/frozen-a653dcf/$p.so && echo == || echo '!=')" "$(cmp -s "$OUT/$p.so" /home/ubuntu/build-tree/frozen-85709e4/$p.so && echo == || echo '!=')"
done
echo "=> expected: the live round-15 ELFs == v12 == frozen-a653dcf byte for byte (the mirror deploys these dumped files); round 16 (frozen-85709e4) differs ONLY in percolator_vault."
} 2>&1 | sed -E 's/api-key=[^ &"]+/api-key=***/g'
rm -rf "$T"
