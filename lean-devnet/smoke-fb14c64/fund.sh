#!/usr/bin/env bash
# DEVNET ONLY. fund.sh [sol]: record balances, then id.json (devnet) -> the fresh ctl funder. Genesis hash checked; api-key masked.
set -uo pipefail
S=/home/ubuntu/.local/agave-latest/bin/solana; K="$HOME/.config/solana/lean-fb14c64-smoke-devnet"; F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g'; }
[ "$($S -u "$RPC" genesis-hash 2>&1)" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
AMT=${1:-6}
echo "== $(date -u +%FT%TZ) funding (devnet)"
echo "main funder $($S address -k "$F") before: $($S -u "$RPC" balance -k "$F" 2>&1 | mask)"
echo "id.json (devnet) $($S address -k "$HOME/.config/solana/id.json" | cut -c1-8).. before: $($S -u "$RPC" balance -k "$HOME/.config/solana/id.json" 2>&1 | mask)"
echo "ctl funder $($S address -k "$K/funder-ctl.json") before: $($S -u "$RPC" balance -k "$K/funder-ctl.json" 2>&1 | mask)"
if [ "$AMT" != 0 ]; then
  $S -u "$RPC" -k "$HOME/.config/solana/id.json" transfer "$($S address -k "$K/funder-ctl.json")" "$AMT" --allow-unfunded-recipient --commitment confirmed 2>&1 | mask | grep -i signature
fi
echo "ctl funder after: $($S -u "$RPC" balance -k "$K/funder-ctl.json" 2>&1 | mask)"
echo "id.json (devnet) after: $($S -u "$RPC" balance -k "$HOME/.config/solana/id.json" 2>&1 | mask)"
