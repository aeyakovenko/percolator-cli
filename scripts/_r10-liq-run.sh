#!/usr/bin/env bash
# DEVNET ONLY. Phases of the round-10 liquidation rehearsal (scripts/_r10-liq.sh: mock-Pyth bed on the 9db4c10 matcher /
# vault with the AMM entry cap, production liquidator of this checkout). Everything these phases SEND is the funder's
# setup ("SETUP ..."); liquidations, unloads, refreshes and ClearDeadLeg are the liquidator's.
#   start   keepers up, the vault request queued early, the canary (its preflight reports the AMM's room)
#   p1      cross + canary liquidation with unloads that REDUCE the AMM's inventory (never capped)
#   p2      the CAPPED unload: LP equity lowered to ~$700 (vault withdraw), a ~19x short BTC victim on the AMM's own side,
#           taker 609 / pass probes, BTC +3.3 %: takeover, the unload cut to the entry cap's room, then room appears
#   p3      fronting + repay, bankruptcy into the buffer POOL, a dead leg next to live legs
#   p4      the vault once the LP is flat and refreshed: cancel + new request, withdraw == live NAV share
set -uo pipefail
cd "$(dirname "$0")/.."
R=scripts/_r10-liq.sh; B="$R bed"; Q="$R run scripts/_r9-liq9-pools.ts"; T="$R run scripts/_r10-liq-tool.ts"
L="$PWD/lean-devnet/9db4c10/liq10"; K="$HOME/.config/solana/lean-9db4c10-liq10-devnet"
lines() { grep -vc '^npm' "$L/keepers/liquidator.out" 2>/dev/null || echo 0; }
canary() { CANARY_MANIFEST="$L/manifest-liq10-devnet.json" CANARY_KEY_DIR="$K" CANARY_STATE="$L/canary-state.json" CANARY_USD=9 $R run scripts/lean-canary.ts --devnet "$@"; }
case "${1:?phase}" in
  start)
    $R drive-start; $R liq-start
    { $B sizes; $B state "liq10 after the deploy"; $Q vault; $T cap "after the deploy"; $Q vault-request 800000000; } > "$L/02-programs-sizes-state-vault-entry-cap.txt" 2>&1
    canary > "$L/03-canary-open-preflight-reports-the-room.txt" 2>&1
    $T cap "canary open" >> "$L/03-canary-open-preflight-reports-the-room.txt" 2>&1 ;;
  p1)
    { $B state "P1 before (liquidator on)"; $T cap "P1 before"; $B goto -2.66 2.66 "P1: against the cross and the canary"; sleep 25; $B state "P1 after -2.66 / +2.66"; $T cap "P1 after the takeovers and unloads"; } > "$L/10-cross-and-canary-liquidation-unloads-reduce-the-AMM.txt" 2>&1
    { $B goto 0 0 "back to the initial prices"; sleep 6; canary --close | tail -5; $B deposit cross 28.8; $B open cross BTC long 19000; $B open cross ETH short 633333; $B state "cross restored (SETUP)"; $T cap "cross restored"; } > "$L/11-SETUP-back-to-0-canary-closed-cross-restored.txt" 2>&1 ;;
  p2)
    { echo "--- the vault's 5 x IM rule on a PAYING burn (the LP holds its inventory), then LP equity lowered to ~\$700 by a withdrawal:"
      VL=$($Q vault | grep PercolatorVault); echo "$VL"
      NAV=$(echo "$VL" | sed -E 's/.*NAV \$([0-9.]+) .*/\1/'); TS=$(echo "$VL" | sed -E 's/.*totalShares ([0-9]+) .*/\1/')
      BURN=$(python3 -c "print(int((float('$NAV') - 700.0) / float('$NAV') * int('$TS')))")
      echo "NAV \$$NAV, totalShares $TS -> burn $BURN shares"
      $Q vault-sim 800000000; $Q vault-withdraw "$BURN"; $T cap "after the vault withdrawal"
      echo "--- a ~19x SHORT BTC victim (third party) opens against the AMM: the LP's BTC short shrinks"; $B new vs 32; $B open vs BTC short 12000; $T cap "victim short open: the LP's BTC short is small, its IM room too"
      echo "--- the entry cap from the TAKER side (nothing sent):"; $B new tk 60; $T taker tk BTC long 2900; $T taker tk BTC long 1500
      $B state "P2 before the move (liquidator on)"; } > "$L/12-entry-cap-setup-vault-5xIM-taker-609-and-pass.txt" 2>&1
    { $B goto 3.3 0 "P2: BTC +3.3 %: the short victim falls below maintenance"; sleep 45; $B state "P2 at BTC +3.3 %: takeover done, the unload is cut to the entry cap"; $T cap "the unload is capped (the rest stays in the takeover portfolio)"
      echo "--- liquidator.out has $(lines) lines; room appears: the vault is funded again"; $T vault-deposit 400; sleep 30; $B state "P2 after the room appeared"; $T cap "after the room appeared"; } > "$L/13-capped-unload-then-room-appears.txt" 2>&1 ;;
  p3)
    { $B goto 0 0 "back to the initial prices, liquidator ON"; sleep 6; $R liq-stop; sleep 6; $B goto -3 -3 "P3: both marks -3 %, liquidator OFF"; $Q pool ETH ins; $B refresh cross ETH; echo "--- during the front:"; $Q pool ETH ins
      echo "--- liquidator START (line $(lines))"; $R liq-start; sleep 40; echo "--- after the liquidator's repay:"; $Q pool ETH ins; $B state "P3 after 40 s of the liquidator"; } > "$L/14-fronting-insurance-pool-repay-own-winner.txt" 2>&1
    { $R liq-stop; sleep 6; $B victim victim1 BTC long 2 18; $B goto -9.4 -9.4 "P3b: both marks 6.6 % further down, liquidator OFF"; $B state "P3b: victim1 bankrupt, liquidator OFF"; $Q pool BTC buf
      echo "--- liquidator START (line $(lines))"; $R liq-start; sleep 45; $B state "P3b after 45 s of the liquidator"; $Q pool BTC buf; } > "$L/15-bankruptcy-buffer-pool-charge.txt" 2>&1
    { $R liq-stop; sleep 6; $B flat cross ETH; $B victim victim2 ETH long 2 18; $B state "P3c: ETH holds only victim2 (sole long) and the vault LP (short); BTC legs stay LIVE"; $B goto -9.4 -15.4 "P3c: ETH 6.6 % further down, liquidator OFF"; $B state "P3c: victim2 bankrupt, liquidator OFF"
      echo "--- liquidator START (line $(lines))"; $R liq-start; sleep 50; $B state "P3c after 50 s of the liquidator"; } > "$L/16-dead-leg-next-to-live-legs-cleared.txt" 2>&1 ;;
  p4)
    { echo "--- the funder's portfolios close what they still hold (SETUP): the LP goes flat"; for n in cross tk vs canary; do for s in BTC ETH; do $B flat "$n" "$s"; done; done; sleep 15; $B state "P4: positions closed"; $Q vault
      echo "--- the request queued at the start is cancelled and made again now that the LP is flat and refreshed (its cap = today's NAV share):"; $T vault-cancel; $Q vault-request; $Q vault-withdraw; $B state "FINAL"; } > "$L/17-vault-after-LP-flat-cancel-request-withdraw-live-NAV.txt" 2>&1 ;;
  *) echo "usage: $0 start|p1|p2|p3|p4" >&2; exit 64 ;;
esac
echo "phase $1 done"
