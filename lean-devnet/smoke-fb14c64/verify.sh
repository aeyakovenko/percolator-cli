#!/usr/bin/env bash
# DEVNET ONLY. verify.sh: dump every deployed program of this run and assert sha256(first LEN bytes) == the local ELF and the rest is zero.
set -uo pipefail
S=/home/ubuntu/.local/agave-latest/bin/solana; K="$HOME/.config/solana/lean-fb14c64-smoke-devnet"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$($S -u "$RPC" genesis-hash 2>&1)" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
T=$(mktemp -d); N=/home/ubuntu/build-tree/frozen-fb14c64; C=/home/ubuntu/build-tree/frozen-e9019d9
for x in core-new:$N/percolator.so ins-new:$N/insurance_module.so core-ctl:$C/percolator.so ins-ctl:$C/insurance_module.so \
         adapter:$N/oracle_adapter.so matcher:$N/oracle_amm_matcher.so feed:/home/ubuntu/percolator-cli/lean-devnet/mock-feed/target/sbpfv3-solana-solana/release/mock_feed.so; do
  IFS=: read -r n so <<< "$x"; id=$($S address -k "$K/$n.json"); L=$(stat -c%s "$so")
  $S -u "$RPC" program dump "$id" "$T/$n.so" > /dev/null 2>&1
  got=$(head -c "$L" "$T/$n.so" | sha256sum | cut -c1-16); want=$(sha256sum "$so" | cut -c1-16)
  tail=$(tail -c +$((L + 1)) "$T/$n.so" | tr -d '\0' | wc -c)
  echo "$n $id onchain_len $(stat -c%s "$T/$n.so") elf_len $L sha $got want $want tail_nonzero $tail $([ "$got" = "$want" ] && [ "$tail" = 0 ] && echo MATCH || echo MISMATCH)"
done
rm -rf "$T"
