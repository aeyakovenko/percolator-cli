#!/usr/bin/env bash
# DEVNET ONLY. The bankruptcy phases of the round-9 core-upgrade liquidation rehearsal (new core; see _r9-liq-phase.sh).
#   _r9-liq-phase2.sh D <CORE> <victim name>
#       liquidator OFF; a small 18x LONG <SYM> victim (a third party's portfolio) opens against the vault's OracleAmm; both
#       marks go to -6.5 % (the cross prize nets out, the victim's loss exceeds its collateral); FRONT=1: SETUP RefreshLeg of
#       the winning leg on that market (BTC: the vault LP's short; ETH: the cross's short) so that insFronted > 0 when the
#       bankruptcy is settled; liquidator ON: Liquidate mode 0, the market's buffer pays the bad debt.
#       UNBUFFER=1: the market's buffer is withdrawn first (op 25 by bufferAuth) -> the charge empties it -> WINDDOWN in
#       the liquidation itself, then the keeper's close-out (op 13, ResolveMarket, ClaimResolved).
#   env: SYM (BTC), FRONT (1), UNBUFFER (0), HOLD (45 s), VICTIM_USD (2), VICTIM_LEV (18)
set -uo pipefail
cd "$(dirname "$0")/.."
R=scripts/_r9-liq.sh; B="$R run scripts/_r9-liq-bed.ts"; PH="${1:?phase}"; CORE="${2:?core label}"; VN="${3:?victim name}"; SYM="${SYM:-BTC}"
LIQ_OUT_DIR="${LIQ_OUT:-/home/ubuntu/percolator-cli/.claude/worktrees/agent-a2928829c537baa1c/lean-devnet/6addc73/liq}"
liqlines() { grep -v '^npm' "$LIQ_OUT_DIR/liquidator.out" | wc -l; }
[ "$PH" = D ] || { echo "usage: $0 D <core label> <victim name>" >&2; exit 64; }
$R liq-stop; sleep 6
[ "${UNBUFFER:-0}" = 1 ] && $B unbuffer "$SYM"
$B victim "$VN" "$SYM" long "${VICTIM_USD:-2}" "${VICTIM_LEV:-18}"
$B state "$CORE D: $VN open, liquidator OFF"
$B goto -6.5 -6.5 "$CORE D: both marks -6.5 %, liquidator OFF"
$B state "$CORE D at -6.5 / -6.5, liquidator OFF: $VN is bankrupt"
$B probe "$VN"
if [ "${FRONT:-1}" = 1 ]; then if [ "$SYM" = BTC ]; then $B refresh vaultLp BTC; else $B refresh cross ETH; fi; fi
echo "--- liquidator START (line $(liqlines) of liquidator.out)"
$R liq-start; sleep "${HOLD:-45}"
$B state "$CORE D after ${HOLD:-45} s of the liquidator"
