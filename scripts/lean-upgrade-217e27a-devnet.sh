#!/usr/bin/env bash
# DEVNET ONLY. MATCHER-ONLY in-place upgrade proof: OracleAmmMatcher e3e534d -> 217e27a (percolator-lean #14: increasing
# quotes fail closed with 604 instead of being clamped onto the mark's maxMove band) on a NO-ADMIN mirror in the mainnet
# shape (every role burned, ownerless Pyth-fed ctx, LP holding inventory on BTC and ETH).
#
# Mirror (old binaries -> no-admin e3e534d), exactly as the e3e534d proof built it:
#   OUT_DIR=<new dir> CORE_SO=$STAGING/9431d62/percolator.so bash scripts/lean-upgrade-mirror-current.sh
#   scripts/lean-r4-eth-devnet-run.sh scripts/lean-mainnet-r4-pyth.ts --live --rotate
#   AMM_BASE_SPREAD_BPS=5 AMM_REDUCE_SPREAD_BPS=5 AMM_MAX_SKEW_BPS=1 AMM_CROSS_BETA_BPS=1 AMM_VOL_MULT_BPS=5000 \
#     scripts/lean-r4-eth-devnet-run.sh scripts/lean-mainnet-r4-amm-params.ts --live
#   scripts/lean-r4-tight-devnet-keepers.sh start pre; scripts/lean-r4-eth-devnet-run.sh scripts/_lean-upgrade-e3e534d-probes.ts inventory
#   TAG=p2-mainnet-script scripts/lean-upgrade-e3e534d-devnet.sh mainnet-script     # burns + the four e3e534d deploys
#   TAG=p3-ammpyth scripts/lean-upgrade-e3e534d-devnet.sh amm-pyth                  # ownerless Pyth-fed ctx, LP re-bound
# Stages (in order; each writes $OUT_DIR/x217-<stage>-*.log):
#   before   [Pyth-only keepers] mainnet preflight script (read-only; snapshot of the ctx bytes), all four fill kinds on
#            BTC + ETH == the e3e534d replica, side ctx with edge > band: fills CLAMPED at the band edge (the old
#            behaviour), LP withdraws free collateral
#   matcher  mainnet preflight again (snapshot), then [keepers stopped] byte dump of every account of all four programs, `solana program deploy` of the 217e27a
#            oracle_amm_matcher.so ONLY — with the flags of the mainnet command — byte dump, diff (must be 0)
#   after    [Pyth-only keepers] mainnet script --verify (code hash, ctx vs snapshot, simulated quotes == replica), all
#            four fill kinds == the 217e27a replica, side ctx: the clamped quotes are now 604 (simulated + landed),
#            reducing still fills, LP withdraws free collateral; keeper totals
#   soak     [Pyth-only keepers at the 2 bps mainnet trigger] SOAK_S seconds of posts + cranks, reference-gap samples, fills
#   stale    [keepers stopped] Pyth accounts older than maxFeedAge: increasing AND reducing fills rejected (300)
#   rollback [keepers stopped] redeploy the e3e534d matcher (dump / diff 0) — the way back, should it ever be needed
# Usage: OUT_DIR=<mirror dir> [NEW=<dir with the 217e27a oracle_amm_matcher.so>] scripts/lean-upgrade-217e27a-devnet.sh <stage>
set -uo pipefail
STAGE="${1:?stage}"
OUT_DIR="${OUT_DIR:?set OUT_DIR}"; export OUT_DIR
S="${STAGING:-/home/ubuntu/build-tree/staging}"; NEW="${NEW:-$S/217e27a}"; OLD="$S/e3e534d"
cd "$(dirname "$0")/.."
R=scripts/lean-r4-eth-devnet-run.sh; PR=scripts/_lean-upgrade-217e27a-probes.ts; EP=scripts/_lean-upgrade-e3e534d-probes.ts; K=scripts/lean-r4-tight-devnet-keepers.sh
MS=scripts/lean-mainnet-r4-217e27a.ts
TAG="${TAG:-$STAGE}"
rc=0
run() { local name="$1"; shift; "$@" > "$OUT_DIR/x217-$TAG-$name.log" 2>&1; local e=$?; echo "[$TAG/$name] exit $e | $(grep -E "ok, |X217-PROBE|E3E-PROBE|diff .* accounts changed|Program Id|Signature|R4-217E27A" "$OUT_DIR/x217-$TAG-$name.log" | tail -n 1 | cut -c1-230)"; [ $e -eq 0 ] || rc=1; }
keepers_stop() { bash "$K" stop; sleep 3; }
keepers_pyth() { FEED_ONLY=0 FEED_BOOK_VOL=0 THRESHOLD_BPS="${PYTH_THRESHOLD_BPS:-5}" MIN_INTERVAL_MS=1000 HEARTBEAT_FRACTION=0.011 BUDGET_SOL_PER_DAY="${BUDGET_SOL_PER_DAY:-2}" BUDGET_DIR="$OUT_DIR/budget-x217-$TAG" bash "$K" start "x217-$TAG"; sleep 25; }
keeper_totals() { grep -h "final:\|ALARM\|ERROR" "$OUT_DIR"/tight-x217-$TAG-keeper-*.log | cut -c26-360 | tail -n 8; }
# the mainnet command, against the mirror: program id given as an ADDRESS (not a keypair), upgrade authority = the funder, --use-rpc
deploy_matcher() {
  local so="$1" rpc id
  { set +x; } 2>/dev/null   # xtrace off: the keyed URL is in the assignment and on the deploy command line below
  rpc="https://devnet.helius-rpc.com/?api-key=$(tr -d ' \n' < "$HOME/.helius")"
  id="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).ammVault.matcherProgram)' "$OUT_DIR/manifest.json")"
  [ "$("$HOME/.local/agave-latest/bin/solana" genesis-hash -u "$rpc" 2>/dev/null)" = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" ] || { echo "refusing: RPC is not devnet" >&2; return 1; }
  echo "deploy oracle_amm_matcher $id <- $so (sha256 $(sha256sum "$so" | cut -d' ' -f1), $(stat -c %s "$so") B)"
  echo "\$ ~/.local/agave-latest/bin/solana program deploy $so --program-id $id --upgrade-authority ~/.config/solana/id.json -k ~/.config/solana/id.json -u <devnet RPC> --use-rpc"
  "$HOME/.local/agave-latest/bin/solana" program deploy "$so" --program-id "$id" --upgrade-authority "$HOME/.config/solana/id.json" -k "$HOME/.config/solana/id.json" -u "$rpc" --use-rpc 2>&1 \
    | sed -E 's/api-key=[^ "&]*/api-key=***/g' | grep -E '^(Program Id|Signature|Error|error)' || { echo "deploy produced no result line" >&2; return 1; }
}
case "$STAGE" in
  before)
    keepers_pyth
    STAGING="$NEW" run preflight "$R" "$MS"
    run fills "$R" "$PR" fills
    [ "${SKIP_SIDE:-0}" = "1" ] || run side-setup "$R" "$PR" side-setup
    run lpwithdraw "$R" "$PR" lpwithdraw
    keepers_stop; keeper_totals ;;
  matcher)
    keepers_pyth
    STAGING="$NEW" run preflight "$R" "$MS"            # fresh snapshot of the ctx / LP bytes right before the deploy
    keepers_stop
    run dump-pre "$R" "$EP" dump "x217-$TAG-pre"
    run deploy-matcher deploy_matcher "$NEW/oracle_amm_matcher.so"
    run dump-post "$R" "$EP" dump "x217-$TAG-post"
    run diff "$R" "$EP" diff "x217-$TAG-pre" "x217-$TAG-post" --expect-none ;;
  after)
    keepers_pyth
    STAGING="$NEW" run verify "$R" "$MS" --verify
    run fills "$R" "$PR" fills
    [ "${SKIP_SIDE:-0}" = "1" ] || run side-after "$R" "$PR" side-after
    run lpwithdraw "$R" "$PR" lpwithdraw
    run fills2 "$R" "$PR" fills
    keepers_stop; keeper_totals ;;
  fills)                       # re-run of the four-kind walk alone (either revision)
    keepers_pyth
    run fills "$R" "$PR" fills
    keepers_stop ;;
  verify)                      # the mainnet --verify alone + what the e3e534d runbook script (DRY) makes of the new state
    keepers_pyth
    STAGING="$NEW" run verify "$R" "$MS" --verify
    run e3e-runbook-dry "$R" scripts/lean-mainnet-r4-e3e534d.ts
    keepers_stop ;;
  soak)                        # the keepers' Pyth-only loop at the mainnet trigger (2 bps) for SOAK_S seconds, plus a fill walk
    PYTH_THRESHOLD_BPS=2 keepers_pyth
    run gapwatch "$R" "$EP" gapwatch "${SOAK_S:-300}" pyth
    run fills "$R" "$PR" fills
    keepers_stop; keeper_totals ;;
  stale)
    keepers_stop
    run pythstale "$R" "$EP" pythstale
    run cons "$R" "$PR" cons "with the oracle stale" ;;
  rollback)
    keepers_stop
    run dump-pre "$R" "$EP" dump "x217-$TAG-pre"
    run deploy-matcher deploy_matcher "$OLD/oracle_amm_matcher.so"
    run dump-post "$R" "$EP" dump "x217-$TAG-post"
    run diff "$R" "$EP" diff "x217-$TAG-pre" "x217-$TAG-post" --expect-none ;;
  *) echo "unknown stage $STAGE" >&2; exit 2 ;;
esac
exit $rc
