#!/bin/bash
# ctl.sh: old against old (must be 0 different, CU 0), then 40 broken copies per program (new against new with one jump inverted)
cd /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b; F=/home/ubuntu/build-tree
new() { [ $1 = oracle_amm_matcher ] && echo $F/frozen-b998084/$1.so || echo $F/frozen-f65956b/$1.so; }
export H_CAP=60 H_CAPERR=25 H_RAND=1000
for p in oracle_adapter percolator_vault oracle_amm_matcher matcher; do ./run.sh $p.so ctl-$p $F/frozen-0406e88/$p.so $F/frozen-0406e88/$p.so /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b/old; python3 -I sum.py diff-ctl-$p.jsonl | grep "cases\|DIFF" | cut -c1-230; done
export H_CAP=6 H_CAPERR=3 H_RAND=300
for p in oracle_adapter percolator_vault oracle_amm_matcher matcher; do for s in $(seq 1 40); do
  m=$(python3 -I mut.py $(new $p) mut/$p-$s.so $s); timeout 60 ./run.sh $p.so mut-$p-$s $(new $p) /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b/mut/$p-$s.so /tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/smoke-f65956b/t; rc=$?
  echo "$p seed $s $m rc $rc $(python3 -I sum.py diff-mut-$p-$s.jsonl 2>/dev/null | head -1 | grep -o 'cases.*different [0-9]*')"; rm -f mut/$p-$s.so
done; done
