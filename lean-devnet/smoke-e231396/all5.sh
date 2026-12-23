#!/bin/bash
# all5.sh: the three programs of e231396 against the ones before, the existing sets in smaller number
cd $(dirname $0);  mkdir -p j5; export KIT=$PWD F=${F:-/home/ubuntu/build-tree}; O=$F/frozen-439f81a; N=${N5:-$F/frozen-e231396}
export H_SAME=1 OLD=$O/ewma_oracle.so NEW=$N/ewma_oracle.so THREADS=3 TMO=900
./run12.sh accts 1 1 > j5/e-accts.txt; ./run12.sh grid 100000 501 > j5/e-grid.txt; STEPS=300 ./run12.sh hist 200 502 > j5/e-hist.txt; ./run12.sh scale 60000 503 > j5/e-scale.txt; H_ZERO=1 STEPS=300 ./run12.sh hist 100 505 > j5/e-zero.txt; H_FIRST=1 SET=e15 OLD=$F/frozen-0c6c67f/ewma_oracle.so ./run12.sh first 30000 506 > j5/e-first.txt
rm -f diff-r5.jsonl diff-a5.jsonl; export ROOT=n13 H_J=0 THREADS=5
H_CAP=3 H_RAND=200 ./run11.sh reward_module.so r5 $O/reward_module.so $N/reward_module.so > j5/r.txt
H_CAP=5 H_RAND=400 ./run11.sh oracle_amm_matcher.so a5 $O/oracle_amm_matcher.so $N/oracle_amm_matcher.so > j5/a.txt; echo END > j5/done
