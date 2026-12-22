#!/bin/bash
# run.sh <prog.so> <label> <ELF A> <ELF B> <n|o: which upstream tests> [test filters]: one harvested differential -> diff-<label>.jsonl
. $(dirname $0)/env.sh; P=$1 L=$2 A=$3 B=$4 R=$5; shift 5; rm -f $D/diff-$L.jsonl; sha256sum $A $B > $D/logs/run-$L.txt
systemd-run --user --scope -q -p MemoryMax=16G env $([ $R = o ] || echo H_NEWRULES=1) H_PROG=$P DIFF_A=$A DIFF_B=$B DIFF_OUT=$D/diff-$L.jsonl CARGO_MANIFEST_DIR=$D/$R/svm-runner nice $D/tests-$R --test-threads=${THREADS:-3} "$@" >> $D/logs/run-$L.txt 2>&1; echo "exit $?" >> $D/logs/run-$L.txt
