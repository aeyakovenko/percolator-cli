#!/bin/bash
# core.sh <old percolator.so> <new percolator.so> <ops to test in depth, comma list> <label>: reusable Core comparison; the ops not named get a light pass
. $(dirname $0)/env.sh; cd $D; A=$1 N=$2 L=$4; export H_FOCUS=$3 H_EXPECT=0 H_CAP=${H_CAP:-6} H_CAPERR=${H_CAPERR:-3} H_RAND=${H_RAND:-500} H_MATRIX=${H_MATRIX:-2}
[ -n "$ROOT" ] || ROOT=n; ./run.sh percolator.so $L $A $N $ROOT; tail -1 logs/run-$L.txt; python3 -I sum.py diff-$L.jsonl > sum-$L.txt; head -1 sum-$L.txt
