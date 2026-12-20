#!/bin/bash
# PLAN.md measurements. usage: meas.sh TAG [svm_surface.py args, e.g. --cut $DC $SY5 $RJ $MH]
# env: PERC (percolator-lean clone), SVM (lean-svm clone), PREV (f41ccd7), SREV (a35d0e9), ROOTS, S (work dir)
# Edge sets: `source plan-tools/cuts.sh`.
HERE="$(cd "$(dirname "$0")/.." && pwd)"
S=${S:-/tmp/svm-plan}; mkdir -p "$S"
TAG=$1; shift
PREV=${PREV:-f41ccd7}; SREV=${SREV:-a35d0e9}
PERC=${PERC:-/home/ubuntu/build-tree/read-bec5e1c}; SVM=${SVM:-/home/ubuntu/build-tree/read-lean-svm}
cd "$HERE"
nice -n 10 python3 svm_surface.py --perc "$PERC" --perc-rev "$PREV" --svm "$SVM" --svm-rev "$SREV" \
  --ledger ../ledger.tsv --replacements ../replacements.tsv --roots-min "${ROOTS:-roots-minimal.tsv}" \
  --work "$S/work" --no-frontier --out "$S/m-$TAG" "$@" > "$S/m-$TAG.log" 2>&1
printf "%-14s" "$TAG"; for k in today plink min minA prog; do printf " %s=%s" $k "$(grep "^${k}_svm_loc" "$S/m-$TAG.log" | cut -f2)"; done; echo
