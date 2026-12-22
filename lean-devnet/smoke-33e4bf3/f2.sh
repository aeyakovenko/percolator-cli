#!/bin/bash
# f2.sh <new .so> <root> <instruction>...: planted faults in the new file against the new file itself, both with the new layout of Op 6 (H_OP6=2)
cd $(dirname $0); . ./env.sh; cd $D; N=$1 R=$2; shift 2; export H_OP6=2 H_CONTROL=1 H_EXPECT=0 H_CAP=4 H_CAPERR=2 H_RAND=200 H_INC=4000
for i in 0 "$@"; do if [ $i = 0 ]; then cp $N mut/f2.so; m="no fault"; else m=$(python3 -I fault.py $N mut/f2.so $i); fi; ./run.sh incentives_module.so inc-2 $N $D/mut/f2.so $R; echo "$m | $(python3 -I dis.py $N $i-$((i+1)) | tail -1) | $(python3 -I sum.py diff-inc-2.jsonl | head -1 | grep -o 'cases.*different [0-9]*') $(tail -1 logs/run-inc-2.txt)"; done; rm -f mut/f2.so diff-inc-2.jsonl
