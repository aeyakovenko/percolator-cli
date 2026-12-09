#!/usr/bin/env bash
# DEVNET ONLY. Round 9 (percolator-lean f09ce3f: dual-mode insurance / buffer pools, queued vault exits, AMM ctx with a
# cooldown) rehearsed on a devnet mirror of the live round 8 (lean-devnet/9f41737/manifest-r8-mirror.json: the six live
# ELFs, 160 B insurance pools with 104 B receipts, a 264 B PercolatorVault with an 88 B receipt, a 1,712 B OracleAmm ctx).
#   scripts/lean-r9-devnet.sh run <script.ts> [args]      a script with the mirror's manifest / keys and the devnet RPC
#   scripts/lean-r9-devnet.sh upgrade <program> <rev>     IN-PLACE upgrade (or rollback) of one of the mirror's programs
#                                                         to /home/ubuntu/build-tree/<rev>/percolator-lean/build/<program>.so:
#                                                         extend if the ELF is larger than the code space, write-buffer,
#                                                         upgrade, on-chain sha256 == the local ELF
# The RPC is the Helius devnet endpoint; its key is read from ~/.helius into the URL only and masked in every output.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd); cd "$REPO"
D=lean-devnet/9f41737
MANI="${R9_MANIFEST:-$REPO/$D/manifest-r8-mirror.json}"
KEYS="${R9_KEY_DIR:-$HOME/.config/solana/lean-9f41737-inplace-devnet}"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
SOLANA="${SOLANA_CLI:-$HOME/.local/agave-latest/bin/solana}"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn'; }
grep -q '"cluster": "devnet' "$MANI" || { echo "$MANI is not a devnet manifest" >&2; exit 2; }
SCRATCH="${R9_SCRATCH:-${TMPDIR:-/tmp}/lean-r9-rehearsal}"; TAG=$(basename "$MANI" .json)
case "${1:-}" in
  start)   # the PRODUCTION start scripts (2 keepers + liquidator) on $MANI; logs under ${2:-<manifest dir>/keepers}
    L="${2:-$(dirname "$MANI")/keepers-$TAG}"; mkdir -p "$L" "$SCRATCH"
    printf 'ORACLE_KEYPAIR=%s\nFEE_PAYER=oracle\nBUDGET_SOL_PER_DAY=5\n' "$KEYS/liquidator.json" > "$SCRATCH/keepers-$TAG.env"
    printf 'LIQUIDATOR_KEYPAIR=%s\nBUFFER_MIN_USD=1\nBUDGET_SOL_PER_DAY=5\nLOCK_FILE=%s\nHEALTH_FILE=%s\nBUDGET_DIR=%s\n' "$KEYS/liquidator.json" "$SCRATCH/liquidator-$TAG.lock" "$SCRATCH/liquidator-$TAG.health.json" "$SCRATCH/liq-budget-$TAG" > "$SCRATCH/liquidator-$TAG.env"
    unset LEAN_RPC_URL SOLANA_RPC_URL
    LEAN_MANIFEST="$MANI" LEAN_R5_KEEPERS_ENV="$SCRATCH/keepers-$TAG.env" R5_KEEPERS_PAUSE="$SCRATCH/keepers.pause" R5_KEEPER_LOG_DIR="$L" scripts/lean-r5-keepers-start.sh --live
    LEAN_MANIFEST="$MANI" LEAN_R5_LIQUIDATOR_ENV="$SCRATCH/liquidator-$TAG.env" R5_LIQUIDATOR_PAUSE="$SCRATCH/liquidator.pause" R5_LIQUIDATOR_LOG="$L/liquidator.out" scripts/lean-r5-liquidator-start.sh --live ;;
  stop)
    for mk in $(node -e 'const m=require(process.argv[1]);console.log(Object.values(m.markets).map(x=>x.market).join(" "))' "$MANI"); do
      f="${TMPDIR:-/tmp}/lean-quote-keeper-$mk.lock"; [ -r "$f" ] || { echo "$mk: no keeper lock"; continue; }
      pid=$(awk '{print $1; exit}' "$f"); kill -TERM "$pid" 2>/dev/null && echo "$mk: keeper pid $pid stopped" || echo "$mk: pid $pid already gone"
    done
    f="$SCRATCH/liquidator-$TAG.lock"
    if [ -r "$f" ]; then pid=$(awk '{print $1; exit}' "$f"); kill -TERM "$pid" 2>/dev/null && echo "liquidator pid $pid stopped" || echo "liquidator pid $pid already gone"; else echo "no liquidator lock $f"; fi ;;
  monitor)
    LEAN_MANIFEST="$MANI" LEAN_RPC_URL="$RPC" npx tsx scripts/_lean-oi-monitor.ts --once 2>&1 | mask ;;
  run)
    shift; R9_MANIFEST="$MANI" R9_KEY_DIR="$KEYS" SOLANA_RPC_URL="$RPC" LEAN_RPC_URL="$RPC" npx tsx "$@" 2>&1 | mask ;;
  upgrade)
    P="${2:?program}"; REV="${3:?rev}"; ELF="/home/ubuntu/build-tree/$REV/percolator-lean/build/$P.so"
    ID=$("$SOLANA" address -k "$KEYS/$P-keypair.json"); LEN=$(stat -c %s "$ELF"); SHA=$(sha256sum "$ELF" | cut -d' ' -f1)
    {
      echo "== $P $ID -> $REV ($LEN B, sha256 $SHA)"
      CUR=$("$SOLANA" program show "$ID" -u "$RPC" | awk '/Data Length/ {print $3}')
      echo "code space now: $CUR B"
      # agave 4.x: ExtendProgram takes >= 10,240 additional bytes per call (a smaller request is rejected)
      if [ "$LEN" -gt "$CUR" ]; then ADD=$((LEN - CUR)); [ "$ADD" -lt 10240 ] && ADD=10240; echo "extend by $ADD B (needed $((LEN - CUR)))"; "$SOLANA" program extend "$ID" "$ADD" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1 | grep -E '^(Extended|Error|error)'; fi
      # no solana-keygen on this box: the CLI makes the buffer keypair itself and prints "Buffer: <id>"
      WB=$("$SOLANA" program write-buffer "$ELF" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1); echo "$WB" | grep -E '^(Buffer|Error|error)'
      BUFID=$(echo "$WB" | awk '/^Buffer:/ {print $2}')
      [ -n "$BUFID" ] || { echo "write-buffer returned no buffer id: nothing upgraded"; exit 1; }
      "$SOLANA" program dump "$BUFID" "/tmp/r9-buffer-$P.bin" -u "$RPC" >/dev/null 2>&1
      echo "buffer $BUFID: first $LEN B sha256 $(head -c "$LEN" "/tmp/r9-buffer-$P.bin" | sha256sum | cut -d' ' -f1) (local ELF $SHA)"
      "$SOLANA" program upgrade "$BUFID" "$ID" -u "$RPC" -k "$HOME/.config/solana/id.json" 2>&1 | grep -E '^(Program Id|Signature|Error|error)'
      "$SOLANA" program dump "$ID" "/tmp/r9-prog-$P.bin" -u "$RPC" >/dev/null 2>&1
      echo "on chain now: first $LEN B sha256 $(head -c "$LEN" "/tmp/r9-prog-$P.bin" | sha256sum | cut -d' ' -f1); rest zero: $(tail -c +$((LEN + 1)) "/tmp/r9-prog-$P.bin" | tr -d '\0' | wc -c) non-zero bytes after the ELF"
      "$SOLANA" program show "$ID" -u "$RPC" | grep -E 'Authority|Data Length|Last Deployed'
    } 2>&1 | mask ;;
  *) echo "usage: $0 run <script.ts> [args] | upgrade <program> <rev>" >&2; exit 64 ;;
esac
exit "${PIPESTATUS[0]}"
