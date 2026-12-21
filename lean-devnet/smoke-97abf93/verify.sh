#!/usr/bin/env bash
# DEVNET ONLY. verify.sh [names...]: dump each deployed program; assert sha256(first LEN bytes) == the local ELF and the rest is zero.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); . "$D/env.sh"
T=$(mktemp -d)
for x in core-new:$NEW/percolator.so core-ctl:$CTL/percolator.so adapter:$CTL/oracle_adapter.so matcher:$CTL/oracle_amm_matcher.so feed:$FEEDSO; do
  IFS=: read -r n so <<< "$x"
  if [ $# -gt 0 ] && ! printf '%s\n' "$@" | grep -qx "$n"; then continue; fi
  id=$($S address -k "$K/$n.json"); L=$(stat -c%s "$so")
  $S -u "$RPC" program dump "$id" "$T/$n.so" > /dev/null 2>&1
  got=$(head -c "$L" "$T/$n.so" | sha256sum | cut -c1-16); want=$(sha256sum "$so" | cut -c1-16)
  tail=$(tail -c +$((L + 1)) "$T/$n.so" | tr -d '\0' | wc -c)
  echo "$n $id onchain_len $(stat -c%s "$T/$n.so") elf_len $L sha $got want $want tail_nonzero $tail $([ "$got" = "$want" ] && [ "$tail" = 0 ] && echo MATCH || echo MISMATCH)"
done
rm -rf "$T"
