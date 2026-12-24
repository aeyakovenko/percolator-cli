#!/bin/bash
# buildpair.sh: the runner of ../smoke-5b6d71e again in np80, with the second Core file and the register trace. np80/build: the .so files of n24, and percolator-new.so
. $(dirname $0)/env.sh; Z=$(dirname $(readlink -f $0)); R=$D/np80/svm-runner
[ -d $R ] || { mkdir -p $D/np80; cp -r $D/n24/svm-runner $D/n24/build $D/np80/; rm -rf $D/np80/build/m; cp -r $D/n24/Percolator $D/np80/ 2>/dev/null
  cp /home/ubuntu/build-tree/frozen-80c727b/percolator.so $D/np80/build/percolator-new.so
  # a copy of LiteSVM without the text filter for traces, the only part that needs a crate that is not here
  L=$(ls -d $HOME/.cargo/registry/src/*/litesvm-0.18.2); cp -r $L $D/np80/litesvm; sed -i 's/^ *"dep:nom",$//; /^\[dependencies.nom\]/,/^$/d' $D/np80/litesvm/Cargo.toml
  printf 'use std::collections::HashMap;\npub fn expr(_: &str) -> Result<(), ()> { Err(()) }\npub fn eval(_: &(), _: &HashMap<&str, Vec<String>>) -> bool { true }\n' > $D/np80/litesvm/src/register_tracing_filter.rs
  sed -i 's/^litesvm = .*/litesvm = { path = "..\/litesvm", features = ["register-tracing"] }\nsolana-program-runtime = "=4.3.2"/' $R/Cargo.toml; sed -i 's/^mod land1;/mod land1;\nmod pair;/' $R/src/lib.rs; }
python3 -I $Z/patchpair.py $D/land1.rs $R/src/land1.rs; cp $Z/pair.rs $R/src/
cd $R; O=$(CARGO_TARGET_DIR=$D/target nice $HOME/.cargo/bin/cargo test --release --no-run -j${J:-4} --offline 2>&1); echo "$O" | grep -E "^error" -A9 | head -${H:-60}; X=$(echo "$O" | grep -oP 'Executable.*\(\K[^)]+'); [ -n "$X" ] && cp $X $D/tests-np80.new && mv $D/tests-np80.new $D/tests-np80 && echo built
