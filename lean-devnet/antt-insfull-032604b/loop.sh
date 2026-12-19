#!/usr/bin/env bash
# DEVNET ONLY: loop.sh <phase>... — run.sh each phase, re-running a phase while it exits 3 (segment budget); stops on any other failure
cd "$(dirname "$0")"
for ph in "$@"; do
  for i in $(seq 1 40); do ./run.sh "$ph" > /dev/null 2>&1; rc=$?; [ $rc -eq 3 ] || break; done
  echo "phase $ph exit $rc"; [ $rc -eq 0 ] || exit $rc
done
