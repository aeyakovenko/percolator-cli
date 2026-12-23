#!/bin/bash
# plant21.sh <n | nd | clean>: one fault (fault8.py) in CloseReceipt of the new Insurance (instructions 1079 to 1243); noticed by the made-up accounts, the histories or the runs with one thing wrong?
cd $(dirname $0); . ./env.sh; I=$1; N=$F/frozen-252c3b4/insurance_module.so; mkdir -p mut/p21; B=$D/mut/p21/$I.so; [ $I = clean ] && cp $N $B || python3 -I fault8.py $N $B $I > /dev/null
go() { env "${@:2}" H_STOP=1 H_I21S=9 H_CORE=$F/frozen-252c3b4/percolator.so H_IOLD=$F/frozen-3cc2e41/insurance_module.so H_ILIVE=$F/frozen-85709e4/insurance_module.so H_INS=$B CARGO_MANIFEST_DIR=$D/n13/svm-runner nice timeout 100 $D/tests-n21 --test-threads=1 --nocapture ins21::$1 2>&1 | grep -aoE "I21 BAD .{0,110}|panicked at.{0,60}" | head -1; }
a=$(go i21_direct H_I21D=1); w="exact code"; [ -z "$a" ] && { a=$(go i21_made0 H_I21C=20000); w="made up"; }; [ -z "$a" ] && { a=$(go i21_world0 H_INS21=40 H_I21N=250); w=histories; }; [ -z "$a" ] && { a=$(go i21_world1 H_INS21=10 H_I21N=250 H_SWEEP=4); w="one thing wrong"; }
echo "$I | $(python3 -I dis.py $N ${I%[dt]}-$((${I%[dt]}+1)) 2>/dev/null | tail -1) | $([ -n "$a" ] && echo "$w: $a" || echo NOT NOTICED)"; rm -f $B
