#!/bin/bash
# corectl.sh <old> <new> <ops> <root that loads new> <first> <last>: controls for core.sh. Same file twice; new file's tests; broken jumps inside instructions first..last (the changed code) and anywhere
. $(dirname $0)/env.sh; cd $D; O=$1 N=$2; h() { head -1 sum-c.txt | grep -o 'cases.*different [0-9]*'; }
./core.sh $O $O $3 c >/dev/null; echo "old against old | $(h)"; ROOT=$4 ./core.sh $N $N $3 c >/dev/null; echo "new against new | $(h)"
ROOT=$4 ./core.sh $O $N $3 core-r >/dev/null; echo "tests loading the new file | $(head -1 sum-core-r.txt) | $(grep 'test result' logs/run-core-r.txt)"
export H_CAP=3 H_CAPERR=2 H_RAND=200 H_DEEP=2
for s in $(seq 1 40); do m=$(python3 -I mut.py $N mut/k.so $s $5 $6); timeout 600 ./core.sh $O $D/mut/k.so $3 c >/dev/null; echo "changed code, seed $s $m | $(h) $(tail -1 logs/run-c.txt)"; done
for s in $(seq 1 20); do m=$(python3 -I mut.py $N mut/k.so $s); timeout 600 ./core.sh $O $D/mut/k.so $3 c >/dev/null; echo "anywhere, seed $s $m | $(h) $(tail -1 logs/run-c.txt)"; done; rm -f mut/k.so diff-c.jsonl sum-c.txt; echo DONE
