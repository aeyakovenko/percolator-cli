#!/usr/bin/env bash
# DEVNET ONLY. regress.sh new|ctl [suites...]: the kit regression, one suite after another on ONE funder (balance checks never mix).
# Suites are the smoke-fb14c64 copies, unchanged; run.sh preloads capture.mjs so teardown can close what they create.
D=$(cd "$(dirname "$0")" && pwd); L=$1; shift
S=${*:-smoke w0 trade payouts withdraw deposits liq keeper kpath}
for s in $S; do echo "== $(date -u +%FT%TZ) $L $s"; timeout 2400 "$D/run.sh" "$L" "$s" > /dev/null 2>&1; echo "   exit $? $(grep -E 'DONE|ABORT|FATAL|SUMMARY|pass' "$D/logs/$s-$L.txt" | tail -1 | cut -c1-200)"; done
