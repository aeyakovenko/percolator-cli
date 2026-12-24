#!/bin/bash
# all30.sh: the counted runs, one after the other, at most 5 threads. Results next to this script
. $(dirname $0)/env.sh || exit 1; export TMO=1500
r() { $Z/run30.sh "$@" > $Z/$1.txt; }
for t in issue_431 exact_limit stays_open stays_open_large the_next_loss a_small_loss_on_purpose absent_holder absent_holder_the_second_time locked_by_money_before both_sides_of_the_loss share_growth how_long_a_gift_lasts incentives units; do r $t; done
r a_gift_is_not_taken_by_a_stranger 1000
r written_numbers 200000 0 21 5; r histories 2000 200 22 5   # about 10 minutes
echo finished
