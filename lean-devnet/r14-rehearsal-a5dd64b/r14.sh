#!/usr/bin/env bash
# DEVNET ONLY: the round 13 -> 14 migration rehearsal (percolator-lean a5dd64b = round 13's source + the #181/#189 vault
# op 8 fix, strict-certified; frozen ELFs /home/ubuntu/build-tree/frozen-a5dd64b, NEW program ids) on a FRESH round-13
# mirror shaped like mainnet today: the six LIVE round-13 ELFs (dumped read-only from the mainnet program accounts into
# /home/ubuntu/r14-staging/elf-r13-mainnet, sha256 == lean-mainnet-v10.json), deployed and driven by the PRISTINE round-13
# client (git archive of e7e8495 at /home/ubuntu/r14-staging/cli-e7e8495, abi.ts pins 1fe22d9), its own test USDC mint
# (nobody else moves it), upgrade keys burned like mainnet.
#   r14.sh deploy <log>               the mirror: the six round-13 ELFs, round-13 client (V2_ROUND=13)
#   r14.sh old <log> <cmd> [args]     a command run in the round-13 client copy on the mirror (canary, ...)
#   r14.sh oldkeepers <log> start|stop  keepers + liquidator of the round-13 client copy on the MIRROR
#   r14.sh burn <log> mirror|new      solana program set-upgrade-authority --final on the six programs of that (DEVNET) manifest
#   r14.sh third <log> <args>         lean-devnet/r14-rehearsal-a5dd64b/r14-third.ts (a third party on the mirror)
#   r14.sh migrate <log> [args]       scripts/lean-mainnet-r14-migrate.ts --devnet [args] (mirror -> new manifest)
#   r14.sh exitproof <log> [args]     the same script's steps 0, 2, 3 on the NEW manifest after its burn (R14_EXIT_PROOF=yes)
#   r14.sh keepers <log> start|stop   keepers + liquidator of THIS checkout on the NEW manifest
#   r14.sh run <log> <script> [args]  a script of THIS checkout (R9_MANIFEST = the new manifest unless set)
#   r14.sh op8 <log>              op8.ts: vault op 8 behaviour on the NEW round (before the burn)
#   r14.sh freezebed <log>            the mainnet branch of step 4 (allowFreeze 1) on fresh ids of the frozen ELFs
# Output (masked) is tee'd to lean-devnet/r14-rehearsal-a5dd64b/<log>.txt. The RPC is ALWAYS the Helius DEVNET endpoint
# (built from ~/.helius inside the command, never printed). The mainnet keepers / liquidator are never touched: every
# devnet keeper runs with its own scratch dir, settings file, pause file and log dir (lean-r9-devnet.sh start|stop).
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
OLDC=/home/ubuntu/r14-staging/cli-e7e8495
OLDELF=/home/ubuntu/r14-staging/elf-r13-mainnet
NEWELF=/home/ubuntu/build-tree/frozen-a5dd64b
D="$WT/lean-devnet/r14-rehearsal-a5dd64b"; mkdir -p "$D"
KROOT="$HOME/.config/solana/lean-r14-devnet-a5dd64b"
MKEYS="$KROOT/mirror"; NKEYS="$KROOT/new"
MIRROR="$D/manifest-r13-mirror.json"; NEWM="$D/manifest-v11-devnet.json"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
SOLANA="${SOLANA_CLI:-$HOME/.local/agave-latest/bin/solana}"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
isdevnet() { node -e 'const m=require(process.argv[1]);process.exit(String(m.cluster??"").startsWith("devnet")?0:1)' "$1"; }
CMD="$1"; LOG="$D/$2.txt"; shift 2
mkdir -p "$MKEYS" "$NKEYS"; chmod 700 "$KROOT" "$MKEYS" "$NKEYS"
unset LEAN_RPC_URL SOLANA_RPC_URL LEAN_MANIFEST
# the round-14 rehearsal delays (devnet scale; mainnet: 2800 everywhere) -- never zero
export R14_INS_DELAY_SLOTS="${R14_INS_DELAY_SLOTS:-300}" R14_BUF_DELAY_SLOTS="${R14_BUF_DELAY_SLOTS:-300}" R14_VAULT_LOCKUP_SLOTS="${R14_VAULT_LOCKUP_SLOTS:-300}" R14_VAULT_DELAY_SLOTS="${R14_VAULT_DELAY_SLOTS:-300}" R14_AMM_COOLDOWN_SLOTS="${R14_AMM_COOLDOWN_SLOTS:-300}"
case "$CMD" in
  deploy)
    cd "$OLDC"
    P="${PRIZE_USD:-250}"
    V2_KEY_DIR="$MKEYS" V2_MANIFEST="$MIRROR" V2_BUILD_DIR="$OLDELF" V2_ROUND=13 IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 \
      INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=300 VAULT_LOCKUP_SLOTS=300 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 \
      PRIZE_USD="$P" BUFFER_USD="$P" LIQ_LAYOUT=shared LIQ_USD=80 SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask | tee "$LOG" ;;
  old)
    cd "$OLDC"
    R9_MANIFEST="$MIRROR" R9_KEY_DIR="$MKEYS" R9_SCRATCH=/tmp/lean-r14-old CANARY_MANIFEST="$MIRROR" CANARY_KEY_DIR="$MKEYS" SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" "$@" 2>&1 | mask | tee "$LOG" ;;
  oldkeepers)
    isdevnet "$MIRROR" || { echo "$MIRROR is not a devnet manifest" >&2; exit 2; }
    cd "$OLDC"
    R9_SCRATCH=/tmp/lean-r14-old R9_MANIFEST="$MIRROR" R9_KEY_DIR="$MKEYS" scripts/lean-r9-devnet.sh "$@" "$D/keepers-mirror" 2>&1 | mask | tee "$LOG" ;;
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
    R14_MIRROR="$MIRROR" R14M_KEYS="$MKEYS" SOLANA_RPC_URL="$RPC" npx tsx "$D/r14-third.ts" "$@" 2>&1 | mask | tee "$LOG" ;;
  migrate)
    export R14_MANIFEST="$MIRROR" R14_NEW_MANIFEST="$NEWM" R14_KEY_DIR="$NKEYS" R14_BUILD_DIR="$NEWELF"
    export R14_LIQ_HEALTH=/tmp/lean-r14-new/liquidator-$(basename "$NEWM" .json).health.json
    SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r14-migrate.ts --devnet "$@" 2>&1 | mask | tee "$LOG" ;;
  exitproof)
    # the NEW round wound down by the same close-out code, after its upgrade keys were burned
    export R14_EXIT_PROOF=yes R14_MANIFEST="$NEWM" R14_NEW_MANIFEST="$D/manifest-exitproof-unused.json" R14_KEY_DIR="$D/no-keys" R14_STATE="$D/exitproof.state.json"
    SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r14-migrate.ts --devnet --until=3 "$@" 2>&1 | mask | tee "$LOG" ;;
  op8)
    # the round-14 vault op 8 (CancelVaultAmmExit) behaviour check on the NEW manifest (before its burn)
    isdevnet "$NEWM" || exit 2
    R14_OP8_MANIFEST="$NEWM" R14_OP8_KEYS="$NKEYS" R14_OP8_STATE="$D/op8.state.json" SOLANA_RPC_URL="$RPC" npx tsx "$D/op8.ts" "$@" 2>&1 | mask | tee "$LOG" ;;
  freezebed)
    # the MAINNET branch of step 4 (InitDex allowFreeze 1, InitReward, CreateMarket) on a devnet mint WITH a freeze
    # authority, on fresh ids of the frozen a5dd64b ELFs; stops after the markets (V2_STOP_AFTER=markets)
    FB="$D/manifest-freeze-bed.json"
    { SOLANA_RPC_URL="$RPC" SEED_MANIFEST="$FB" npx tsx "$D/freeze-mint-seed.ts"
      V2_KEY_DIR="$KROOT/freezebed" V2_MANIFEST="$FB" V2_REF_MANIFEST="$WT/lean-mainnet-v10.json" V2_BUILD_DIR="$NEWELF" V2_ROUND=14 V2_ALLOW_FREEZE=1 V2_STOP_AFTER=markets \
        IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=300 \
        VAULT_LOCKUP_SLOTS=300 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 PRIZE_USD=20 BUFFER_USD=20 LIQ_LAYOUT=shared LIQ_USD=20 SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-v2-deploy.ts --devnet; } 2>&1 | mask | tee "$LOG" ;;
  keepers)
    isdevnet "$NEWM" || { echo "$NEWM is not a devnet manifest" >&2; exit 2; }
    R9_SCRATCH=/tmp/lean-r14-new R9_MANIFEST="$NEWM" R9_KEY_DIR="$NKEYS" scripts/lean-r9-devnet.sh "$@" "$D/keepers-new" 2>&1 | mask | tee "$LOG" ;;
  run)
    R9_MANIFEST="${R9_MANIFEST:-$NEWM}" R9_KEY_DIR="${R9_KEY_DIR:-$NKEYS}" LEAN_MANIFEST="${R9_MANIFEST:-$NEWM}" scripts/lean-r9-devnet.sh run "$@" 2>&1 | mask | tee "$LOG" ;;
  *) echo "usage: r14.sh deploy|old|oldkeepers|burn|third|migrate|exitproof|keepers|run|op8|freezebed <log> ..." >&2; exit 64 ;;
esac
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
