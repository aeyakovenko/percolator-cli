#!/usr/bin/env bash
# DEVNET ONLY. In-place upgrade proof 9431d62 (core / oracle_adapter / reward_module) + b8cca72 (OracleAmmMatcher) ->
# e3e534d ("zero admin keys") on a mirror in the CURRENT MAINNET SHAPE:
#   OUT_DIR=<new dir> CORE_SO=$STAGING/9431d62/percolator.so bash scripts/lean-upgrade-mirror-current.sh
#   then (admin-gated, so BEFORE the upgrade): lean-mainnet-r4-pyth.ts --live --rotate, lean-mainnet-r4-amm-params.ts
#   --live (5/5/1/1, volMult 5000), and `_lean-upgrade-e3e534d-probes.ts inventory` with the keepers running.
# Stages (run them in order; each writes $OUT_DIR/e3e-<stage>-*.log):
#   before     keepers on the OLD binaries: admin ops (all alive), vol booking, vol state samples, AMM smoke
#   core       [keepers stopped] byte dump, upgrade percolator + oracle_adapter + reward_module, byte dump, diff (must be 0)
#   smoke-a    NEW core + OLD matcher: admin ops, keepers, AMM smoke                      (matcher still owner-updatable)
#   matcher    [keepers stopped] byte dump, upgrade oracle_amm_matcher, byte dump, diff (must be 0)
#   smoke-b    everything on e3e534d: admin ops (all dead), vol booking (606 bare / OK with RefreshLeg), keepers with the
#              refresh, vol samples, AMM smoke, Pyth cranks, reward epochs (BTC + ETH), monitor
#   rollback   [keepers stopped] redeploy the OLD binaries: admin ops alive again (the bytes were never touched)
#   mainnet-script  the MAINNET runbook script itself, --live against the mirror (after `rollback`): preflight, explicit
#              burns with the rightful keys on the OLD binaries (market admin, adapter admin, AMM owner -> 0; DEX admin
#              -> incinerator), the four deploys, dead-op verification, manifest record
#   pythctx    a NEW ownerless ctx reading the markets' own Pyth price accounts, with its own fresh LP (side probe)
#   adapter    the Pyth oracle_adapter after the upgrade: cfg frozen, crank permissionless, no rotation
#   gap-custom |Hermes - on-chain AMM reference| with today's keepers (Custom feed, 2 bps move writes)
#   amm-pyth   the vault moves onto the Pyth accounts: Pyth-ONLY keepers (FEED_ONLY=0: no Custom feed write), the mainnet
#              script --live creates the ownerless ctx + re-binds the LP (inventory stays), live fills == replica,
#              |Hermes - Pyth account| gap, keeper cost; then keepers stopped: the vault fails closed (300)
#   unwind     [keepers stopped] full no-stranding unwind (no admin: wind-down only after the oracle went stale)
# The mirror's programdata accounts were created with the OLD ELF sizes; the Agave 4.4.1 CLI extends them during the
# deploy (mainnet: percolator 160,000 B, the others 40,000 / 45,520 B — nothing to extend there).
set -uo pipefail
STAGE="${1:?stage}"
OUT_DIR="${OUT_DIR:?set OUT_DIR}"; export OUT_DIR
S="${STAGING:-/home/ubuntu/build-tree/staging}"; NEW="$S/e3e534d"; OLD="$S/9431d62"; OLD_AMM="$S/b8cca72"
cd "$(dirname "$0")/.."
R=scripts/lean-r4-eth-devnet-run.sh; PR=scripts/_lean-upgrade-e3e534d-probes.ts; D=scripts/lean-r4-eth-devnet-deploy.sh; K=scripts/lean-r4-tight-devnet-keepers.sh
TAG="${TAG:-$STAGE}"
rc=0
run() { local name="$1"; shift; "$@" > "$OUT_DIR/e3e-$TAG-$name.log" 2>&1; local e=$?; echo "[$TAG/$name] exit $e | $(grep -E "ok, |E3E-PROBE|diff .* accounts changed|cranked|epoch cycle|DONE|SKIP|ALERT|baseline|Program Id|Signature|Extended" "$OUT_DIR/e3e-$TAG-$name.log" | tail -n 1 | cut -c1-230)"; [ $e -eq 0 ] || rc=1; }
keepers_stop() { bash "$K" stop; sleep 3; }
smoke_amm() { AMM_FLOOR_FEE_MULT="${AMM_FLOOR_FEE_MULT:-2}" "$R" scripts/lean-mainnet-r4-amm-b8208ca.ts --live || AMM_FLOOR_FEE_MULT="${AMM_FLOOR_FEE_MULT:-2}" "$R" scripts/lean-mainnet-r4-amm-b8208ca.ts --live; }
case "$STAGE" in
  before)
    run ops "$R" "$PR" ops alive
    EXPECT=b8cca72 run volbook "$R" "$PR" volbook
    run volwatch "$R" "$PR" volwatch "${VOLWATCH_S:-240}"
    run amm-smoke smoke_amm ;;
  core)
    keepers_stop
    run dump-pre "$R" "$PR" dump "$TAG-pre"
    run deploy-core bash "$D" percolator "$NEW/percolator.so"
    run deploy-adapter bash "$D" oracle_adapter "$NEW/oracle_adapter.so"
    run deploy-reward bash "$D" reward_module "$NEW/reward_module.so"
    run dump-post "$R" "$PR" dump "$TAG-post"
    run diff "$R" "$PR" diff "$TAG-pre" "$TAG-post" --expect-none ;;
  matcher)
    keepers_stop
    run dump-pre "$R" "$PR" dump "$TAG-pre"
    run deploy-matcher bash "$D" oracle_amm_matcher "$NEW/oracle_amm_matcher.so"
    run dump-post "$R" "$PR" dump "$TAG-post"
    run diff "$R" "$PR" diff "$TAG-pre" "$TAG-post" --expect-none ;;
  smoke-a)
    run ops "$R" "$PR" ops alive
    bash "$K" start "$TAG"; sleep 20
    EXPECT=b8cca72 run volbook "$R" "$PR" volbook
    run amm-smoke smoke_amm
    keepers_stop; grep -h "final:" "$OUT_DIR"/tight-$TAG-keeper-*.log | cut -c26-330 ;;
  smoke-b)
    run ops "$R" "$PR" ops dead
    EXPECT=e3e534d run volbook "$R" "$PR" volbook
    bash "$K" start "$TAG"; sleep 20
    run volwatch "$R" "$PR" volwatch "${VOLWATCH_S:-240}"
    run amm-smoke smoke_amm
    run eth-probes "$R" scripts/_r4-eth-devnet-probes.ts          # ETH wash trades: reward fees for the epoch below
    LEAN_SYMBOL=ETH MIN_NET_USD=-10 SOL_PRICE_USD=150 REWARD_BID_STATE_FILE="$OUT_DIR/reward-bid-eth-state-$TAG.json" run reward-eth timeout 500 "$R" scripts/_lean-r3-reward-bid.ts --live
    MIN_NET_USD=-10 SOL_PRICE_USD=150 REWARD_BID_STATE_FILE="$OUT_DIR/reward-bid-btc-state-$TAG.json" run reward-btc timeout 500 "$R" scripts/_lean-r3-reward-bid.ts --live
    run monitor timeout 60 "$R" scripts/_lean-oi-monitor.ts --once
    keepers_stop; grep -h "final:\|ALARM\|ERROR" "$OUT_DIR"/tight-$TAG-keeper-*.log | cut -c26-330 | tail -n 12 ;;
  rollback)
    keepers_stop
    run dump-pre "$R" "$PR" dump "$TAG-pre"
    run deploy-core bash "$D" percolator "$OLD/percolator.so"
    run deploy-adapter bash "$D" oracle_adapter "$OLD/oracle_adapter.so"
    run deploy-reward bash "$D" reward_module "$OLD/reward_module.so"
    run deploy-matcher bash "$D" oracle_amm_matcher "$OLD_AMM/oracle_amm_matcher.so"
    run dump-post "$R" "$PR" dump "$TAG-post"
    run diff "$R" "$PR" diff "$TAG-pre" "$TAG-post" --expect-none
    run ops "$R" "$PR" ops alive ;;
  mainnet-script)
    keepers_stop
    run dry "$R" scripts/lean-mainnet-r4-e3e534d.ts --keep-custom-feed
    run live "$R" scripts/lean-mainnet-r4-e3e534d.ts --live --keep-custom-feed
    run live-again "$R" scripts/lean-mainnet-r4-e3e534d.ts --live --keep-custom-feed      # idempotent: nothing left to do
    run ops "$R" "$PR" ops dead ;;
  pythctx)
    run pythctx "$R" "$PR" pythctx ;;
  adapter)
    bash "$K" start "$TAG"; sleep 20
    run adapter "$R" "$PR" adapter
    keepers_stop ;;
  gap-custom)
    bash "$K" start "$TAG"; sleep 25
    run gapwatch "$R" "$PR" gapwatch "${GAP_S:-240}" custom
    keepers_stop; grep -h "final: feed\|final: pyth" "$OUT_DIR"/tight-$TAG-keeper-*.log | cut -c26-330 ;;
  amm-pyth)
    cp "$OUT_DIR/manifest.json" "$OUT_DIR/manifest.before-amm-pyth.json"
    FEED_ONLY=0 FEED_BOOK_VOL=0 THRESHOLD_BPS="${PYTH_THRESHOLD_BPS:-2}" MIN_INTERVAL_MS=1000 HEARTBEAT_FRACTION=0.011 BUDGET_SOL_PER_DAY="${BUDGET_SOL_PER_DAY:-2}" BUDGET_DIR="$OUT_DIR/budget-$TAG" bash "$K" start "$TAG"; sleep 25
    run live "$R" scripts/lean-mainnet-r4-e3e534d.ts --live
    run pythfills "$R" "$PR" pythfills
    run gapwatch "$R" "$PR" gapwatch "${GAP_S:-240}" pyth
    keepers_stop; grep -h "final: feed\|final: pyth" "$OUT_DIR"/tight-$TAG-keeper-*.log | cut -c26-330
    run pythstale "$R" "$PR" pythstale ;;
  unwind)
    keepers_stop
    run unwind npx -y tsx scripts/_lean-upgrade-unwind-r4.ts ;;
  *) echo "unknown stage $STAGE" >&2; exit 2 ;;
esac
exit $rc
