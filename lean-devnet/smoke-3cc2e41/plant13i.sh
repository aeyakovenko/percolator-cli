#!/bin/bash
# plant13i.sh <n[d|t]>...: one copy of the new Incentives program with one instruction broken (fault8.py), against the model, the worlds and the matrix. First thing that notices it
cd $(dirname $0); . ./env.sh; N=$F/frozen-3cc2e41/incentives_module.so; mkdir -p mut/i13
[ -f mut/i13/base.txt ] || { : > mut/i13/base.txt; $0 clean; grep -a "STILL ACCEPTED\|aborts" mut/i13/clean.m | cut -f5 | sort > mut/i13/base.txt; } # what the unbroken copy gives
for I in $@; do B=$D/mut/i13/$I.so; if [ $I = clean ]; then cp $N $B; else python3 -I fault8.py $N $B $I > /dev/null; fi
go() { env "${@:2}" H_STOP=1 H_I13S=77 H_OLD=$F/frozen-0c6c67f/incentives_module.so H_NEW=$B H_CORE=$F/frozen-3cc2e41/percolator.so H_INS=$F/frozen-3cc2e41/insurance_module.so CARGO_MANIFEST_DIR=$D/n13/svm-runner nice timeout ${TO:-100} $D/tests-n13 --test-threads=1 --nocapture $1 2>&1; }
a=$(go i13_w H_I13=${W:-60} | grep -aoE "I13 BAD .{0,90}|panicked at.{0,60}" | head -1); w=worlds; [ -z "$a" ] && { a=$(go i13_a_init0 H_I13A=2000 | grep -aoE "I13 BAD .{0,90}|panicked at.{0,60}" | head -1); w=init; }
[ -z "$a" ] && { go i13_a_matrix H_I13A=1 > mut/i13/$I.m; a=$(grep -aoE "I13 BAD .{0,90}|panicked at.{0,60}" mut/i13/$I.m | head -1); [ -z "$a" ] && a=$(grep -a "STILL ACCEPTED\|aborts" mut/i13/$I.m | cut -f5 | sort | comm -13 mut/i13/base.txt - | head -1); w=matrix; }
R=$(go i13_r H_I13R=${RW:-0} | grep -aoE "I13 BAD .{0,90}|panicked at.{0,60}" | head -1); [ -z "$a" ] && [ -n "$R" ] && { a=$R; w=receipts; }
t=$([ $I = clean ] || python3 -I dis.py $N ${I%[dt]}-$((${I%[dt]}+1)) 2>/dev/null | tail -1); echo "$I | $t | $([ -n "$a" ] && echo "$w: $a" || echo NOT NOTICED)"; rm -f $B; done
