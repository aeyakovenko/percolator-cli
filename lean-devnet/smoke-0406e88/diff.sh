#!/usr/bin/env bash
# diff.sh <test binary> <test> <ELF A> <sha A> <ELF B> <sha B or -> <label>: one LiteSVM differential run -> diff-<label>.txt
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd)
[ "$(sha256sum "$3" | cut -d' ' -f1)" = "$4" ] || { echo "wrong sha A" >&2; exit 3; }
[ "$6" = - ] || [ "$(sha256sum "$5" | cut -d' ' -f1)" = "$6" ] || { echo "wrong sha B" >&2; exit 3; }
rm -f "$D/diff-$7.txt"
DIFF_A=$3 DIFF_B=$5 DIFF_BUILD=/home/ubuntu/build-tree/frozen-0406e88 DIFF_OUT="$D/diff-$7.txt" CARGO_MANIFEST_DIR=/nonexistent/x nice "$1" --exact "boring_tests::diff::$2" --nocapture > "$D/logs/diff-$7.txt" 2>&1
