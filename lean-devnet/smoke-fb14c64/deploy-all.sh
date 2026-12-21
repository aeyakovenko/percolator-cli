#!/usr/bin/env bash
# DEVNET ONLY. Deploy every program of smoke-fb14c64 at fresh ids (keys under ~/.config/solana/lean-fb14c64-smoke-devnet), then assert
# the on-chain programdata sha == the local ELF. new side (core-new, ins-new) + aux (adapter, matcher, feed) by the main smoke funder;
# ctl side (core-ctl, ins-ctl) by the fresh ctl funder.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); K="$HOME/.config/solana/lean-fb14c64-smoke-devnet"; F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json"
N=/home/ubuntu/build-tree/frozen-fb14c64; C=/home/ubuntu/build-tree/frozen-e9019d9; FEED=/home/ubuntu/percolator-cli/lean-devnet/mock-feed/target/deploy/mock_feed.so
for x in core-new:$N/percolator.so:$F ins-new:$N/insurance_module.so:$F adapter:$N/oracle_adapter.so:$F matcher:$N/oracle_amm_matcher.so:$F feed:$FEED:$F \
         core-ctl:$C/percolator.so:$K/funder-ctl.json ins-ctl:$C/insurance_module.so:$K/funder-ctl.json; do
  IFS=: read -r n so a <<< "$x"
  [ "${ONLY:-$n}" = "$n" ] || continue
  "$D/deploy.sh" "$n" "$so" "$K/$n.json" "$K/buf-$n.json" "$a"
done
