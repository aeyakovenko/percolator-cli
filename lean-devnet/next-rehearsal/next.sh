#!/usr/bin/env bash
# DEVNET ONLY: the rehearsal of the next round, with the frozen programs and new ids.
#   next.sh deploy             the five programs, checked against the certified hashes
#   next.sh prepare            a test token and the plan (round.json)
#   next.sh setup|trade|exit|auction [args]   the scripts of the round (without --live: a dry run)
#   next.sh late               a late keeper and the end of two markets, in a DEX of its own
#   next.sh keeper start|stop|once
#   next.sh burn               removes the upgrade keys, for ever, after the bytes on the chain are checked again
# The output is masked and kept in the state directory. The RPC is always Helius devnet, made here from ~/.helius.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); cd "$HERE/../.."
STATE=${STATE:-$HERE/run}; FROZEN=${FROZEN:?the directory of the frozen programs}
export KEYS=${KEYS:-$HOME/.config/solana/lean-next-devnet} PAYER_KEY=$HOME/.config/solana/id.json
mkdir -p "$STATE" "$KEYS"; chmod 700 "$KEYS"
RPC_URL="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"; export RPC_URL
SOLANA="$HOME/.local/agave-latest/bin/solana"
ROUND="$STATE/round.json"; DEP="$STATE/round.deployment.json"
PROGRAMS=${PROGRAMS:-"core:percolator insurance:insurance_module reward:reward_module oracleAdapter:oracle_adapter propAmm:propamm"}
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g; s/Bearer [A-Za-z0-9._-]+/Bearer ***/g' | grep --line-buffered -v 'npm warn' || true; }
run() { nice npx tsx "$@" 2>&1 | mask | tee -a "$STATE/log.txt"; }
newkey() { [ -f "$1" ] || (umask 077; node -e 'const {Keypair}=require("@solana/web3.js");require("fs").writeFileSync(process.argv[1],JSON.stringify([...Keypair.generate().secretKey]),{mode:0o600,flag:"wx"})' "$1"); }
address() { node -e 'const {Keypair}=require("@solana/web3.js");console.log(Keypair.fromSecretKey(Uint8Array.from(JSON.parse(require("fs").readFileSync(process.argv[1])))).publicKey.toBase58())' "$1"; }
# the bytes on the chain are the frozen file
same() {
  local got; got=$(mktemp "$STATE/dump.XXXX")
  "$SOLANA" program dump -u "$RPC_URL" "$1" "$got" > /dev/null 2>&1
  cmp -n "$(stat -c %s "$2")" "$got" "$2" && [ "$(tail -c +$(($(stat -c %s "$2") + 1)) "$got" | tr -d '\0' | wc -c)" = 0 ]
}
CMD=$1; shift
case "$CMD" in
  deploy)
    (cd "$FROZEN" && sha256sum -c CERTIFIED)
    for p in $PROGRAMS; do
      name=${p%%:*}; so="$FROZEN/${p##*:}.so"; key="$KEYS/program.$name.json"; newkey "$key"; id=$(address "$key")
      if ! "$SOLANA" program show -u "$RPC_URL" "$id" > /dev/null 2>&1; then
        "$SOLANA" program deploy -u "$RPC_URL" -k "$PAYER_KEY" --program-id "$key" --upgrade-authority "$PAYER_KEY" --use-rpc \
          --max-len "$(stat -c %s "$so")" "$so" 2>&1 | mask | tail -1
      fi
      same "$id" "$so" && echo "$name $id is the certified file"
    done ;;
  prepare)
    node -e 'const [out,...a]=process.argv.slice(1);require("fs").writeFileSync(out,JSON.stringify(Object.fromEntries(a.map(x=>x.split("=")))))' "$STATE/programs.json" \
      $(for p in $PROGRAMS; do echo "${p%%:*}=$(address "$KEYS/program.${p%%:*}.json")"; done)
    run lean-devnet/next-rehearsal/prepare.ts "$ROUND" "$STATE/programs.json" ;;
  setup) run scripts/next-setup.ts "$ROUND" "$@" ;;
  trade) TRADER_KEY="$KEYS/trader-owner.json" run scripts/next-trade.ts "$DEP" "$@" ;;
  exit) run scripts/next-exit.ts "$DEP" "$@" ;;
  late) run lean-devnet/next-rehearsal/late-keeper.ts "$STATE/programs.json" ;;
  auction) run scripts/next-auction.ts "$DEP" "$@" ;;
  keeper)
    export KEEPER_KEY="$KEYS/keeper.json"
    case "$1" in
      once) run scripts/next-keeper.ts "$DEP" --once "${@:2}" ;;
      start) [ ! -f "$STATE/keeper.pid" ] || { echo "stop it first"; exit 1; }
        setsid nohup node --import tsx scripts/next-keeper.ts "$DEP" --live >> "$STATE/keeper.log" 2>&1 < /dev/null &
        echo $! > "$STATE/keeper.pid" ;;
      stop) kill "$(cat "$STATE/keeper.pid")"; mv "$STATE/keeper.pid" "$STATE/keeper.last-pid" ;;
    esac ;;
  burn)
    for p in $PROGRAMS; do
      id=$(address "$KEYS/program.${p%%:*}.json"); same "$id" "$FROZEN/${p##*:}.so"
      "$SOLANA" program set-upgrade-authority -u "$RPC_URL" -k "$PAYER_KEY" "$id" --final 2>&1 | mask | tail -1
      "$SOLANA" program show -u "$RPC_URL" "$id" 2>&1 | mask | grep Authority
    done ;;
  *) echo "there is no command $CMD"; exit 1 ;;
esac
