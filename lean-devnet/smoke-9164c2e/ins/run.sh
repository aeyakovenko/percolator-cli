#!/usr/bin/env bash
# DEVNET ONLY. ins/run.sh -> logs/ins.txt (masked). One process drives module A (control d7bb33e1) and B (new c4d66534) on one new core.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); K="$HOME/.config/solana/lean-9164c2e-smoke-devnet"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
[ "$(curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | sed -E 's/.*"result":"([^"]+)".*/\1/')" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
mkdir -p "$D/logs"; cd /home/ubuntu/percolator-cli
INS_CORE=CHhqwtkmFkbPExKX6mgidrJMLz3C9BtUbLE2RMDhhidE INS_A=Amejq9RHHdcKvY2mHvuBSeDJKuAEwWSbFpkqUCrqJZiY INS_B=Nda5MamoD2HuhrTM8rTigGtvvjMr8npt4SUeXydEEVY \
INS_FUNDER="$K/ins-funder.json" INS_OUT="$D" SOLANA_RPC_URL="$RPC" nice npx tsx "$D/ins.ts" 2>&1 | sed -u -E 's/api-key=[^ &"]+/api-key=***/g' | grep --line-buffered -v 'npm warn' | tee "$D/logs/ins${1:+-$1}.txt"
