#!/usr/bin/env bash
# DEVNET ONLY. Burn (set-upgrade-authority --final) the upgrade authority of the 6 programs of the liveness-gate bed
# (percolator-lean b0a15c8; adapted from lean-devnet/burn-verify-db65e9d/devnet/burn.sh).
# HARD GUARDS, checked for EVERY program before ANY burn is sent (all-or-nothing):
#   1. the RPC's genesis hash == devnet (EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG)
#   2. the program id is recorded in THIS bed's manifest (bed/manifest-lg-devnet.json) AND equals the address of the program
#      keypair in THIS bed's key dir (created by this bed's deploy)
#   3. the id appears NOWHERE in lean-mainnet-*.json or src/lean/abi.ts (any mainnet program id is refused)
#   4. on-chain code sha256 == the b0a15c8 pin (pins-b0a15c8.json) == the local ELF, and the current authority == the devnet funder
#   5. the id is NOT one of the kept devnet programs (lean-devnet/cleanup-2026-12-12/inventory.txt)
#   The post-burn upgrade attempt's leftover buffer is closed BY ADDRESS only (never `close --buffers`: the funder is shared).
#   burn.sh check      the guards only (nothing sent)
#   burn.sh burn       guards, then --final for each of the 6, then the post-burn verification
#   burn.sh verify     ProgramData authority / code hash of the 6 + an upgrade attempt that must fail
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$HERE/../../.." && pwd); cd "$REPO"
PINS="$HERE/../pins-b0a15c8.json"; INVENTORY="$REPO/lean-devnet/cleanup-2026-12-12/inventory.txt"
MANI="$HERE/../bed/manifest-lg-devnet.json"; KEYS="$HOME/.config/solana/lean-b0a15c8-lg-devnet"
BUILD=/home/ubuntu/build-tree/b0a15c8/src/build
SOLANA="${SOLANA_CLI:-$HOME/.local/agave-latest/bin/solana}"; FUNDER_KP="$HOME/.config/solana/id.json"
RPC="https://devnet.helius-rpc.com/?api-key=$(tr -d '[:space:]' < "$HOME/.helius")"
mask() { sed -u -E 's/api-key=[^ &"]+/api-key=***/g'; }
DEVNET_GENESIS=EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG
# name : manifest field : ELF file
PROGS="percolator:percolator oracle_adapter:oracleAdapter reward_module:rewardModule insurance_module:insuranceModule oracle_amm_matcher:oracleAmmMatcher percolator_vault:percolatorVault"
die() { echo "GUARD FAILED: $*"; exit 3; }
pin() { node -e 'const c=require(process.argv[1]).code[process.argv[2]];if(!c)process.exit(1);console.log(c.len,c.sha256)' "$PINS" "$1"; }
codehash() { # <id> <len>: sha256 of the first <len> bytes of the on-chain program data (after the 45-byte header)
  local f; f=$(mktemp); "$SOLANA" program dump "$1" "$f" -u "$RPC" >/dev/null 2>&1 || { echo "dump-failed"; rm -f "$f"; return; }
  head -c "$2" "$f" | sha256sum | cut -d' ' -f1; rm -f "$f"; }
guards() {
  local g; g=$(curl -s -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$RPC" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).result))')
  [ "$g" = "$DEVNET_GENESIS" ] || die "genesis hash $g is not devnet"
  echo "OK   RPC genesis $g == devnet"
  grep -q '"cluster": "devnet' "$MANI" || die "$MANI is not a devnet manifest"
  local funder; funder=$("$SOLANA" address -k "$FUNDER_KP")
  for e in $PROGS; do
    local n=${e%%:*} fld=${e##*:} id kid len sha onc auth
    id=$(node -e 'const m=require(process.argv[1]);console.log(m[process.argv[2]]??"")' "$MANI" "$fld"); [ -n "$id" ] || die "$n: not in the manifest"
    kid=$("$SOLANA" address -k "$KEYS/$n-keypair.json" 2>/dev/null); [ "$kid" = "$id" ] || die "$n: manifest id $id != this bed's program keypair $kid"
    if grep -l "$id" lean-mainnet-*.json src/lean/abi.ts >/dev/null 2>&1; then die "$n: $id appears in a MAINNET file ($(grep -l "$id" lean-mainnet-*.json src/lean/abi.ts | tr '\n' ' '))"; fi
    read -r len sha < <(pin "$n") || die "$n: no pin in abi.ts"
    [ "$(sha256sum "$BUILD/$n.so" | cut -d' ' -f1)" = "$sha" ] || die "$n: local b0a15c8 ELF != pin"
    if grep -q "$id" "$INVENTORY"; then die "$n: $id is in the kept-program inventory"; fi
    onc=$(codehash "$id" "$len"); [ "$onc" = "$sha" ] || die "$n: on-chain code $onc != pin $sha"
    auth=$("$SOLANA" program show "$id" -u "$RPC" | awk '/^Authority:/ {print $2}')
    echo "OK   $n $id: in this bed's manifest + key dir, absent from every mainnet file, on-chain code sha256 $sha == pin ($len B), authority $auth"
    [ "$auth" = "$funder" ] || [ "${1:-}" = "postburn" ] || die "$n: authority $auth is not the devnet funder"
  done
}
verify() {
  local burned=0
  for e in $PROGS; do
    local n=${e%%:*} fld=${e##*:} id len sha pdkey
    id=$(node -e 'const m=require(process.argv[1]);console.log(m[process.argv[2]])' "$MANI" "$fld"); read -r len sha < <(pin "$n")
    echo "== $n $id"
    "$SOLANA" program show "$id" -u "$RPC" | grep -E 'ProgramData Address|Authority|Last Deployed|Data Length'
    pdkey=$("$SOLANA" program show "$id" -u "$RPC" | awk '/ProgramData Address/ {print $3}')
    # raw ProgramData header: u32 tag (3) | u64 slot | u8 authority option (0 = None) | [32 authority]
    curl -s -X POST -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getAccountInfo\",\"params\":[\"$pdkey\",{\"encoding\":\"base64\",\"dataSlice\":{\"offset\":0,\"length\":45}}]}" "$RPC" \
      | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s).result.value;const b=Buffer.from(v.data[0],"base64");console.log(`   raw ProgramData: owner ${v.owner}, tag ${b.readUInt32LE(0)}, slot ${b.readBigUInt64LE(4)}, upgrade_authority option byte ${b[12]} (${b[12]===0?"None = BURNED":"Some"})`)})'
    echo "   on-chain code sha256 $(codehash "$id" "$len") (pin $sha)"
    "$SOLANA" program show "$id" -u "$RPC" | grep -q '^Authority: none' && burned=$((burned + 1))
  done
  echo "== $burned of 6 programs report Authority: none"
  # the 05a lesson: an "upgrade attempt" while an authority is still set SUCCEEDS — only try it when all 6 are burned
  [ "$burned" -eq 6 ] || { echo "NOT all burned: the upgrade attempt is skipped"; return; }
  echo "== a post-burn upgrade attempt (write-buffer + upgrade of the core with the funder as authority) MUST fail:"
  local id; id=$(node -e 'const m=require(process.argv[1]);console.log(m.percolator)' "$MANI")
  local bufkp; bufkp="$KEYS/postburn-upgrade-attempt-buffer.json"; [ -r "$bufkp" ] || (umask 077; node -e 'const {Keypair}=require("@solana/web3.js");require("fs").writeFileSync(process.argv[1],JSON.stringify(Array.from(Keypair.generate().secretKey)))' "$bufkp")
  "$SOLANA" program deploy "$BUILD/percolator.so" --program-id "$id" --buffer "$bufkp" -u "$RPC" -k "$FUNDER_KP" --upgrade-authority "$FUNDER_KP" 2>&1 | grep -v "^$" | grep -Ev "^[a-z]+( [a-z]+){11}$" | head -12
  echo "   (exit ${PIPESTATUS[0]}; the attempt used OUR buffer keypair $("$SOLANA" address -k "$bufkp"); it is closed by address)"
  "$SOLANA" program close "$("$SOLANA" address -k "$bufkp")" -u "$RPC" -k "$FUNDER_KP" 2>&1 | head -3
}
case "${1:-}" in
  check) guards ;;
  burn)
    guards
    echo "== all guards passed; burning (--final) the upgrade authority of the 6 programs"
    for e in $PROGS; do
      n=${e%%:*}; fld=${e##*:}; id=$(node -e 'const m=require(process.argv[1]);console.log(m[process.argv[2]])' "$MANI" "$fld")
      echo "-- $n $id"; "$SOLANA" program set-upgrade-authority "$id" --final -u "$RPC" -k "$FUNDER_KP" --upgrade-authority "$FUNDER_KP" --output json 2>&1 || echo "   set-upgrade-authority FAILED for $n"
    done
    verify ;;
  verify) guards postburn; verify ;;
  *) echo "usage: $0 check | burn | verify" >&2; exit 64 ;;
esac 2>&1 | mask
