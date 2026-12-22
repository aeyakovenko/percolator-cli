#!/bin/bash
# dsl.sh <gov|rew|inc> <old .so> <new .so> <test root loading the new file> <test root loading the old file>: a DSL port, everything must be identical. Then planted faults, only inside the changed code
cd $(dirname $0); . ./env.sh; cd $D; K=$1 O=$2 N=$3 R=$4 Q=$5; export H_EXPECT=0; h() { python3 -I sum.py $1 2>/dev/null | head -1 | grep -o 'cases.*different [0-9]*'; }
if [ $K = gov ]; then P=governance_module.so; export H_ORDER=2 H_CAP=20 H_CAPERR=8 H_RAND=3000; elif [ $K = inc ]; then P=incentives_module.so; export H_CAP=8 H_CAPERR=4 H_RAND=3000 H_INC=60000; else P=reward_module.so; export H_CAP=12 H_CAPERR=6 H_RAND=1000; fi
for r in $R $Q; do ./run.sh $P $K-$r $O $N $r; python3 -I sum.py diff-$K-$r.jsonl > sum-$K-$r.txt; echo "tests loading the $([ $r = $R ] && echo new || echo old) file | $(h diff-$K-$r.jsonl) | $(grep 'test result' logs/run-$K-$r.txt) $(tail -1 logs/run-$K-$r.txt)"; done; echo RUNS DONE
export H_CONTROL=1; if [ $K = gov ]; then export H_ORDER=1 H_CAP=6 H_CAPERR=4 H_RAND=300 H_MATRIX=1; elif [ $K = inc ]; then export H_CAP=4 H_CAPERR=2 H_RAND=200 H_INC=4000; else export H_CAP=8 H_CAPERR=4 H_RAND=200; fi
for f in $O $N; do ./run.sh $P $K-c $f $f $R; echo "same file on both sides | $(h diff-$K-c.jsonl)"; done
L=$(python3 -I where.py $O $N | sed -n 's/.* new \([0-9]*\)-\([0-9]*\) .*/\1 \2/p' | while read a b; do [ $b -ge $a ] && python3 -I fault.py $N list $a $((b+1)); done | tr ' ' '\n')
I=$( (echo "$L" | grep j | shuf --random-source=<(yes) -n ${NJ:-45}; echo "$L" | grep -v j | shuf --random-source=<(yes 1) -n ${NI:-20}) | sed 's/^.//' )
echo "changed code: $(echo "$L" | wc -l) instructions, $(echo "$L" | grep -c j) conditional jumps"
for i in $I; do m=$(python3 -I fault.py $N mut/$K.so $i); timeout 600 ./run.sh $P $K-c $O $D/mut/$K.so $R; echo "$m | $(python3 -I dis.py $N $i-$((i+1)) | tail -1) | $(h diff-$K-c.jsonl) $(tail -1 logs/run-$K-c.txt)"; done; rm -f mut/$K.so diff-$K-c.jsonl; echo DONE
