#!/bin/bash
# all29.sh: the counted runs, one after the other, at most 5 threads. Results next to this script
. $(dirname $0)/env.sh || exit 1; export TMO=900
r() { t=$1; shift; $Z/run29.sh $t "$@" > $Z/${t#*::}.txt; }
r lb29::any_bytes 1000000 0 11 5; r lb29::every_old_byte 0 0 0 5; r lb29::histories_alone 1500 400 12 5
for t in old_books_under_the_new_program every_flag_byte lengths_and_counts; do r lb29::$t; done
r lbreal::histories 500 400 13 5; r lbreal::cut_sides 2000 0 14 5
for t in old_price_every_order winding_down_stranger the_boundary one_old_among_many not_from_core not_used_up_without_a_trade back_in_the_same_transaction after_the_refusal units; do r lbreal::$t; done
echo finished
