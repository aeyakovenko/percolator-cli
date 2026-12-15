#!/usr/bin/env bash
# Self-test for scripts/proof_ledger.py section-context tracking.
# Builds a throwaway git repo with one theorem whose premise comes from `variable` + `include`,
# pins it in a one-row ledger, then checks:
#   rev A (baseline)                         -> FOUND-SAME
#   rev B (adds `(hq : Q)` + `include hq`)   -> FOUND-CHANGED   (an included premise was added)
#   rev C (drops the `include hp`)           -> FOUND-CHANGED   (an included premise was removed)
#   rev D (A plus an unrelated later theorem)-> FOUND-SAME      (control)
# Exit 0 iff all four outcomes match.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
repo="$tmp/repo"; ledger="$tmp/ledger"
mkdir -p "$repo/Percolator/Verify" "$ledger"
G() { git -C "$repo" -c user.name=selftest -c user.email=selftest@example.invalid "$@"; }
G init -q
f="$repo/Percolator/Verify/T.lean"
write() { cat > "$f"; G add -A; G commit -qm "$1"; G rev-parse --short=7 HEAD; }

A=$(write A <<'EOF'
namespace Percolator.Verify.T
section S
variable (P Q : Prop) (hp : P)
include hp
theorem foo : P := hp
end S
end Percolator.Verify.T
EOF
)
B=$(write B <<'EOF'
namespace Percolator.Verify.T
section S
variable (P Q : Prop) (hp : P) (hq : Q)
include hp hq
theorem foo : P := hp
end S
end Percolator.Verify.T
EOF
)
C=$(write C <<'EOF'
namespace Percolator.Verify.T
section S
variable (P Q : Prop) (hp : P)
theorem foo : P := hp
end S
end Percolator.Verify.T
EOF
)
D=$(write D <<'EOF'
namespace Percolator.Verify.T
section S
variable (P Q : Prop) (hp : P)
include hp
theorem foo : P := hp
end S
theorem bar : True := trivial
end Percolator.Verify.T
EOF
)

LEAN_REPO="$repo" python3 - "$here" "$ledger" "$A" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
import proof_ledger as pl
ledger, base = sys.argv[2], sys.argv[3]
ix = pl.index(base)
d = ix.full["Percolator.Verify.T.foo"]
hdr = ["name", "category", "issue", "baseline_rev", "baseline_loc", "story", "stmt", "deps", "tdeps_fp", "ctx_fp"]
row = [d["name"], "a", "-", base, "T.lean:5", "selftest", d["stmt"], pl.fmt_deps(ix.deps(d)), ix.tfp(d), pl.ctx_fp(d)]
open(f"{ledger}/ledger.tsv", "w").write("\t".join(hdr) + "\n" + "\t".join(row) + "\n")
open(f"{ledger}/replacements.tsv", "w").write("old_name\tnew_names\tverdict\treviewed_fp\treviewed_at\treason\n")
PY

fail=0
expect() {  # rev expected-status
  out=$(LEAN_REPO="$repo" LEDGER_DIR="$ledger" LEDGER_VERBOSE=1 python3 "$here/proof_ledger.py" check "$1" || true)
  got=$(printf '%s\n' "$out" | awk '/Percolator.Verify.T.foo/{print $1; exit}')
  if [ "$got" = "$2" ]; then echo "ok   $3: $got"; else echo "FAIL $3: expected $2, got ${got:-<none>}"; printf '%s\n' "$out"; fail=1; fi
}
expect "$A" FOUND-SAME    "baseline"
expect "$B" FOUND-CHANGED "included premise added"
expect "$C" FOUND-CHANGED "include removed"
expect "$D" FOUND-SAME    "unrelated change (control)"
exit $fail
