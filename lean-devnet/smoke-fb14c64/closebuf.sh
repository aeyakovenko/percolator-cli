#!/usr/bin/env bash
# DEVNET ONLY. closebuf.sh <buffer-kp> <authority-kp>: close one buffer account (rent -> authority). api-key masked.
set -uo pipefail
S=/home/ubuntu/.local/agave-latest/bin/solana; RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$($S -u "$RPC" genesis-hash 2>&1)" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
$S -u "$RPC" -k "$2" program close "$($S address -k "$1")" --recipient "$($S address -k "$2")" --bypass-warning 2>&1 | sed -u -E 's/api-key=[^ &"]+/api-key=***/g'
