#!/bin/bash
# plant8.sh: <0|1> one instruction of the changed code broken per copy (jump turned round; "d": instruction left out); is it noticed by the comparison (old file against the broken new one, same rules as the real run) and by the random pool states?
cd $(dirname $0); . ./env.sh; N=$F/frozen-8ffe338; O=$F/frozen-a7d72f2; W=$1; out=planted8-$W.txt; : > $out
ins(){ H_LAM=1 H_TOK=1 H_CAP=2 H_CAPERR=1 H_RAND=20 THREADS=2 TMO=300 H_CONTROL=1 ./run8.sh insurance_module.so ctl8$W $O/insurance_module.so $1 > /dev/null; a=$(head -1 sum-ctl8$W.txt | grep -oE "cases [0-9]+ different [0-9]+"); c=$(true || python3 -I tok8.py diff-ctl8$W.jsonl x | grep -E "^[0-9]+ 8 op" | awk '{s+=$1}END{print s+0}')
 r=$(H_KEEP=1 H_QUIET=1 H_STEPS=100 TMO=200 ./runflow.sh 30 $1 flow8::flow8 2>&1 | grep -E "^F8 (worlds|BAD)|panicked at|F8 worlds" | sed -E 's/.*(F8 worlds)/\1/' | head -4 | cut -c1-110 | tr '\n' ';'); echo "$2 | comparison: $a | states: $r" >> $out; }
[ $W = 0 ] && ins $N/insurance_module.so "unchanged file"
for r in $(awk "NR % 2 == $W" jumps8.txt); do python3 -I fault8.py $N/insurance_module.so mut/f8-$W.so $r > /dev/null; ins mut/f8-$W.so "$(python3 -I dis.py $N/insurance_module.so ${r%d}-$((${r%d}+1)) | tail -1)$([ $r = ${r%d} ] || echo " LEFT OUT")"; done; echo END >> $out
