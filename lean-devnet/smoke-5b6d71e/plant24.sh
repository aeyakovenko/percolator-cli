#!/bin/bash
# plant24.sh <n | nd | clean>: the new Core with one jump turned round (n) or left out (nd): what notices it?
cd $(dirname $0); . ./env.sh; I=$1; N=n24/build/percolator.so; mkdir -p n24/build/m; B=n24/build/m/$I.so
[ $I = clean ] && cp $N $B || python3 -I fault8.py $N $B $I > /dev/null
go() { env L_CORE=m/$I.so L_T=1 L_SEED=77 "${@:2}" CARGO_MANIFEST_DIR=$D/n24/svm-runner nice timeout 100 ./tests-n24 --test-threads=1 --nocapture land1::$1 2>&1; }
a=$(go histories L_N=${W:-25} L_STEPS=400 | grep -aoE "L1 BAD.{0,140}|panicked at.{0,40}|timeout" | head -1); w=histories
[ -z "$a" ] && { a=$( (go direct; go odd_keys) | grep -aoE "ROW .*" | diff - <(cat direct.txt odd.txt | grep -aoE "ROW .*") | grep "^<" | head -1); w=table; }
echo "$I | $([ -n "$a" ] && echo "$w: $a" | tr '\n' ' ' || echo NOT NOTICED)"; rm -f $B
