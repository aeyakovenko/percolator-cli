# DEVNET ONLY. Shared settings for smoke-97abf93 (sourced). Never prints the RPC URL.
S=/home/ubuntu/.local/agave-latest/bin/solana
K="$HOME/.config/solana/lean-97abf93-smoke-devnet"
F="$HOME/.config/solana/lean-61e4f58-smoke-devnet/funder.json"   # main smoke funder 43mLgJQZ (new + aux)
FC="$K/funder-ctl.json"                                             # fresh ctl funder
NEW=/home/ubuntu/build-tree/frozen-97abf93; CTL=/home/ubuntu/build-tree/frozen-fb14c64
FEEDSO=/home/ubuntu/percolator-cli/lean-devnet/mock-feed/target/sbpfv3-solana-solana/release/mock_feed.so
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g'; }
[ "$($S -u "$RPC" genesis-hash 2>&1)" = EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG ] || { echo "RPC is not devnet" >&2; exit 2; }
