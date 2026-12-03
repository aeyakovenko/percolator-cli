#!/usr/bin/env bash
# DEVNET ONLY. Deploy (or upgrade in place) one program of the round-4 ETH-expansion rehearsal with the Agave 4.4.1 CLI.
#   lean-r4-eth-devnet-deploy.sh <name> <path-to.so> [max-len]
# name: percolator | matcher | oracle_adapter | reward_module | oracle_amm_matcher | feed_program
# Program keypair = $OUT_DIR/<name>-keypair.json (created if missing; re-running with the same keypair UPGRADES in place).
# The Helius key is never printed (api-key=... is masked in all output).
set -euo pipefail
NAME="$1"; SO="$2"; MAXLEN="${3:-}"
OUT_DIR="${OUT_DIR:?set OUT_DIR to a scratch directory (never committed)}"
mkdir -p "$OUT_DIR"
# xtrace OFF from here on (`bash -x` / `set -x` would echo the Helius key in the assignment and in every command that carries the URL)
{ set +x; } 2>/dev/null
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d ' \n' < "$HOME/.helius")"
SOLANA="$HOME/.local/agave-latest/bin/solana"
KP="$OUT_DIR/$NAME-keypair.json"
if [ ! -f "$KP" ]; then
  node -e 'const {Keypair}=require("@solana/web3.js");require("fs").writeFileSync(process.argv[1],JSON.stringify(Array.from(Keypair.generate().secretKey)),{mode:0o600})' "$KP"
fi
[ "$("$SOLANA" genesis-hash -u "$RPC" 2>/dev/null)" = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" ] || { echo "refusing: RPC is not devnet" >&2; exit 1; }
ARGS=(program deploy "$SO" --program-id "$KP" -u "$RPC" -k "$HOME/.config/solana/id.json" --upgrade-authority "$HOME/.config/solana/id.json")
if [ -n "$MAXLEN" ]; then ARGS+=(--max-len "$MAXLEN"); fi
echo "deploy $NAME <- $SO (sha256 $(sha256sum "$SO" | cut -c1-16)…, $(stat -c %s "$SO") B)"
# the CLI prints a recovery seed phrase for the intermediate buffer keypair: keep only the result lines
"$SOLANA" "${ARGS[@]}" 2>&1 | sed -E 's/api-key=[^ "&]*/api-key=***/g' | grep -E '^(Program Id|Signature|Error|error)' || { echo "deploy produced no result line" >&2; exit 1; }
