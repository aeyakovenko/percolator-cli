#!/usr/bin/env bash
# Check the percolator-lean user-story proof ledger at a revision.
#
#   scripts/proof-ledger-check.sh [<rev>]          (default: origin/main of $LEAN_REPO)
#   LEAN_REPO=/path/to/percolator-lean  LEDGER_VERBOSE=1  scripts/proof-ledger-check.sh <rev>
#
# Read-only on the Lean repo (git show / cat-file / grep). Prints one line per non-SAME
# entry and a summary line:
#   LEDGER <sha>: N same, N changed, N missing-unreviewed, N replaced-ok, N replaced-WEAKER, N parked
# Exit status is nonzero if anything is changed, missing-unreviewed, WEAKER/LOST or parked.
# Parked: upstream took the whole program out for a while; its rows need a review as soon as it is built again.
#
# Files: proof-ledger/ledger.tsv (baseline, built by proof-ledger/build_ledger.py),
#        proof-ledger/replacements.tsv (reviewed verdicts, written by proof-ledger/make_replacements.py).
# Run `git -C "$LEAN_REPO" fetch -q origin` first to check the latest upstream.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec python3 "$here/proof_ledger.py" check "${1:-origin/main}"
