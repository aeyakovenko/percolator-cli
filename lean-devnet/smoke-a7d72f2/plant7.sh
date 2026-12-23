#!/bin/bash
cd $(dirname $0); . ./env.sh; N=/home/ubuntu/build-tree/frozen-a7d72f2; mkdir -p mut; export THREADS=4 H_RAND=20 H_NEWRULES=1 H_CAP=3 H_CAPERR=1 H_LAM=3
one(){ H_OLDF=$N/$1.so H_NEWF=$2 ./runctl.sh $1.so > /dev/null; l=$(head -1 sum-ctl.txt | grep -oE "cases [0-9]+ different [0-9]+"); g=$(python3 -I sum.py diff-ctl.jsonl -v | grep DIFF | grep -oE "(direct|inner|made|through)[^|]*op +[0-9]+" | sort | uniq -c | sort -rn | head -3 | awk '{$1="";print}' | tr '\n' ';'); echo "$1 | $3 | $l | $g"; }
for p in limit_matcher matcher ewma_oracle oracle_adapter oracle_amm_matcher governance_module incentives_module reward_module percolator_vault percolator; do
 one $p $N/$p.so "same file on both sides"
 while read i w; do python3 -I lamfault.py $N/$p.so mut/f.so $i; one $p mut/f.so "lamports check at $i ($w) removed"; done < lf-$p.txt
 for r in $(grep -E '^[0-9]+ if ' z-$p.txt | cut -d' ' -f1 | sort -u | shuf -n 3 --random-source=<(yes 7)); do python3 -I fault.py $N/$p.so mut/f.so $r > /dev/null; one $p mut/f.so "jump at $r inverted"; done
done > planted.txt; echo END >> planted.txt
