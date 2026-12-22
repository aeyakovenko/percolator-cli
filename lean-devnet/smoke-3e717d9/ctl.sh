#!/bin/bash
# ctl.sh: controls. Same file on both sides; the fix undone or widened; then 40 broken copies (one inverted jump) of each new file
. $(dirname $0)/env.sh; cd $D; export H_CAP=6 H_CAPERR=4 H_RAND=300 H_FEEDS=2 H_MATRIX=1
res() { echo "$1 | $(python3 -I sum.py diff-$2.jsonl | head -1 | grep -o 'cases.*different [0-9]*') | $(python3 -I sum.py diff-$2.jsonl | grep -m1 DIFF | cut -c1-230)"; rm -f diff-$2.jsonl; }
echo SAME; for x in "governance_module $GO $GN" "oracle_amm_matcher $AO $AN"; do set -- $x
  H_EXPECT=0 ./run.sh $1.so c $2 $2 o; res "$1 old against old, plain comparison" c
  H_EXPECT=0 ./run.sh $1.so c $3 $3 n; res "$1 new against new, plain comparison" c
  H_EXPECT=1 ./run.sh $1.so c $3 $3 n; res "$1 new against new, expected-difference comparison" c
  H_EXPECT=1 ./run.sh $1.so c $2 $2 o; res "$1 old against old, expected-difference comparison (= the fix missing: must fire)" c; done
t() { p=$1 A=$2 N=$3 w=$4; shift 4; python3 -I patch.py $N mut/t.so "$@"; H_EXPECT=1 ./run.sh $p.so c $A $D/mut/t.so o; res "$p $w" c; }
echo TARGETED
t oracle_amm_matcher $AO $AN "hybrid flag not checked (mask 1)" 3525 imm 1
t oracle_amm_matcher $AO $AN "mask 11 (refuses PIN_FID too)" 3525 imm 11
t oracle_amm_matcher $AO $AN "mask 13 (refuses PIN_QFID too)" 3525 imm 13
t oracle_amm_matcher $AO $AN "mask 8 (quote flag no longer refused)" 3525 imm 8
t oracle_amm_matcher $AO $AN "reads ewmaMaxDevBps instead of alpha" 3527 off 392
t oracle_amm_matcher $AO $AN "reads ewmaPrice instead of alpha" 3527 off 384
t oracle_amm_matcher $AO $AN "reads only the low 32 bits of alpha" 3527 op 0x61
t oracle_amm_matcher $AO $AN "alpha not checked" 3528 op 0x05 3528 off 0
t governance_module $GO $GN "every proposal counts as closed" 794 op 0xb7 794 reg 1 794 off 0 794 imm 1 796 op 0xb7 796 reg 1 796 off 0 796 imm 1
t governance_module $GO $GN "owned by the program and not live counts as closed" 794 op 0xb7 794 reg 1 794 off 0 794 imm 1
t governance_module $GO $GN "an account of another owner never counts as closed" 792 op 0xb7 792 reg 1 792 off 0 792 imm 0
t governance_module $GO $GN "owner of the proposal not looked at" 773 op 0x05
t governance_module $GO $GN "end slot not checked" 841 op 0x05 841 off 0
echo RANDOM; for p in governance_module oracle_amm_matcher; do [ $p = governance_module ] && { A=$GO; N=$GN; } || { A=$AO; N=$AN; }
  for s in $(seq 1 40); do m=$(python3 -I mut.py $N mut/r.so $s); H_EXPECT=1 timeout 200 ./run.sh $p.so c $A $D/mut/r.so o; echo "$p seed $s $m | $(python3 -I sum.py diff-c.jsonl 2>/dev/null | head -1 | grep -o 'cases.*different [0-9]*') $(tail -1 logs/run-c.txt)"; rm -f diff-c.jsonl; done; done; rm -f mut/*.so; echo DONE
