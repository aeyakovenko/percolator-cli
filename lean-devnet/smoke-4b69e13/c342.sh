#!/bin/bash
# c342.sh <old> <new> <root> <file with lines "fault <i>" or "<nop|always|edge> <i>">: planted faults in the new file; each line must be noticed by the #342 comparison
cd $(dirname $0); while read k i; do if [ $k = fault ]; then python3 -I fault.py $2 mut/c342.so $i > /dev/null; else python3 -I nop.py $2 mut/c342.so $i $k; fi
export H_CONTROL=1 H_CAP=1 H_CAPERR=1 H_RAND=10 H_FUND=1; r=$(timeout 300 ./p342.sh $1 mut/c342.so $3 11,23 c342 2>&1 | grep "^diff-"); echo "$k $i | $(python3 -I dis.py $2 $i-$((i+1)) | tail -1) | ${r#diff-c342.jsonl }"; done < $4
