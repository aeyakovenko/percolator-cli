#!/bin/bash
# ctl2.sh: the rest of ctl.sh's random copies of the Oracle AMM (stopped once to let another run go first)
. $(dirname $0)/env.sh; cd $D; export H_CAP=6 H_CAPERR=4 H_RAND=300 H_FEEDS=2 H_MATRIX=1; p=oracle_amm_matcher
for s in $(seq 26 40); do m=$(python3 -I mut.py $AN mut/r.so $s); H_EXPECT=1 timeout 400 ./run.sh $p.so c $AO $D/mut/r.so o; echo "$p seed $s $m | $(python3 -I sum.py diff-c.jsonl 2>/dev/null | head -1 | grep -o 'cases.*different [0-9]*') $(tail -1 logs/run-c.txt)"; rm -f diff-c.jsonl; done; rm -f mut/*.so; echo DONE2
