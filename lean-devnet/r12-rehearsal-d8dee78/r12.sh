#!/usr/bin/env bash
# DEVNET ONLY: the round 11 -> 12 migration rehearsal (percolator-lean d8dee78 = bc2a0c6 bytes, NEW program ids) on a FRESH
# round-11 mirror shaped like mainnet today: the six live round-11 ELFs (/home/ubuntu/build-tree/f55ecf6/percolator-lean/build,
# == lean-mainnet-v8.json programs.*), deployed and driven by the PRISTINE round-11 client (git archive of 69c2e8d), its own
# test USDC mint (nobody else moves it), upgrade keys burned like mainnet.
#   r12.sh deploy <log>               the mirror: the six round-11 ELFs, round-11 client (V2_ROUND=11)
#   r12.sh old <log> <cmd> [args]     a command run in the round-11 client copy on the mirror (canary, ...)
#   r12.sh oldkeepers <log> start|stop  keepers + liquidator of the round-11 client copy on the MIRROR
#   r12.sh burn <log> mirror|new      solana program set-upgrade-authority --final on the six programs of that manifest
#   r12.sh third <log> <args>         lean-devnet/r12-rehearsal-d8dee78/r12-third.ts (a third party on the mirror)
#   r12.sh migrate <log> [args]       scripts/lean-mainnet-r12-migrate.ts --devnet [args] (mirror -> new manifest)
#   r12.sh exitproof <log> [args]     the same script's steps 0, 2, 3 on the NEW manifest after its burn (R12_EXIT_PROOF=yes)
#   r12.sh keepers <log> start|stop   keepers + liquidator of THIS checkout on the NEW manifest
#   r12.sh run <log> <script> [args]  a script of THIS checkout (R9_MANIFEST = the new manifest unless set)
# Output (masked) is tee'd to lean-devnet/r12-rehearsal-d8dee78/<log>.txt. Extra env is passed through.
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
OLDC=/home/ubuntu/build-tree/staging/cli-69c2e8d
D="$WT/lean-devnet/r12-rehearsal-d8dee78"; mkdir -p "$D"
MKEYS="${R12M_KEYS:-$HOME/.config/solana/lean-r12-mirror-devnet}"
NKEYS="${R12N_KEYS:-$HOME/.config/solana/lean-r12-d8dee78-devnet}"
MIRROR="${R12M_MIRROR:-$D/manifest-r11-mirror.json}"; NEWM="${R12M_NEW:-$D/manifest-v9-devnet.json}"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
SOLANA="${SOLANA_CLI:-$HOME/.local/agave-latest/bin/solana}"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
CMD="$1"; LOG="$D/$2.txt"; shift 2
# the round-12 rehearsal delays (devnet scale; mainnet: 2800 everywhere) -- never zero
export R12_INS_DELAY_SLOTS="${R12_INS_DELAY_SLOTS:-300}" R12_BUF_DELAY_SLOTS="${R12_BUF_DELAY_SLOTS:-300}" R12_VAULT_LOCKUP_SLOTS="${R12_VAULT_LOCKUP_SLOTS:-300}" R12_VAULT_DELAY_SLOTS="${R12_VAULT_DELAY_SLOTS:-300}" R12_AMM_COOLDOWN_SLOTS="${R12_AMM_COOLDOWN_SLOTS:-300}"
case "$CMD" in
  deploy)
    cd "$OLDC"
    P="${PRIZE_USD:-250}"
    V2_KEY_DIR="$MKEYS" V2_MANIFEST="$MIRROR" V2_BUILD_DIR=/home/ubuntu/build-tree/f55ecf6/percolator-lean/build V2_ROUND=11 IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 \
      INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=300 VAULT_LOCKUP_SLOTS=300 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 \
      PRIZE_USD="$P" BUFFER_USD="$P" LIQ_LAYOUT=shared LIQ_USD=80 SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask | tee "$LOG" ;;
  old)
    cd "$OLDC"
    R9_MANIFEST="$MIRROR" R9_KEY_DIR="$MKEYS" R9_SCRATCH=/tmp/lean-r12-old CANARY_MANIFEST="$MIRROR" CANARY_KEY_DIR="$MKEYS" SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" "$@" 2>&1 | mask | tee "$LOG" ;;
  oldkeepers)
    cd "$OLDC"
    R9_SCRATCH=/tmp/lean-r12-old R9_MANIFEST="$MIRROR" R9_KEY_DIR="$MKEYS" scripts/lean-r9-devnet.sh "$@" "$D/keepers-mirror" 2>&1 | mask | tee "$LOG" ;;
  burn)
    M=$([ "$1" = new ] && echo "$NEWM" || echo "$MIRROR")
    {
      for p in percolator oracle_adapter reward_module insurance_module oracle_amm_matcher percolator_vault; do
        ID=$(node -e 'const m=require(process.argv[1]);console.log(m.programs[process.argv[2]].id)' "$M" "$p")
        echo "== $p $ID"
        "$SOLANA" program set-upgrade-authority "$ID" --final -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1 | grep -vi 'seed\|phrase'
        "$SOLANA" program show "$ID" -u "$RPC" | grep -E 'Authority|Data Length'
      done
    } 2>&1 | mask | tee "$LOG" ;;
  third)
    R12_MIRROR="$MIRROR" R12M_KEYS="$MKEYS" SOLANA_RPC_URL="$RPC" npx tsx "$D/r12-third.ts" "$@" 2>&1 | mask | tee "$LOG" ;;
  migrate)
    export R12_MANIFEST="$MIRROR" R12_NEW_MANIFEST="$NEWM" R12_OLD_KEY_DIR="$MKEYS" R12_KEY_DIR="$NKEYS"
    export R12_LIQ_HEALTH=/tmp/lean-r12-new/liquidator-$(basename "$NEWM" .json).health.json
    SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r12-migrate.ts --devnet "$@" 2>&1 | mask | tee "$LOG" ;;
  exitproof)
    # the NEW round wound down by the same close-out code, after its upgrade keys were burned
    export R12_EXIT_PROOF=yes R12_MANIFEST="$NEWM" R12_NEW_MANIFEST="$D/manifest-exitproof-unused.json" R12_OLD_KEY_DIR="$NKEYS" R12_KEY_DIR="$D/no-keys" R12_STATE="$D/exitproof.state.json"
    SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r12-migrate.ts --devnet --until=3 "$@" 2>&1 | mask | tee "$LOG" ;;
  freezebed)
    # the MAINNET branch of step 4 (InitDex allowFreeze 1, InitReward, CreateMarket) on a devnet mint WITH a freeze
    # authority, on fresh ids of the pinned d8dee78 ELFs; stops after the markets (V2_STOP_AFTER=markets)
    FB="$D/manifest-freeze-bed.json"
    { SOLANA_RPC_URL="$RPC" SEED_MANIFEST="$FB" npx tsx "$D/freeze-mint-seed.ts"
      V2_KEY_DIR="$HOME/.config/solana/lean-r12-freezebed-devnet" V2_MANIFEST="$FB" V2_REF_MANIFEST="$WT/lean-mainnet-v8.json" V2_BUILD_DIR=/home/ubuntu/build-tree/d8dee78/src/build V2_ROUND=12 V2_ALLOW_FREEZE=1 V2_STOP_AFTER=markets \
        IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=300 \
        VAULT_LOCKUP_SLOTS=300 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 PRIZE_USD=20 BUFFER_USD=20 LIQ_LAYOUT=shared LIQ_USD=20 SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-v2-deploy.ts --devnet; } 2>&1 | mask | tee "$LOG" ;;
  keepers)
    R9_SCRATCH=/tmp/lean-r12-new R9_MANIFEST="$NEWM" R9_KEY_DIR="$NKEYS" scripts/lean-r9-devnet.sh "$@" "$D/keepers-new" 2>&1 | mask | tee "$LOG" ;;
  run)
    R9_MANIFEST="${R9_MANIFEST:-$NEWM}" R9_KEY_DIR="${R9_KEY_DIR:-$NKEYS}" LEAN_MANIFEST="${R9_MANIFEST:-$NEWM}" scripts/lean-r9-devnet.sh run "$@" 2>&1 | tee "$LOG" ;;
  *) echo "usage: r12.sh deploy|old|oldkeepers|burn|third|migrate|exitproof|keepers|run <log> ..." >&2; exit 64 ;;
esac
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
