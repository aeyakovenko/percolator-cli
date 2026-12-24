#!/bin/bash
# second24.sh <nd>: a fault that broke no rule: is the first answer that differs from the unbroken file's in 60 worlds (trace24.txt)? "no difference" = the jump is never taken there, or changes nothing
cd $(dirname $0); . ./env.sh; I=$1; mkdir -p n24/build/m; B=n24/build/m/$I.so; python3 -I fault8.py n24/build/percolator.so $B $I > /dev/null
a=$(L_READ=$D/trace24.txt L_CORE=m/$I.so L_T=1 L_SEED=78 L_N=60 L_STEPS=400 CARGO_MANIFEST_DIR=$D/n24/svm-runner nice timeout 200 ./tests-n24 --test-threads=1 --nocapture land1::histories 2>&1 | grep -aoE "L1 BAD.{0,220}|panicked at.{0,40}" | head -1)
echo "$I | ${a:-no difference}"; rm -f $B
