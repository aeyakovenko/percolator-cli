#!/bin/bash
# c378.sh <old> <new> <root> <file with lines "fault <i>" or "<nop|always|edge> <i>">: planted faults in the new vault file; each line must be noticed
cd $(dirname $0); while read k i; do if [ $k = fault ]; then python3 -I fault.py $2 mut/c378.so $i > /dev/null; else python3 -I nop.py $2 mut/c378.so $i $k; fi
export H_CONTROL=1 H_CAP=2 H_CAPERR=2 H_RAND=20; r=$(timeout 300 ./p378.sh $1 mut/c378.so $3 c378 2>&1 | grep "^diff-"); echo "$k $i | $(python3 -I dis.py $2 $i-$((i+1)) | tail -1) | ${r#diff-c378.jsonl }"; done < $4
rm -f mut/c378.so
