#!/usr/bin/env bash
# DEVNET ONLY: the round 12 -> 13 migration rehearsal (percolator-lean 1fe22d9 = the round-12 source recompiled by the
# strict-certified compiler; frozen ELFs /home/ubuntu/build-tree/frozen-1fe22d9, NEW program ids) on a FRESH round-12
# mirror shaped like mainnet today: the six LIVE round-12 ELFs (dumped read-only from the mainnet program accounts into
# /home/ubuntu/r13-staging/elf-r12-mainnet, sha256 == lean-mainnet-v9.json), deployed and driven by the PRISTINE round-12
# client (git archive of 8f8a626 at /home/ubuntu/r13-staging/cli-8f8a626, abi.ts pins d8dee78), its own test USDC mint
# (nobody else moves it), upgrade keys burned like mainnet.
#   r13.sh deploy <log>               the mirror: the six round-12 ELFs, round-12 client (V2_ROUND=12)
#   r13.sh old <log> <cmd> [args]     a command run in the round-12 client copy on the mirror (canary, ...)
#   r13.sh oldkeepers <log> start|stop  keepers + liquidator of the round-12 client copy on the MIRROR
#   r13.sh burn <log> mirror|new      solana program set-upgrade-authority --final on the six programs of that (DEVNET) manifest
#   r13.sh third <log> <args>         lean-devnet/r13-rehearsal-1fe22d9/r13-third.ts (a third party on the mirror)
#   r13.sh migrate <log> [args]       scripts/lean-mainnet-r13-migrate.ts --devnet [args] (mirror -> new manifest)
#   r13.sh exitproof <log> [args]     the same script's steps 0, 2, 3 on the NEW manifest after its burn (R13_EXIT_PROOF=yes)
#   r13.sh keepers <log> start|stop   keepers + liquidator of THIS checkout on the NEW manifest
#   r13.sh run <log> <script> [args]  a script of THIS checkout (R9_MANIFEST = the new manifest unless set)
#   r13.sh freezebed <log>            the mainnet branch of step 4 (allowFreeze 1) on fresh ids of the frozen ELFs
# Output (masked) is tee'd to lean-devnet/r13-rehearsal-1fe22d9/<log>.txt. The RPC is ALWAYS the Helius DEVNET endpoint
# (built from ~/.helius inside the command, never printed). The mainnet keepers / liquidator are never touched: every
# devnet keeper runs with its own scratch dir, settings file, pause file and log dir (lean-r9-devnet.sh start|stop).
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
OLDC=/home/ubuntu/r13-staging/cli-8f8a626
OLDELF=/home/ubuntu/r13-staging/elf-r12-mainnet
NEWELF=/home/ubuntu/build-tree/frozen-1fe22d9
D="$WT/lean-devnet/r13-rehearsal-1fe22d9"; mkdir -p "$D"
KROOT="$HOME/.config/solana/lean-r13-devnet-1fe22d9"
MKEYS="$KROOT/mirror"; NKEYS="$KROOT/new"
MIRROR="$D/manifest-r12-mirror.json"; NEWM="$D/manifest-v10-devnet.json"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
SOLANA="${SOLANA_CLI:-$HOME/.local/agave-latest/bin/solana}"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
isdevnet() { node -e 'const m=require(process.argv[1]);process.exit(String(m.cluster??"").startsWith("devnet")?0:1)' "$1"; }
CMD="$1"; LOG="$D/$2.txt"; shift 2
mkdir -p "$MKEYS" "$NKEYS"; chmod 700 "$KROOT" "$MKEYS" "$NKEYS"
unset LEAN_RPC_URL SOLANA_RPC_URL LEAN_MANIFEST
# the round-13 rehearsal delays (devnet scale; mainnet: 2800 everywhere) -- never zero
export R13_INS_DELAY_SLOTS="${R13_INS_DELAY_SLOTS:-300}" R13_BUF_DELAY_SLOTS="${R13_BUF_DELAY_SLOTS:-300}" R13_VAULT_LOCKUP_SLOTS="${R13_VAULT_LOCKUP_SLOTS:-300}" R13_VAULT_DELAY_SLOTS="${R13_VAULT_DELAY_SLOTS:-300}" R13_AMM_COOLDOWN_SLOTS="${R13_AMM_COOLDOWN_SLOTS:-300}"
case "$CMD" in
  deploy)
    cd "$OLDC"
    P="${PRIZE_USD:-250}"
    V2_KEY_DIR="$MKEYS" V2_MANIFEST="$MIRROR" V2_BUILD_DIR="$OLDELF" V2_ROUND=12 IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 \
      INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=300 VAULT_LOCKUP_SLOTS=300 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 \
      PRIZE_USD="$P" BUFFER_USD="$P" LIQ_LAYOUT=shared LIQ_USD=80 SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask | tee "$LOG" ;;
  old)
    cd "$OLDC"
    R9_MANIFEST="$MIRROR" R9_KEY_DIR="$MKEYS" R9_SCRATCH=/tmp/lean-r13-old CANARY_MANIFEST="$MIRROR" CANARY_KEY_DIR="$MKEYS" SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" "$@" 2>&1 | mask | tee "$LOG" ;;
  oldkeepers)
    isdevnet "$MIRROR" || { echo "$MIRROR is not a devnet manifest" >&2; exit 2; }
    cd "$OLDC"
    R9_SCRATCH=/tmp/lean-r13-old R9_MANIFEST="$MIRROR" R9_KEY_DIR="$MKEYS" scripts/lean-r9-devnet.sh "$@" "$D/keepers-mirror" 2>&1 | mask | tee "$LOG" ;;
  burn)
    M=$([ "$1" = new ] && echo "$NEWM" || echo "$MIRROR")
    isdevnet "$M" || { echo "$M is not a devnet manifest: REFUSING to burn" >&2; exit 2; }
    {
      for p in percolator oracle_adapter reward_module insurance_module oracle_amm_matcher percolator_vault; do
        ID=$(node -e 'const m=require(process.argv[1]);console.log(m.programs[process.argv[2]].id)' "$M" "$p")
        echo "== $p $ID"
        "$SOLANA" program set-upgrade-authority "$ID" --final -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1 | grep -vi 'seed\|phrase'
        "$SOLANA" program show "$ID" -u "$RPC" | grep -E 'Authority|Data Length'
      done
    } 2>&1 | mask | tee "$LOG" ;;
  third)
    isdevnet "$MIRROR" || exit 2
    R13_MIRROR="$MIRROR" R13M_KEYS="$MKEYS" SOLANA_RPC_URL="$RPC" npx tsx "$D/r13-third.ts" "$@" 2>&1 | mask | tee "$LOG" ;;
  migrate)
    export R13_MANIFEST="$MIRROR" R13_NEW_MANIFEST="$NEWM" R13_KEY_DIR="$NKEYS" R13_BUILD_DIR="$NEWELF"
    export R13_LIQ_HEALTH=/tmp/lean-r13-new/liquidator-$(basename "$NEWM" .json).health.json
    SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r13-migrate.ts --devnet "$@" 2>&1 | mask | tee "$LOG" ;;
  exitproof)
    # the NEW round wound down by the same close-out code, after its upgrade keys were burned
    export R13_EXIT_PROOF=yes R13_MANIFEST="$NEWM" R13_NEW_MANIFEST="$D/manifest-exitproof-unused.json" R13_KEY_DIR="$D/no-keys" R13_STATE="$D/exitproof.state.json"
    SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r13-migrate.ts --devnet --until=3 "$@" 2>&1 | mask | tee "$LOG" ;;
  freezebed)
    # the MAINNET branch of step 4 (InitDex allowFreeze 1, InitReward, CreateMarket) on a devnet mint WITH a freeze
    # authority, on fresh ids of the frozen 1fe22d9 ELFs; stops after the markets (V2_STOP_AFTER=markets)
    FB="$D/manifest-freeze-bed.json"
    { SOLANA_RPC_URL="$RPC" SEED_MANIFEST="$FB" npx tsx "$D/freeze-mint-seed.ts"
      V2_KEY_DIR="$KROOT/freezebed" V2_MANIFEST="$FB" V2_REF_MANIFEST="$WT/lean-mainnet-v9.json" V2_BUILD_DIR="$NEWELF" V2_ROUND=13 V2_ALLOW_FREEZE=1 V2_STOP_AFTER=markets \
        IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=300 \
        VAULT_LOCKUP_SLOTS=300 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 PRIZE_USD=20 BUFFER_USD=20 LIQ_LAYOUT=shared LIQ_USD=20 SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-v2-deploy.ts --devnet; } 2>&1 | mask | tee "$LOG" ;;
  keepers)
    isdevnet "$NEWM" || { echo "$NEWM is not a devnet manifest" >&2; exit 2; }
    R9_SCRATCH=/tmp/lean-r13-new R9_MANIFEST="$NEWM" R9_KEY_DIR="$NKEYS" scripts/lean-r9-devnet.sh "$@" "$D/keepers-new" 2>&1 | mask | tee "$LOG" ;;
  run)
    R9_MANIFEST="${R9_MANIFEST:-$NEWM}" R9_KEY_DIR="${R9_KEY_DIR:-$NKEYS}" LEAN_MANIFEST="${R9_MANIFEST:-$NEWM}" scripts/lean-r9-devnet.sh run "$@" 2>&1 | mask | tee "$LOG" ;;
  *) echo "usage: r13.sh deploy|old|oldkeepers|burn|third|migrate|exitproof|keepers|run|freezebed <log> ..." >&2; exit 64 ;;
esac
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
