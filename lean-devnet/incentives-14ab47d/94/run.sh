#!/usr/bin/env bash
# DEVNET ONLY: the #94 per-target scenario (scripts/_inc-94-devnet.ts) re-run with the owner-signed submits against the
# 14ab47d incentives deployment (Qh251WQv…, shared with _inc-95b-devnet.ts), on the SAME drained bed as the fe3ad04 run
# (lean-devnet/incentives-fe3ad04/drain.sh: alice's / bob's wallets and receipts reused — bob's buffer receipt predates the
# drain), with new distributors and a new mallory receipt (key prefix r14-). OLD = 8b17ebc (CQRNKW8u…), as before.
#   run.sh <phase>...   (deploy setup dist run fixtures) -> logs/<phase>.txt
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); WT=$(cd "$D/../../.." && pwd); cd "$WT"; mkdir -p "$D/logs"
export INC94_VER=14ab47d INC94_RUN=r14- INC94_OUT="$D" INC94_NEW_KEYPAIR="$HOME/.config/solana/lean-14ab47d-inc-devnet/incentives_module-14ab47d-keypair.json"
for ph in "$@"; do
  lean-devnet/incentives-fe3ad04/drain.sh run scripts/_inc-94-devnet.ts "$ph" > "$D/logs/$ph.txt" 2>&1
  rc=$?; echo "exit=$rc" >> "$D/logs/$ph.txt"
  [ "$rc" = 0 ] || { echo "phase $ph failed ($rc)"; exit "$rc"; }
done
