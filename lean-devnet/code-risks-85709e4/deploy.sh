#!/usr/bin/env bash
# DEVNET ONLY. deploy.sh deploy|close : frozen 85709e4 core (+ insurance module) to FRESH program ids (keys in
# ~/.config/solana/lean-coderisk-85709e4), funder lean-61e4f58-smoke-devnet. agave 4.4.1 CLI with --buffer keypair files
# (no seed phrase). Output masked.
set -uo pipefail
K="$HOME/.config/solana/lean-coderisk-85709e4"; F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json"
SOL=/home/ubuntu/.local/agave-latest/bin/solana; FZ=/home/ubuntu/build-tree/frozen-85709e4
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$(curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | sed -E 's/.*"result":"([^"]+)".*/\1/')" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g'; }
case "$1" in
  deploy)
    for p in core:percolator ins:insurance_module; do n=${p%%:*}; so=$FZ/${p#*:}.so
      echo "== $so sha256 $(sha256sum "$so" | cut -c1-16) len $(stat -c%s "$so")"
      nice $SOL program deploy -u "$RPC" -k "$F" --program-id "$K/$n-prog.json" --buffer "$K/$n-buf.json" --upgrade-authority "$F" "$so" 2>&1 | mask
      id=$($SOL address -k "$K/$n-prog.json"); $SOL program dump -u "$RPC" "$id" "$K/$n-dump.so" >/dev/null 2>&1
      echo "   on-chain $id code sha256 $(head -c $(stat -c%s "$so") "$K/$n-dump.so" | sha256sum | cut -c1-16)"
    done ;;
  close)
    for n in core ins; do id=$($SOL address -k "$K/$n-prog.json")
      nice $SOL program close -u "$RPC" -k "$F" --authority "$F" --recipient "$($SOL address -k "$F")" --bypass-warning "$id" 2>&1 | mask; done
    $SOL balance -u "$RPC" "$($SOL address -k "$F")" 2>&1 | mask ;;
esac
