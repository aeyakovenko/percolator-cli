#!/bin/bash
# runwin.sh : one-transaction flows, OLD set vs NEW set (whole-program). Drives ALL a7 boring tests once.
. $(dirname $0)/env.sh; rm -f diff-win.jsonl
systemd-run --user --scope -q -p MemoryMax=16G env H_WIN=1 H_WCAP=${H_WCAP:-30} \
  H_SETA=/home/ubuntu/build-tree/frozen-7d294bb H_SETB=/home/ubuntu/build-tree/frozen-a7d72f2 \
  DIFF_OUT=$D/diff-win.jsonl CARGO_MANIFEST_DIR=$D/a7/svm-runner nice $D/tests-a7 --test-threads=${THREADS:-3} "$@" > logs/run-win.txt 2>&1
echo "exit $? : $(tail -1 logs/run-win.txt)"; wc -l diff-win.jsonl
echo "--- window outcomes (kind|flow| old->new |gone) ---"
awk -F'|' '{print $1}' diff-win.jsonl | sort | uniq -c
echo "--- any DIFF (non-RENT, non-same) ---"; grep '^DIFF' diff-win.jsonl | head -40
echo "--- RENT (new refuses, old accepts) flows ---"; grep '^RENT' diff-win.jsonl | sort -u | head -60
