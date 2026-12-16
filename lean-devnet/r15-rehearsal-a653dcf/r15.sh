#!/usr/bin/env bash
# DEVNET ONLY: the round 14 -> 15 migration rehearsal (percolator-lean a653dcf = round 14's source + the #192 core op 13
# dust-clear fix, strict-certified; frozen ELFs /home/ubuntu/build-tree/frozen-a653dcf, NEW program ids) on a FRESH round-14
# mirror shaped like mainnet today: the six LIVE round-14 ELFs (dumped read-only from the mainnet program accounts into
# /home/ubuntu/r15-staging/elf-r14-mainnet, sha256 == lean-mainnet-v11.json == frozen-a5dd64b), deployed and driven by the
# PRISTINE round-14 client (git archive of 3923920 at /home/ubuntu/r15-staging/cli-3923920, abi.ts pins a5dd64b), its own
# test USDC mint (nobody else moves it), upgrade keys burned like mainnet.
#   r15.sh deploy <log>               the mirror: the six round-14 ELFs, round-14 client (V2_ROUND=14)
#   r15.sh old <log> <cmd> [args]     a command run in the round-14 client copy on the mirror (canary, ...)
#   r15.sh oldkeepers <log> start|stop  keepers + liquidator of the round-14 client copy on the MIRROR
#   r15.sh burn <log> mirror|new      solana program set-upgrade-authority --final on the six programs of that (DEVNET) manifest
#   r15.sh third <log> <args>         lean-devnet/r15-rehearsal-a653dcf/r15-third.ts (a third party on the mirror)
#   r15.sh migrate <log> [args]       scripts/lean-mainnet-r15-migrate.ts --devnet [args] (mirror -> new manifest)
#   r15.sh exitproof <log> [args]     the same script's steps 0, 2, 3 on the NEW manifest after its burn (R15_EXIT_PROOF=yes)
#   r15.sh keepers <log> start|stop   keepers + liquidator of THIS checkout on the NEW manifest
#   r15.sh run <log> <script> [args]  a script of THIS checkout (R9_MANIFEST = the new manifest unless set)
#   r15.sh op8 <log>                  op8.ts: vault op 8 behaviour on the NEW round (before the burn; the vault is round 14's bytes)
#   r15.sh dust <log> mirror|new      dust192.ts: the #192 scenarios on the core + insurance module of that manifest's programs
#                                     (a FRESH Dex / test mint / keypair-oracle market of its own; never the bounty's Dex)
#   r15.sh freezebed <log>            the mainnet branch of step 4 (allowFreeze 1) on fresh ids of the frozen ELFs
# Output (masked) is tee'd to lean-devnet/r15-rehearsal-a653dcf/<log>.txt, headed by the sha256 of the script it runs. The RPC
# is ALWAYS the Helius DEVNET endpoint (built from ~/.helius inside the command, never printed). The mainnet keepers /
# liquidator are never touched: every devnet keeper runs with its own scratch dir, settings file, pause file and log dir
# (lean-r9-devnet.sh start|stop).
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
OLDC=/home/ubuntu/r15-staging/cli-3923920
OLDELF=/home/ubuntu/r15-staging/elf-r14-mainnet
NEWELF=/home/ubuntu/build-tree/frozen-a653dcf
D="$WT/lean-devnet/r15-rehearsal-a653dcf"; mkdir -p "$D"
KROOT="$HOME/.config/solana/lean-r15-devnet-a653dcf"
MKEYS="$KROOT/mirror"; NKEYS="$KROOT/new"
MIRROR="$D/manifest-r14-mirror.json"; NEWM="$D/manifest-v12-devnet.json"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
SOLANA="${SOLANA_CLI:-$HOME/.local/agave-latest/bin/solana}"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
isdevnet() { node -e 'const m=require(process.argv[1]);process.exit(String(m.cluster??"").startsWith("devnet")?0:1)' "$1"; }
CMD="$1"; LOG="$D/$2.txt"; shift 2
stamp() { echo "# $(date -u +%FT%TZ) r15.sh $CMD; branch HEAD $(git -C "$WT" rev-parse --short HEAD)$(git -C "$WT" diff --quiet HEAD -- "$@" || echo " +UNCOMMITTED changes in $*"); $(for f in "$@"; do printf '%s sha256 %s  ' "$(basename "$f")" "$(sha256sum "$f" | cut -c1-16)"; done)" > "$LOG"; }
mkdir -p "$MKEYS" "$NKEYS"; chmod 700 "$KROOT" "$MKEYS" "$NKEYS"
unset LEAN_RPC_URL SOLANA_RPC_URL LEAN_MANIFEST
# the round-15 rehearsal delays (devnet scale; mainnet: 2800 everywhere) -- never zero
export R15_INS_DELAY_SLOTS="${R15_INS_DELAY_SLOTS:-300}" R15_BUF_DELAY_SLOTS="${R15_BUF_DELAY_SLOTS:-300}" R15_VAULT_LOCKUP_SLOTS="${R15_VAULT_LOCKUP_SLOTS:-300}" R15_VAULT_DELAY_SLOTS="${R15_VAULT_DELAY_SLOTS:-300}" R15_AMM_COOLDOWN_SLOTS="${R15_AMM_COOLDOWN_SLOTS:-300}"
case "$CMD" in
  deploy)
    cd "$OLDC"
    P="${PRIZE_USD:-250}"
    V2_KEY_DIR="$MKEYS" V2_MANIFEST="$MIRROR" V2_BUILD_DIR="$OLDELF" V2_ROUND=14 IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 \
      INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=300 VAULT_LOCKUP_SLOTS=300 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 \
      PRIZE_USD="$P" BUFFER_USD="$P" LIQ_LAYOUT=shared LIQ_USD=80 SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask | tee "$LOG" ;;
  old)
    cd "$OLDC"
    R9_MANIFEST="$MIRROR" R9_KEY_DIR="$MKEYS" R9_SCRATCH=/tmp/lean-r15-old CANARY_MANIFEST="$MIRROR" CANARY_KEY_DIR="$MKEYS" SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" "$@" 2>&1 | mask | tee "$LOG" ;;
  oldkeepers)
    isdevnet "$MIRROR" || { echo "$MIRROR is not a devnet manifest" >&2; exit 2; }
    cd "$OLDC"
    R9_SCRATCH=/tmp/lean-r15-old R9_MANIFEST="$MIRROR" R9_KEY_DIR="$MKEYS" scripts/lean-r9-devnet.sh "$@" "$D/keepers-mirror" 2>&1 | mask | tee "$LOG" ;;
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
    R15_MIRROR="$MIRROR" R15M_KEYS="$MKEYS" SOLANA_RPC_URL="$RPC" npx tsx "$D/r15-third.ts" "$@" 2>&1 | mask | tee "$LOG" ;;
  migrate)
    export R15_MANIFEST="$MIRROR" R15_NEW_MANIFEST="$NEWM" R15_KEY_DIR="$NKEYS" R15_BUILD_DIR="$NEWELF"
    export R15_LIQ_HEALTH=/tmp/lean-r15-new/liquidator-$(basename "$NEWM" .json).health.json
    stamp scripts/lean-mainnet-r15-migrate.ts
    SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r15-migrate.ts --devnet "$@" 2>&1 | mask | tee -a "$LOG" ;;
  exitproof)
    # the NEW round wound down by the same close-out code, after its upgrade keys were burned
    export R15_EXIT_PROOF=yes R15_MANIFEST="$NEWM" R15_NEW_MANIFEST="$D/manifest-exitproof-unused.json" R15_KEY_DIR="$D/no-keys" R15_STATE="$D/exitproof.state.json"
    stamp scripts/lean-mainnet-r15-migrate.ts
    SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r15-migrate.ts --devnet --until=3 "$@" 2>&1 | mask | tee -a "$LOG" ;;
  op8)
    # the vault op 8 (CancelVaultAmmExit) behaviour check on the NEW manifest (before its burn); the vault bytes are round 14's
    isdevnet "$NEWM" || exit 2
    R15_OP8_MANIFEST="$NEWM" R15_OP8_KEYS="$NKEYS" R15_OP8_STATE="$D/op8.state.json" SOLANA_RPC_URL="$RPC" npx tsx "$D/op8.ts" "$@" 2>&1 | mask | tee "$LOG" ;;
  dust)
    # #192 on the bytes of one manifest's deployed programs (mirror = round-14 core f42021c4: control; new = round-15 core a79323f1)
    M=$([ "$1" = new ] && echo "$NEWM" || echo "$MIRROR")
    isdevnet "$M" || { echo "$M is not a devnet manifest" >&2; exit 2; }
    stamp "$D/dust192.ts"
    DUST_MANIFEST="$M" DUST_LABEL="$1" DUST_KEYS="$KROOT/dust-$1" DUST_STATE="$D/dust192-$1.state.json" SOLANA_RPC_URL="$RPC" npx tsx "$D/dust192.ts" 2>&1 | mask | tee -a "$LOG" ;;
  freezebed)
    # the MAINNET branch of step 4 (InitDex allowFreeze 1, InitReward, CreateMarket) on a devnet mint WITH a freeze
    # authority, on fresh ids of the frozen a653dcf ELFs; stops after the markets (V2_STOP_AFTER=markets)
    FB="$D/manifest-freeze-bed.json"
    { SOLANA_RPC_URL="$RPC" SEED_MANIFEST="$FB" npx tsx "$D/freeze-mint-seed.ts"
      V2_KEY_DIR="$KROOT/freezebed" V2_MANIFEST="$FB" V2_REF_MANIFEST="$WT/lean-mainnet-v11.json" V2_BUILD_DIR="$NEWELF" V2_ROUND=15 V2_ALLOW_FREEZE=1 V2_STOP_AFTER=markets \
        IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=300 \
        VAULT_LOCKUP_SLOTS=300 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 PRIZE_USD=20 BUFFER_USD=20 LIQ_LAYOUT=shared LIQ_USD=20 SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-v2-deploy.ts --devnet; } 2>&1 | mask | tee "$LOG" ;;
  keepers)
    isdevnet "$NEWM" || { echo "$NEWM is not a devnet manifest" >&2; exit 2; }
    R9_SCRATCH=/tmp/lean-r15-new R9_MANIFEST="$NEWM" R9_KEY_DIR="$NKEYS" scripts/lean-r9-devnet.sh "$@" "$D/keepers-new" 2>&1 | mask | tee "$LOG" ;;
  run)
    R9_MANIFEST="${R9_MANIFEST:-$NEWM}" R9_KEY_DIR="${R9_KEY_DIR:-$NKEYS}" LEAN_MANIFEST="${R9_MANIFEST:-$NEWM}" scripts/lean-r9-devnet.sh run "$@" 2>&1 | mask | tee "$LOG" ;;
  *) echo "usage: r15.sh deploy|old|oldkeepers|burn|third|migrate|exitproof|keepers|run|op8|dust|freezebed <log> ..." >&2; exit 64 ;;
esac
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
