#!/usr/bin/env bash
# DEVNET ONLY. Proof of the liquidator's dead-leg handling (branch liquidator-clear-dead-leg) on mirror 3 (core 6addc73,
# round-8 accounts; BTC is RESOLVED there, so everything happens on ETH). The setup tools are the rehearsal's
# (scripts/_r9-liq.sh / _r9-liq-bed.ts in this copy, the funder's SETUP transactions); the LIQUIDATOR is the patched one,
# started from the worktree (LIQ_REPO) with the production start script.
#   1  live legs: a sole 18x long (victim4) against the vault's AMM + the canary short (third party) -> the LP is short the rest
#   2  patched liquidator ON for 30 s with LIVE legs only: the core line (no ALARM), nothing cleared; OFF
#   3  ETH to -12.5 % with the liquidator OFF: victim4 is bankrupt
#   4  patched liquidator ON: mode 0 of the whole long side (buffer pays) -> oi 0 / 0, the two shorts are DEAD ->
#      ALARM DEAD LEG + op 13 ClearDeadLeg for both
#   5  afterwards: the canary re-opens as a ~19.5x long and is liquidated normally (mode-1 takeover + unload)
set -uo pipefail
cd "$(dirname "$0")/.."
export LIQ_OUT=/home/ubuntu/percolator-cli/.claude/worktrees/agent-a2928829c537baa1c/lean-devnet/6addc73/liq-clear
export LIQ_REPO=/home/ubuntu/percolator-cli/.claude/worktrees/agent-a2928829c537baa1c
R=scripts/_r9-liq.sh; B="$R run scripts/_r9-liq-bed.ts"
lines() { grep -vc '^npm' "$LIQ_OUT/liquidator.out" 2>/dev/null || echo 0; }
case "${1:?step}" in
  1) $B victim victim4 ETH long 2 18
     $B open canary ETH short 12000
     $B state "1: live legs (victim4 sole long; canary + vault LP short)" ;;
  2) echo "--- patched liquidator START (line $(lines) of liquidator.out)"
     $R liq-start; sleep 30
     $B state "2: after 30 s of the patched liquidator with live legs only"
     $R liq-stop; sleep 6 ;;
  3) $B goto -6.5 -12.5 "ETH -12.5 %, liquidator OFF"
     $B state "3: victim4 bankrupt, liquidator OFF"
     $B probe victim4 ;;
  4) echo "--- patched liquidator START (line $(lines) of liquidator.out)"
     $R liq-start; sleep 60
     $B state "4: after 60 s of the patched liquidator" ;;
  5) $B open canary ETH long "${CANARY_QTY:?}"
     $B state "5: canary re-opened long (liquidator on)"
     $B goto -6.5 -15.4 "ETH further down: the canary long falls below maintenance"
     sleep 30
     $B state "5: after the canary's liquidation" ;;
  stop) $R liq-stop; $R drive-stop ;;
esac
