#!/bin/bash
# ctl2.sh: insurance controls, then every broken copy that ctl.sh missed again with the full fault set
cd /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b; F=/home/ubuntu/build-tree
new() { case $1 in oracle_amm_matcher) echo $F/frozen-b998084/$1.so;; insurance_module) echo $F/frozen-531bc4d/$1.so;; *) echo $F/frozen-f65956b/$1.so;; esac; }
one() { m=$(python3 -I mut.py $(new $1) mut/$1-$2.so $2); timeout 100 ./run.sh $1.so mut-$1-$2 $(new $1) /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b/mut/$1-$2.so /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b/t; rc=$?
  echo "$1 seed $2 $m rc $rc $(python3 -I sum.py diff-mut-$1-$2.jsonl 2>/dev/null | head -1 | grep -o 'cases.*different [0-9]*')"; rm -f mut/$1-$2.so; }
rm -f old/build/insurance_module.so; ln -s $F/frozen-0406e88/insurance_module.so old/build/
export H_CAP=60 H_CAPERR=25 H_RAND=1000; ./run.sh insurance_module.so ctl-insurance_module $F/frozen-0406e88/insurance_module.so $F/frozen-0406e88/insurance_module.so /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b/old; python3 -I sum.py diff-ctl-insurance_module.jsonl | grep "cases\|DIFF" | cut -c1-230
export H_CAP=6 H_CAPERR=3 H_RAND=300; for s in $(seq 1 40); do one insurance_module $s; done
echo RETRY; export H_CAP=60 H_CAPERR=25 H_RAND=5000
grep -h " seed " ctl.txt ctl2.txt | grep "different 0$" | awk '{print $1,$3}' | sort -u | while read p s; do one $p $s < /dev/null; done; echo DONE
