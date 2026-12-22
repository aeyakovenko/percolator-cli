#!/bin/bash
# trap.sh <prog.so> <new file> <instruction> <root>: put a crash at one instruction: the ops whose results change are the ops that run it
. $(dirname $0)/env.sh; cd $D; python3 -I patch.py $2 mut/t.so $3 op 0x79 $3 reg 0xa0 $3 off 32760 $3 imm 0
H_CONTROL=1 H_EXPECT=0 H_CAP=3 H_CAPERR=1 H_RAND=0 H_INC=0 H_MATRIX=0 H_FOCUS=99 ./run.sh $1 trap $2 $D/mut/t.so $4; echo "$1 instruction $3: $(tail -1 logs/run-trap.txt)"; python3 -I sum.py diff-trap.jsonl | grep " op [0-9]*:" | grep -v "different 0;" | sed 's/: test calls.*different/ different/' | cut -c1-90; rm -f mut/t.so diff-trap.jsonl
