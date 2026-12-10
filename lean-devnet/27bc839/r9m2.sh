#!/usr/bin/env bash
# DEVNET ONLY: the round 8 -> 9 migration rehearsal on the SECOND devnet mirror (lean-devnet/27bc839/manifest-r8-mirror2.json:
# round-8 accounts, the core already upgraded in place), with the build abi.ts pins (LEAN_REV).
#   r9m2.sh <log name> [migrate args]     scripts/lean-mainnet-r9-migrate.ts --devnet [args]; output (masked) tee'd to
#                                         lean-devnet/<LEAN_REV>/logs/<log name>.txt
#   r9m2.sh --helper <log name> <args>    scripts/_r9-migrate-rehearsal-devnet.ts <args> on the mirror (R9_MANIFEST overridable)
# Extra env (R9_QUEUE_WAIT_S, V2_TEST_ABORT_AFTER, R9_CANARY_USD, ...) is passed through.
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
REV=$(sed -n 's/^export const LEAN_REV = "\(.*\)";/\1/p' src/lean/abi.ts)
mkdir -p "lean-devnet/$REV/logs"
export R9_KEY_DIR="$HOME/.config/solana/lean-27bc839-core-devnet"
export R9_NEW_MANIFEST="$WT/lean-devnet/$REV/manifest-v6-devnet.json"
if [ "$1" = "--helper" ]; then
  LOG="lean-devnet/$REV/logs/$2.txt"; shift 2
  R9_MANIFEST="${R9_MANIFEST:-$WT/lean-devnet/27bc839/manifest-r8-mirror2.json}" scripts/lean-r9-devnet.sh run scripts/_r9-migrate-rehearsal-devnet.ts "$@" 2>&1 | tee "$LOG"; exit "${PIPESTATUS[0]}"
fi
LOG="lean-devnet/$REV/logs/$1.txt"; shift
export R9_MANIFEST="$WT/lean-devnet/27bc839/manifest-r8-mirror2.json"
export R9_INS_DELAY_SLOTS=300 R9_BUF_DELAY_SLOTS=300 R9_VAULT_LOCKUP_SLOTS=150 R9_VAULT_DELAY_SLOTS=300 R9_AMM_COOLDOWN_SLOTS=300 R9_CANARY_USD="${R9_CANARY_USD:-3}" R9_MIN_CANARY_LEV="${R9_MIN_CANARY_LEV:-10}" CANARY_HEADROOM_BPS="${CANARY_HEADROOM_BPS:-5000}"
export R9_SCRATCH=/tmp/lean-r9-mirror2
export R9_LIQ_HEALTH="$R9_SCRATCH/liquidator-manifest-v6-devnet.health.json"
scripts/lean-r9-devnet.sh run scripts/lean-mainnet-r9-migrate.ts --devnet "$@" 2>&1 | tee "$LOG"
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
