#!/bin/bash
# all13i.sh: Incentives, the full counts: random worlds, real receipts, Init, account matrix; at most 8 threads
cd $(dirname $0); . ./env.sh; export TMO=1500
THREADS=5 ./run13.sh i13_w ${N:-3000} 31 > i-worlds.txt & RW=${R:-1500} THREADS=2 ./run13.sh i13_r 0 32 > i-real.txt & A=60000 THREADS=1 ./run13.sh i13_a 0 33 > i-attack.txt & wait; echo END > all13i.done
