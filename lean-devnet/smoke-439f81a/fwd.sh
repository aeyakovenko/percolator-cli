#!/bin/bash
# fwd.sh: build fwd.so (stand-in for Percolator) with the clang of the platform tools; LD = sbf.ld of the C SDK
$L/clang -target sbf -O2 -fno-builtin -fPIC -mcpu=v1 -c fwd.c -o mut/fwd.o && $L/ld.lld -shared -z notext --entry entrypoint -Bdynamic --script=$LD mut/fwd.o -o fwd.so
