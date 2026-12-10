#!/usr/bin/env bash
# DEVNET ONLY: the round 8 -> 9 migration rehearsal on the devnet mirror (lean-devnet/9f41737/manifest-r8-mirror.json).
#   r9m.sh <log name> [migrate args]     scripts/lean-mainnet-r9-migrate.ts --devnet [args], output (masked) tee'd to logs/<log name>.txt
# Extra env (e.g. R9_QUEUE_WAIT_S, V2_TEST_ABORT_AFTER) is passed through.
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
LOG="lean-devnet/27bc839/logs/$1.txt"; shift
export R9_NEW_MANIFEST="$WT/lean-devnet/27bc839/manifest-v6-devnet.json"
export R9_INS_DELAY_SLOTS=300 R9_BUF_DELAY_SLOTS=300 R9_VAULT_LOCKUP_SLOTS=150 R9_VAULT_DELAY_SLOTS=300 R9_AMM_COOLDOWN_SLOTS=300 R9_CANARY_USD="${R9_CANARY_USD:-2}"
export R9_LIQ_HEALTH="${TMPDIR:-/tmp}/lean-r9-rehearsal/liquidator-manifest-v6-devnet.health.json"
scripts/lean-r9-devnet.sh run scripts/lean-mainnet-r9-migrate.ts --devnet "$@" 2>&1 | tee "$LOG"
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
