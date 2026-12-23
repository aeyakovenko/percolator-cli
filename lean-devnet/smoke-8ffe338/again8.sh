#!/bin/bash
# again8.sh <program> <instruction>...: the broken copies once more, with the cases of the real run; also compares the list of (old code -> new code) with that of the good file
cd $(dirname $0); . ./env.sh; p=$1; shift; N=$F/frozen-8ffe338; O=$F/frozen-a7d72f2; export H_CONTROL=1 H_LAM=1 H_TOK=2 H_CAP=3 H_CAPERR=2 H_RAND=20 THREADS=4 TMO=300
kinds(){ python3 -I tok8.py diff-ag8.jsonl x | grep -E "^[0-9]+ 8 op" | sed 's/^[0-9]* //' | sort; }
./run8.sh $p.so ag8 $O/$p.so $N/$p.so >/dev/null; kinds > ag-good.txt
for r in "$@"; do python3 -I fault8.py $N/$p.so mut/ag.so $r >/dev/null; ./run8.sh $p.so ag8 $O/$p.so mut/ag.so >/dev/null; echo "$p $r | $(head -1 sum-ag8.txt | grep -oE "cases [0-9]+ different [0-9]+") | new kinds of error change: $(kinds | comm -13 ag-good.txt - | wc -l)"; done
