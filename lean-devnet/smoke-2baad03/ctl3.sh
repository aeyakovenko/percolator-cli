#!/bin/bash
# ctl3.sh: final harness. Limit controls (old/old, 40 broken copies), then all earlier misses again with the full fault set
cd /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b; F=/home/ubuntu/build-tree
new() { case $1 in oracle_amm_matcher) echo $F/frozen-b998084/$1.so;; limit_matcher) echo $F/frozen-2baad03/$1.so;; insurance_module) echo $F/frozen-531bc4d/$1.so;; *) echo $F/frozen-f65956b/$1.so;; esac; }
one() { m=$(python3 -I mut.py $(new $1) mut/$1-$2.so $2); timeout 100 ./run.sh $1.so mut-$1-$2 $(new $1) /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b/mut/$1-$2.so /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b/t; rc=$?
  echo "$1 seed $2 $m rc $rc $(python3 -I sum.py diff-mut-$1-$2.jsonl 2>/dev/null | head -1 | grep -o 'cases.*different [0-9]*')"; rm -f mut/$1-$2.so; }
rm -f old/build/limit_matcher.so; ln -s $F/frozen-0406e88/limit_matcher.so old/build/
export H_CAP=60 H_CAPERR=25 H_RAND=5000 H_BOOKS=6000; echo NEAR; one oracle_adapter 5; one percolator_vault 36
export H_CAP=60 H_CAPERR=25 H_RAND=1000 H_BOOKS=2000
for p in oracle_adapter percolator_vault oracle_amm_matcher matcher insurance_module limit_matcher; do ./run.sh $p.so ctl-$p $F/frozen-0406e88/$p.so $F/frozen-0406e88/$p.so /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b/old; python3 -I sum.py diff-ctl-$p.jsonl | grep 'cases\|DIFF' | grep -o '^diff.*different [0-9]*\|CU change.*'; done
export H_CAP=6 H_CAPERR=3 H_RAND=300 H_BOOKS=500; echo LIMIT; for s in $(seq 1 40); do one limit_matcher $s; done
echo RETRY; export H_CAP=60 H_CAPERR=25 H_RAND=5000 H_BOOKS=6000
{ sed '1,/RETRY/d' ctl2.txt; sed '1,/LIMIT/d' ctl3.txt; } | grep 'different 0$' | awk '{print $1,$3}' | sort -u | grep -v 'oracle_adapter 5$\|percolator_vault 36$' | while read p s; do one $p $s < /dev/null; done; echo DONE
