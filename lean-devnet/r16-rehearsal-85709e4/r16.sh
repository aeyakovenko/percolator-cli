#!/usr/bin/env bash
# DEVNET ONLY: the round 15 -> 16 migration rehearsal (percolator-lean 85709e4 = round 15's source + the #194 vault op 9
# SettleMaturedWithdrawVault, strict-certified; frozen ELFs /home/ubuntu/build-tree/frozen-85709e4, NEW program ids) on a
# FRESH round-15 mirror shaped like mainnet today: the six LIVE round-15 ELFs (dumped read-only from the mainnet program
# accounts into /home/ubuntu/r16-staging/elf-r15-mainnet, sha256 == lean-mainnet-v12.json == frozen-a653dcf), deployed and
# driven by the PRISTINE round-15 client (git archive of 9ffeaa0 = master before this branch, at
# /home/ubuntu/r16-staging/cli-9ffeaa0, abi.ts pins a653dcf), its own test USDC mint, upgrade keys burned like mainnet.
#   r16.sh deploy <log>               the mirror: the six round-15 ELFs, round-15 client (V2_ROUND=15)
#   r16.sh old <log> <cmd> [args]     a command run in the round-15 client copy on the mirror (canary, ...)
#   r16.sh oldkeepers <log> start|stop  keepers + liquidator of the round-15 client copy on the MIRROR
#   r16.sh burn <log> mirror|new      solana program set-upgrade-authority --final on the six programs of that (DEVNET) manifest
#   r16.sh third <log> <args>         lean-devnet/r16-rehearsal-85709e4/r16-third.ts (a third party on the mirror)
#   r16.sh migrate <log> [args]       scripts/lean-mainnet-r16-migrate.ts --devnet [args] (mirror -> new manifest)
#   r16.sh exitproof <log> [args]     the same script's steps 0, 2, 3 on the NEW manifest after its burn (R16_EXIT_PROOF=yes)
#   r16.sh keepers <log> start|stop   keepers + liquidator of THIS checkout on the NEW manifest
#   r16.sh run <log> <script> [args]  a script of THIS checkout (R9_MANIFEST = the new manifest unless set)
#   r16.sh op8 <log>                  op8.ts: vault op 8 behaviour on the NEW round (before the burn; the vault is 85709e4's)
#   r16.sh dust <log> mirror|new      dust192.ts: the #192 scenarios on the core + insurance module of that manifest's programs
#                                     (a FRESH Dex / test mint / keypair-oracle market of its own; never the bounty's Dex)
#   r16.sh freezebed <log>            the mainnet branch of step 4 (allowFreeze 1) on fresh ids of the frozen ELFs
#   r16.sh op9bed <log> new|ctl       a FRESH full deployment (scripts/_ub-deploy.ts: mock-Pyth feeds, a vault + ctx with the
#                                     cross as its inventory) of frozen-85709e4 (new) or frozen-a653dcf (ctl = round-15 bytes,
#                                     the control); short vault delays (lockup 60, request delay 150, ctx cooldown 150 slots)
#   r16.sh op9 <log> new|ctl [args]   op9.ts: the #194 scenarios on that bed
# Output (masked) is tee'd to lean-devnet/r16-rehearsal-85709e4/<log>.txt, headed by the sha256 of the script it runs. The RPC
# is ALWAYS the Helius DEVNET endpoint (built from ~/.helius inside the command, never printed). The mainnet keepers /
# liquidator are never touched: every devnet keeper runs with its own scratch dir, settings file, pause file and log dir
# (lean-r9-devnet.sh start|stop).
set -uo pipefail
WT=$(cd "$(dirname "$0")/../.." && pwd); cd "$WT"
OLDC=/home/ubuntu/r16-staging/cli-9ffeaa0
OLDELF=/home/ubuntu/r16-staging/elf-r15-mainnet
NEWELF=/home/ubuntu/build-tree/frozen-85709e4
CTLELF=/home/ubuntu/build-tree/frozen-a653dcf
D="$WT/lean-devnet/r16-rehearsal-85709e4"; mkdir -p "$D"
KROOT="$HOME/.config/solana/lean-r16-devnet-85709e4"
MKEYS="$KROOT/mirror"; NKEYS="$KROOT/new"
MIRROR="$D/manifest-r15-mirror.json"; NEWM="$D/manifest-v13-devnet.json"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
SOLANA="${SOLANA_CLI:-$HOME/.local/agave-latest/bin/solana}"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
isdevnet() { node -e 'const m=require(process.argv[1]);process.exit(String(m.cluster??"").startsWith("devnet")?0:1)' "$1"; }
CMD="$1"; LOG="$D/$2.txt"; shift 2
stamp() { echo "# $(date -u +%FT%TZ) r16.sh $CMD; branch HEAD $(git -C "$WT" rev-parse --short HEAD)$(git -C "$WT" diff --quiet HEAD -- "$@" || echo " +UNCOMMITTED changes in $*"); $(for f in "$@"; do printf '%s sha256 %s  ' "$(basename "$f")" "$(sha256sum "$f" | cut -c1-16)"; done)" > "$LOG"; }
mkdir -p "$MKEYS" "$NKEYS"; chmod 700 "$KROOT" "$MKEYS" "$NKEYS"
unset LEAN_RPC_URL SOLANA_RPC_URL LEAN_MANIFEST
# the round-16 rehearsal delays (devnet scale; mainnet: 2800 everywhere) -- never zero
export R16_INS_DELAY_SLOTS="${R16_INS_DELAY_SLOTS:-300}" R16_BUF_DELAY_SLOTS="${R16_BUF_DELAY_SLOTS:-300}" R16_VAULT_LOCKUP_SLOTS="${R16_VAULT_LOCKUP_SLOTS:-300}" R16_VAULT_DELAY_SLOTS="${R16_VAULT_DELAY_SLOTS:-300}" R16_AMM_COOLDOWN_SLOTS="${R16_AMM_COOLDOWN_SLOTS:-300}"
case "$CMD" in
  deploy)
    cd "$OLDC"
    P="${PRIZE_USD:-250}"
    V2_KEY_DIR="$MKEYS" V2_MANIFEST="$MIRROR" V2_BUILD_DIR="$OLDELF" V2_ROUND=15 IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 \
      INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=300 VAULT_LOCKUP_SLOTS=300 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 \
      PRIZE_USD="$P" BUFFER_USD="$P" LIQ_LAYOUT=shared LIQ_USD=80 SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-v2-deploy.ts --devnet 2>&1 | mask | tee "$LOG" ;;
  old)
    cd "$OLDC"
    R9_MANIFEST="$MIRROR" R9_KEY_DIR="$MKEYS" R9_SCRATCH=/tmp/lean-r16-old CANARY_MANIFEST="$MIRROR" CANARY_KEY_DIR="$MKEYS" SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" "$@" 2>&1 | mask | tee "$LOG" ;;
  oldkeepers)
    isdevnet "$MIRROR" || { echo "$MIRROR is not a devnet manifest" >&2; exit 2; }
    cd "$OLDC"
    R9_SCRATCH=/tmp/lean-r16-old R9_MANIFEST="$MIRROR" R9_KEY_DIR="$MKEYS" scripts/lean-r9-devnet.sh "$@" "$D/keepers-mirror" 2>&1 | mask | tee "$LOG" ;;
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
    R16_MIRROR="$MIRROR" R16M_KEYS="$MKEYS" SOLANA_RPC_URL="$RPC" npx tsx "$D/r16-third.ts" "$@" 2>&1 | mask | tee "$LOG" ;;
  migrate)
    export R16_MANIFEST="$MIRROR" R16_NEW_MANIFEST="$NEWM" R16_KEY_DIR="$NKEYS" R16_BUILD_DIR="$NEWELF"
    export R16_LIQ_HEALTH=/tmp/lean-r16-new/liquidator-$(basename "$NEWM" .json).health.json
    stamp scripts/lean-mainnet-r16-migrate.ts
    SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r16-migrate.ts --devnet "$@" 2>&1 | mask | tee -a "$LOG" ;;
  exitproof)
    # the NEW round wound down by the same close-out code, after its upgrade keys were burned
    export R16_EXIT_PROOF=yes R16_MANIFEST="$NEWM" R16_NEW_MANIFEST="$D/manifest-exitproof-unused.json" R16_KEY_DIR="$D/no-keys" R16_STATE="$D/exitproof.state.json"
    stamp scripts/lean-mainnet-r16-migrate.ts
    SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-mainnet-r16-migrate.ts --devnet --until=3 "$@" 2>&1 | mask | tee -a "$LOG" ;;
  op8)
    # the vault op 8 (CancelVaultAmmExit) behaviour check on the NEW manifest (before its burn); the vault bytes are 85709e4's
    isdevnet "$NEWM" || exit 2
    stamp "$D/op8.ts"
    R16_OP8_MANIFEST="$NEWM" R16_OP8_KEYS="$NKEYS" R16_OP8_STATE="$D/op8.state.json" SOLANA_RPC_URL="$RPC" npx tsx "$D/op8.ts" "$@" 2>&1 | mask | tee -a "$LOG" ;;
  dust)
    # #192 on the bytes of one manifest's deployed programs (both cores are a79323f1 in this rehearsal: the r16 core is r15's)
    M=$([ "$1" = new ] && echo "$NEWM" || echo "$MIRROR")
    isdevnet "$M" || { echo "$M is not a devnet manifest" >&2; exit 2; }
    stamp "$D/dust192.ts"
    DUST_MANIFEST="$M" DUST_LABEL="$1" DUST_KEYS="$KROOT/dust-$1" DUST_STATE="$D/dust192-$1.state.json" SOLANA_RPC_URL="$RPC" npx tsx "$D/dust192.ts" 2>&1 | mask | tee -a "$LOG" ;;
  freezebed)
    # the MAINNET branch of step 4 (InitDex allowFreeze 1, InitReward, CreateMarket) on a devnet mint WITH a freeze
    # authority, on fresh ids of the frozen 85709e4 ELFs; stops after the markets (V2_STOP_AFTER=markets)
    FB="$D/manifest-freeze-bed.json"
    { SOLANA_RPC_URL="$RPC" SEED_MANIFEST="$FB" npx tsx "$D/freeze-mint-seed.ts"
      V2_KEY_DIR="$KROOT/freezebed" V2_MANIFEST="$FB" V2_REF_MANIFEST="$WT/lean-mainnet-v12.json" V2_BUILD_DIR="$NEWELF" V2_ROUND=16 V2_ALLOW_FREEZE=1 V2_STOP_AFTER=markets \
        IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=300 \
        VAULT_LOCKUP_SLOTS=300 VAULT_WITHDRAW_DELAY_SLOTS=300 AMM_COOLDOWN_SLOTS=300 PRIZE_USD=20 BUFFER_USD=20 LIQ_LAYOUT=shared LIQ_USD=20 SOLANA_RPC_URL="$RPC" npx tsx scripts/lean-v2-deploy.ts --devnet; } 2>&1 | mask | tee "$LOG" ;;
  op9bed)
    # a fresh bed for the #194 scenarios: new = frozen-85709e4 (round 16), ctl = frozen-a653dcf (round-15 bytes, control)
    B="$1"; [ "$B" = new ] || [ "$B" = ctl ] || { echo "op9bed new|ctl" >&2; exit 64; }
    BD="$D/op9-bed-$B"; mkdir -p "$BD"
    ELF=$([ "$B" = new ] && echo "$NEWELF" || echo "$CTLELF"); PINS=$([ "$B" = new ] && echo "$D/pins-85709e4.json" || echo "$WT/lean-devnet/r15-rehearsal-a653dcf/pins-a653dcf.json")
    ROUND=$([ "$B" = new ] && echo 16 || echo 15)
    V2_KEY_DIR="$KROOT/op9-$B" V2_MANIFEST="$BD/manifest-op9-$B.json" UB_PINS="$PINS" UB_OUT="$BD" V2_BUILD_DIR="$ELF" V2_ROUND="$ROUND" VAULT_PROBE_USD=20 IM_BPS=500 MM_BPS=250 MAX_MOVE_BPS=5 MAX_FRONT_BPS=5000 \
      PRIZE_USD="${PRIZE_USD:-200}" INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=0 BUFFER_AUTH=module BUFFER_USD=20 LIQ_USD=20 \
      INS_WITHDRAW_DELAY_SLOTS=300 BUFFER_WITHDRAW_DELAY_SLOTS=300 VAULT_LOCKUP_SLOTS=60 VAULT_WITHDRAW_DELAY_SLOTS=150 AMM_COOLDOWN_SLOTS=150 LIQ_LAYOUT=shared \
      SOLANA_RPC_URL="$RPC" npx tsx scripts/_ub-deploy.ts --devnet 2>&1 | mask | tee "$LOG" ;;
  op9)
    B="$1"; shift; BM="$D/op9-bed-$B/manifest-op9-$B.json"
    isdevnet "$BM" || { echo "$BM is not a devnet manifest" >&2; exit 2; }
    stamp "$D/op9.ts"
    OP9_MANIFEST="$BM" OP9_LABEL="$B" OP9_KEYS="$KROOT/op9-$B" OP9_STATE="$D/op9-$B.state.json" SOLANA_RPC_URL="$RPC" npx tsx "$D/op9.ts" "$@" 2>&1 | mask | tee -a "$LOG" ;;
  keepers)
    isdevnet "$NEWM" || { echo "$NEWM is not a devnet manifest" >&2; exit 2; }
    R9_SCRATCH=/tmp/lean-r16-new R9_MANIFEST="$NEWM" R9_KEY_DIR="$NKEYS" scripts/lean-r9-devnet.sh "$@" "$D/keepers-new" 2>&1 | mask | tee "$LOG" ;;
  run)
    R9_MANIFEST="${R9_MANIFEST:-$NEWM}" R9_KEY_DIR="${R9_KEY_DIR:-$NKEYS}" LEAN_MANIFEST="${R9_MANIFEST:-$NEWM}" scripts/lean-r9-devnet.sh run "$@" 2>&1 | mask | tee "$LOG" ;;
  *) echo "usage: r16.sh deploy|old|oldkeepers|burn|third|migrate|exitproof|keepers|run|op8|dust|freezebed|op9bed|op9 <log> ..." >&2; exit 64 ;;
esac
rc=${PIPESTATUS[0]}; echo "exit=$rc" >> "$LOG"; exit "$rc"
