#!/usr/bin/env bash
# DEVNET ONLY. The liveness-gate rehearsal at percolator-lean d381ea9: the same sequence as the b0a15c8 bed
# (lean-devnet/liveness-gate-b0a15c8/devnet/02..24), run end to end after `LG_REV=d381ea9 scripts/_lg.sh deploy` (01).
#   run.sh pre       02..06   third-party users, our canary, third-party holdings, burn guards, BURN (--final)
#   run.sh normal    07..10   price move, OUR normal exit (live oracle, third parties open), third-party exits
#   run.sh wdenter   11..14   re-entry (ours + third parties), liquidator off + bankrupt cross, feed dies, dead-ACTIVE probes
#   run.sh wdexit    15..24   (after maxStaleness) StartWindDown, our pool requests on WINDDOWN, drain, resolve, claim,
#                             OUR exits on RESOLVED markets, third-party exits, takeover portfolio, invariants, signer audit, residuals
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$HERE/../../.." && pwd); cd "$REPO"
export LG_REV=d381ea9
J() { scripts/_lg.sh j "$@"; }
L() { echo "== $(date -u +%H:%M:%S) $*"; }
case "${1:-}" in
  pre)
    { J users; } > "$HERE/02-users.txt" 2>&1
    { J our-canary; } > "$HERE/03-our-canary.txt" 2>&1
    { J lp-hold LH1 deposit 300; J pool-hold PIh lena BTC 0 100000000; J pool-hold PBh ben ETH 1 50000000; J victim open; } > "$HERE/04-PREBURN-third-party-holdings.txt" 2>&1
    "$HERE/burn.sh" check > "$HERE/05-burn-guards-check.txt" 2>&1
    { echo "all 6 ELFs e_flags 3 (SBPF v3): --final (no incinerator needed)"; "$HERE/burn.sh" burn; } > "$HERE/06-BURN-set-upgrade-authority-final-and-verify.txt" 2>&1 ;;
  normal)
    { scripts/_lg.sh bed goto 1.5 -1 postburn-move; scripts/_lg.sh bed state postburn-move; } > "$HERE/07-POSTBURN-price-move.txt" 2>&1
    { LG_ROUND=n J our-exit; } > "$HERE/08-POSTBURN-our-normal-exit.txt" 2>&1
    { J lp-hold LH1 request; J pool-finish PIh lena BTC 0; J pool-finish PBh ben ETH 1; J victim after; UB_RETRY='^LH1\.withdraw$' J lp-hold LH1 withdraw; J inv; } > "$HERE/09-POSTBURN-third-party-exits-normal.txt" 2>&1 ;;
  wdenter)
    { J lp-hold LH2 deposit 300; LG_ROUND=w J our-enter 100; J winddown-open; J pool-hold PIw lena BTC 0 60000000; J pool-hold PBw ben ETH 1 40000000; UB_RETRY='^wE\.canary' LG_ROUND=w J our-enter 100; } > "$HERE/11-POSTBURN-winddown-pass-entry.txt" 2>&1
    { scripts/_lg.sh liq-stop; scripts/_lg.sh bed goto 7.5 -6 wes-bankrupt; scripts/_lg.sh bed state wes-bankrupt; } > "$HERE/12-POSTBURN-liquidator-off-wes-bankrupt.txt" 2>&1
    { scripts/_lg.sh drive-stop; date -u; J markets; } > "$HERE/13-POSTBURN-feed-dies.txt" 2>&1
    { LG_ROUND=w J dead-active-probe DA1; LG_ROUND=w J our-reopen-btc; } > "$HERE/14-POSTBURN-dead-feed-active-markets-probe.txt" 2>&1 ;;
  wdexit)
    { J winddown start p1; } > "$HERE/15-POSTBURN-StartWindDown-dead-feed.txt" 2>&1
    { LG_ROUND=w J our-exit pools-request; } > "$HERE/16-POSTBURN-winddown-our-pool-requests.txt" 2>&1
    { J winddown drain p1; } > "$HERE/17-POSTBURN-probe-ClearDeadLeg-ResolveMarket.txt" 2>&1
    { J winddown claim p1; J markets; } > "$HERE/18-POSTBURN-ClaimResolved.txt" 2>&1
    { LG_ROUND=w J our-exit; } > "$HERE/19-POSTBURN-our-exit-after-resolve.txt" 2>&1
    { J winddown exit p1; J lp-hold LH2 request; J pool-finish PIw lena BTC 0; J pool-finish PBw ben ETH 1; J lp-hold LH2 withdraw; } > "$HERE/20-POSTBURN-third-party-exits-after-resolve.txt" 2>&1
    { J liq-final; } > "$HERE/21-POSTBURN-liquidator-portfolio-exit-keeper-stopped.txt" 2>&1
    { J inv; } > "$HERE/22-FINAL-invariants.txt" 2>&1
    scripts/_lg.sh run "$HERE/lg-sigcheck.ts" > "$HERE/23-FINAL-post-burn-signer-audit.txt" 2>&1
    scripts/_lg.sh run "$HERE/lg-residuals.ts" > "$HERE/24-FINAL-residual-accounts.txt" 2>&1 ;;
  *) echo "usage: $0 pre | normal | wdenter | wdexit" >&2; exit 64 ;;
esac
