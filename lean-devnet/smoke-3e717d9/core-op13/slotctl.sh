#!/bin/bash
# slotctl.sh: Op 13 with the leg in every slot of the portfolio (group "leg slot"): old against new, then the 4 leg-search jumps that corectl.sh missed
. $(dirname $0)/env.sh; cd $D; O=$F/frozen-656b67c/percolator.so N=$F/frozen-9d41c2f/percolator.so; export ROOT=r H_CAP=3 H_CAPERR=2 H_RAND=200 H_DEEP=2; h() { head -1 sum-c.txt | grep -o 'cases.*different [0-9]*'; }
./core.sh $O $N 13 c >/dev/null; echo "old against new | $(h) | $(grep groups sum-c.txt | grep -o "'leg slot': [0-9]*")"
export H_CONTROL=1; for s in 7 16 23 36; do m=$(python3 -I mut.py $N mut/k.so $s 8504 9007); ./core.sh $O $D/mut/k.so 13 c >/dev/null; echo "changed code, seed $s $m | $(h)"; done; rm -f mut/k.so diff-c.jsonl sum-c.txt; echo DONE
