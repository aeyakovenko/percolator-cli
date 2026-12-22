#!/bin/bash
# p342.sh <old> <new> <root> <ops in depth> <label> [test filters]: Core old against new with the #342 judge. H_PROBE = the new file with the last check of requireTradeIm switched off
cd $(dirname $0); export ROOT=$3 H_EXPECT=0 H_FOCUS=$4 H_CAP=${H_CAP:-3} H_CAPERR=${H_CAPERR:-2} H_RAND=${H_RAND:-200} H_MATRIX=1 H_FUND=${H_FUND:-1} H_PROBE=${H_PROBE:-$PWD/mut/probe342.so}
A=$1 N=$2 R=$3 L=$5; shift 5; ./run.sh percolator.so $L $A $N $R "$@"; tail -1 logs/run-$L.txt; python3 -I sum.py diff-$L.jsonl > sum-$L.txt; head -1 sum-$L.txt; python3 -I ch342.py diff-$L.jsonl
