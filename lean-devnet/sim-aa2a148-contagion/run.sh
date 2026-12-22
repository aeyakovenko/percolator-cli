r=$1 d=/home/ubuntu/build-tree/$2 p=$3 M=/home/ubuntu/build-tree/frozen-aa2a148
EXP_BTC=$p timeout 200 ./$r $d/percolator.so $M/matcher.so $d/oracle_adapter.so $d/reward_module.so $M/evil_matcher.so $d/percolator_vault.so $M/limit_matcher.so $d/oracle_amm_matcher.so $M/ewma_oracle.so $d/insurance_module.so > out-$r-$p.txt 2>&1
