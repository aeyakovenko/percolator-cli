#!/bin/bash
# p378.sh <old> <new> <root> <label> [test filters]: Vault old against new; only Op 6 may differ, and only success -> 515 for a held request
cd $(dirname $0); export H_378=1 H_EXPECT=0 H_CAP=${H_CAP:-10} H_CAPERR=${H_CAPERR:-5} H_RAND=${H_RAND:-800}
A=$1 N=$2 R=$3 L=$4; shift 4; ./run.sh percolator_vault.so $L $A $N $R "$@"; tail -1 logs/run-$L.txt; python3 -I sum.py diff-$L.jsonl > sum-$L.txt; head -1 sum-$L.txt; python3 -I ch342.py diff-$L.jsonl
