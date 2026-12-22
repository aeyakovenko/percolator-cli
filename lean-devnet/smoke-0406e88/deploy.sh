#!/usr/bin/env bash
# DEVNET ONLY. deploy.sh <name> <so> <program-kp> <buffer-kp> <payer/authority-kp>
# agave 4.4.1 by absolute path; explicit --buffer and --program-id keypair files (no ephemeral buffer, so no seed phrase can be
# printed); output masked (api-key) and any 12-word line dropped. Genesis hash checked first.
set -uo pipefail
S=/home/ubuntu/.local/agave-latest/bin/solana
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$(curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | sed -E 's/.*"result":"([^"]+)".*/\1/')" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
n=$1; so=$2; pk=$3; bk=$4; fk=$5
echo "== $(date -u +%FT%TZ) deploy $n ($(basename "$so") $(stat -c%s "$so") B sha256 $(sha256sum "$so" | cut -c1-16)) id $($S address -k "$pk") payer $($S address -k "$fk")"
$S -u "$RPC" -k "$fk" program deploy "$so" --program-id "$pk" --buffer "$bk" --upgrade-authority "$fk" --commitment confirmed 2>&1 \
  | sed -u -E 's/api-key=[^ &"]+/api-key=***/g' | grep -v -E '^\s*([a-z]+ ){11}[a-z]+\s*$' | grep -v -iE 'seed phrase|recover'
