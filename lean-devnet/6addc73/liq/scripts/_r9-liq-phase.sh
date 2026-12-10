#!/usr/bin/env bash
# DEVNET ONLY. The phases of the round-9 core-upgrade liquidation rehearsal, the SAME commands for the old and the new core.
#   _r9-liq-phase.sh restore <CORE>      SETUP: the cross prize back to long 19000 BTC + short 633333 ETH with ~$97.70 of equity
#   _r9-liq-phase.sh canary <CORE> <N>   SETUP: canary <N> = a third party's cross (long 1740 BTC + short 58027 ETH on $9, ~19.8x)
#   _r9-liq-phase.sh A <CORE>            liquidator ON, marks to BTC -2.66 % / ETH +2.66 %: takeovers + unloads
#   _r9-liq-phase.sh C <CORE>            fronting: (1) liquidator OFF, both marks -5 %, liquidator ON: its own-winner refresh with a
#                                        sibling near maintenance; (2) liquidator OFF, both marks -6 %, SETUP RefreshLeg of the
#                                        cross's winning ETH leg (a front), liquidator ON: its repay refresh; back to 0 / 0
# <CORE> is a label for the log lines ("OLD CORE 2bb0aa2" / "NEW CORE 6addc73").
set -uo pipefail
cd "$(dirname "$0")/.."
R=scripts/_r9-liq.sh; B="$R run scripts/_r9-liq-bed.ts"; PH="${1:?phase}"; CORE="${2:?core label}"
liqlines() { grep -v '^npm' "$LIQ_OUT_DIR/liquidator.out" | wc -l; }
LIQ_OUT_DIR="${LIQ_OUT:-/home/ubuntu/percolator-cli/.claude/worktrees/agent-a2928829c537baa1c/lean-devnet/6addc73/liq}"
case "$PH" in
  restore)
    $B state "$CORE before restoring the cross"
    EQ="${RESTORE_USD:?RESTORE_USD = what to deposit}"
    $B deposit cross "$EQ"
    $B open cross BTC long 19000
    $B open cross ETH short 633333
    $B state "$CORE cross restored" ;;
  canary)
    N="${3:?canary name}"
    $B new "$N" 9
    $B open "$N" BTC long 1740
    $B open "$N" ETH short 58027
    $B state "$CORE $N open" ;;
  A)
    $B state "$CORE phase A before (liquidator on)"
    $B goto -2.66 2.66 "$CORE A: against the cross and the canary"
    sleep 25
    $B state "$CORE phase A after the move to -2.66 / +2.66" ;;
  C)
    $R liq-stop; sleep 6
    $B goto -5 -5 "$CORE C1: both marks -5 %, liquidator OFF"
    $B state "$CORE C1 at -5 / -5, liquidator OFF: the cross's ETH short has an unsettled gain, its BTC long an unsettled loss"
    $B probe cross
    echo "--- liquidator START (line $(liqlines) of liquidator.out)"
    $R liq-start; sleep 40
    $B state "$CORE C1 after 40 s of the liquidator"
    $R liq-stop; sleep 6
    $B goto -6 -6 "$CORE C2: both marks -6 %, liquidator OFF"
    $B refresh cross ETH
    echo "--- liquidator START (line $(liqlines) of liquidator.out)"
    $R liq-start; sleep 40
    $B state "$CORE C2 after 40 s of the liquidator (repay)"
    $B goto 0 0 "$CORE C: back to the initial prices, liquidator ON"
    sleep 10
    $B state "$CORE C end at 0 / 0" ;;
  D)
    # bankruptcy: liquidator OFF, a small 18x long BTC victim against the vault's AMM, both marks -6.5 % (the cross nets out,
    # the victim's loss exceeds its collateral), SETUP RefreshLeg of the LP's winning BTC short (insFronted > 0 on BTC),
    # liquidator ON: mode 0, the buffer pays. UNBUFFER=1: the BTC buffer is withdrawn first -> WINDDOWN in the liquidation.
    VN="${3:?victim name}"
    $R liq-stop; sleep 6
    [ "${UNBUFFER:-0}" = 1 ] && $B unbuffer BTC
    $B victim "$VN" BTC long 2 18
    $B goto -6.5 -6.5 "$CORE D: both marks -6.5 %, liquidator OFF"
    $B state "$CORE D at -6.5 / -6.5, liquidator OFF: $VN is bankrupt"
    $B probe "$VN"
    [ "${FRONT:-1}" = 1 ] && $B refresh vaultLp BTC
    echo "--- liquidator START (line $(liqlines) of liquidator.out)"
    $R liq-start; sleep "${HOLD:-45}"
    $B state "$CORE D after ${HOLD:-45} s of the liquidator" ;;
  *) echo "usage: $0 restore|canary|A|C|D <core label> [name]" >&2; exit 64 ;;
esac
