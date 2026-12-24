#!/bin/bash
# plantpair.sh <nd | clean>: the new file with one jump of the stretch left out: does the comparison see it?
cd $(dirname $0); . ./env.sh; I=$1; N=np80/build/percolator-new.so; mkdir -p np80/build/m; B=np80/build/m/$I.so
[ $I = clean ] && cp $N $B || python3 -I fault8.py $N $B $I > /dev/null
a=$(env SBF_TRACE_DIR=/nonexistent L_N=${W:-10} L_STEPS=400 L_SEED=9 L_T=1 L_CORE2=m/$I.so CARGO_MANIFEST_DIR=$D/np80/svm-runner nice timeout 300 ./tests-np80 --test-threads=1 --nocapture land1::histories 2>&1 | grep -aoE "PAIR BAD.{0,150}|L1 BAD.{0,100}|panicked at.{0,40}|test result: ok" | head -1)
echo "$I | ${a:-nothing came back}"; rm -f $B
