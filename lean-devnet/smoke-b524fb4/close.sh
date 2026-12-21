#!/usr/bin/env bash
# DEVNET ONLY. Close every program of this run (rent -> its authority), verify, list buffers of both funders, sweep the ctl funder -> main.
set -uo pipefail
S=/home/ubuntu/.local/agave-latest/bin/solana; K="$HOME/.config/solana/lean-b524fb4-smoke-devnet"; F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$($S -u "$RPC" genesis-hash)" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g'; }
echo "== $(date -u +%FT%TZ) close programs (devnet)"
echo "main funder before: $($S -u "$RPC" balance -k "$F")"; echo "ctl funder before: $($S -u "$RPC" balance -k "$K/funder-ctl.json")"
for p in core-new:$F core-ctl:$K/funder-ctl.json aux-feed:$F aux-adapter:$F aux-matcher:$F aux-hostile:$F; do
  n=${p%%:*}; a=${p#*:}; id=$($S address -k "$K/$n.json"); echo "-- close $n $id"
  $S -u "$RPC" -k "$a" program close "$id" --recipient "$($S address -k "$a")" --bypass-warning 2>&1 | mask; done
echo "== verify"
for n in core-new core-ctl aux-feed aux-adapter aux-matcher aux-hostile; do id=$($S address -k "$K/$n.json"); echo "$id: $($S -u "$RPC" program show "$id" 2>&1 | mask | head -1)"; done
echo "== buffers"; for a in "$F" "$K/funder-ctl.json"; do echo "$($S address -k "$a"): $($S -u "$RPC" -k "$a" program show --buffers 2>&1 | mask | tr '\n' ' ')"; done
echo "== sweep ctl funder -> main"
$S -u "$RPC" -k "$K/funder-ctl.json" transfer "$($S address -k "$F")" ALL --fee-payer "$K/funder-ctl.json" --commitment confirmed 2>&1 | mask | grep -i signature
echo "ctl funder after: $($S -u "$RPC" balance -k "$K/funder-ctl.json")"; echo "main funder after: $($S -u "$RPC" balance -k "$F")"
