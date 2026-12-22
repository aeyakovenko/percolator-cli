#!/bin/bash
# vcmp.sh: Vault #367 against 3e717d9 on every upstream vault call; the old file sees the vault without its 16 new bytes. Then stamped receipts in the Incentives program
. $(dirname $0)/env.sh; cd $D; A=$F/frozen-3e717d9/percolator_vault.so N=$F/frozen-1ca509f/percolator_vault.so; export H_CAP=${H_CAP:-10} H_CAPERR=${H_CAPERR:-5} H_RAND=${H_RAND:-800}
./run.sh percolator_vault.so vault $A $N v; tail -2 logs/run-vault.txt; python3 -I sum.py diff-vault.jsonl > sum-vault.txt; head -60 sum-vault.txt | cut -c1-900
I=$F/frozen-3e717d9/incentives_module.so; H_STAMP=1 H_CAP=1 H_CAPERR=1 H_RAND=1 H_EXPECT=0 ./run.sh incentives_module.so stamp $I $I v --nocapture; grep -o "STAMP.*" logs/run-stamp.txt | sort | uniq -c > stamp.txt; cat stamp.txt | cut -c1-200; rm -f diff-stamp.jsonl
