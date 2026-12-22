#!/bin/bash
# core62.sh <old percolator.so> <new> <root loading new> <root loading old>: Core at e62209ce. Ops 2, 12, 13 and 23 in depth, all others lightly; then all ops at medium depth; then same-file controls and planted faults in the changed code
cd $(dirname $0); . ./env.sh; O=$1 N=$2 R=$3 Q=$4; export H_E62=1; h() { head -1 sum-$1.txt | grep -o 'cases.*different [0-9]*'; }
for r in $R $Q; do ROOT=$r H_FUND=1 H_CAP=8 H_CAPERR=4 H_RAND=3000 ./core.sh $O $N 2,12,13,23 e62-$r > /dev/null; echo "ops 2, 12, 13, 23, tests loading the $([ $r = $R ] && echo new || echo old) file | $(h e62-$r) | $(grep 'test result' logs/run-e62-$r.txt)"; done
ROOT=$R H_E62=0 H_CAP=2 H_CAPERR=1 H_RAND=300 ./core.sh $O $N 0,1,3,4,5,6,7,8,9,10,11,14,15,16,17,18,19,20,21,22,24,25 e62-all > /dev/null; echo "all other ops | $(h e62-all) | $(grep 'test result' logs/run-e62-all.txt)"; echo RUNS DONE
export H_CONTROL=1 H_CAP=2 H_CAPERR=1 H_RAND=50 H_DEEP=1
for f in $O $N; do ROOT=$R ./core.sh $f $f 2,12,13,23 e62-c > /dev/null; echo "same file on both sides | $(h e62-c)"; done
L=$(python3 -I where.py $O $N | sed -n 's/.* new \([0-9]*\)-\([0-9]*\) .*/\1 \2/p' | while read a b; do [ $b -ge $a ] && python3 -I fault.py $N list $a $((b+1)); done | tr ' ' '\n')
echo "changed code: $(echo "$L" | wc -l) instructions, $(echo "$L" | grep -c j) conditional jumps"
for i in $( (echo "$L" | grep j | shuf --random-source=<(yes) -n ${NJ:-60}; echo "$L" | grep -v j | shuf --random-source=<(yes 1) -n ${NI:-30}) | sed 's/^.//'); do m=$(python3 -I fault.py $N mut/k62.so $i); ROOT=$R timeout 600 ./core.sh $O $D/mut/k62.so 2,12,13,23 e62-c > /dev/null; echo "$m | $(python3 -I dis.py $N $i-$((i+1)) | tail -1) | $(h e62-c) $(tail -1 logs/run-e62-c.txt)"; done; rm -f mut/k62.so diff-e62-c.jsonl; echo DONE
