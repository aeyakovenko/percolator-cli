#!/bin/bash
# vctl2.sh: controls for vcmp.sh (one inverted jump per copy, small caps)
. $(dirname $0)/env.sh; cd $D; A=$F/frozen-3e717d9/percolator_vault.so N=$F/frozen-1ca509f/percolator_vault.so; export H_CONTROL=1 H_CAP=5 H_CAPERR=2 H_RAND=200; h() { python3 -I sum.py diff-vc.jsonl 2>/dev/null | head -1 | grep -o 'cases.*different [0-9]*'; }
for s in $(seq 1 40); do m=$(python3 -I mut.py $N mut/v2.so $s); timeout 600 ./run.sh percolator_vault.so vc $A $D/mut/v2.so v; echo "seed $s $m | $(h) $(tail -1 logs/run-vc.txt)"; done; rm -f diff-vc.jsonl mut/v2.so; echo DONE
