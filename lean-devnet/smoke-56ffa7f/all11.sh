#!/bin/bash
# all11.sh: the full comparisons, one after the other
cd $(dirname $0); . ./env.sh; O=$F/frozen-7450da7; N=$F/frozen-56ffa7f
ROOT=g5 TMO=1500 ./run11.sh matcher.so ma $O/matcher.so $N/matcher.so; ROOT=f7 TMO=1500 ./run11.sh matcher.so mb $O/matcher.so $N/matcher.so
H_SEQ=1 ROOT=g5 TMO=2400 ./run11.sh governance_module.so ga $O/governance_module.so $N/governance_module.so; H_SEQ=1 ROOT=f7 H_ORDER=0 TMO=2400 ./run11.sh governance_module.so gb $O/governance_module.so $N/governance_module.so; echo END
