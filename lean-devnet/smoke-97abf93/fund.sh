#!/usr/bin/env bash
# DEVNET ONLY. fund.sh <sol>: main smoke funder -> the fresh ctl funder; balances before / after. id.json is not used.
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); . "$D/env.sh"
echo "== $(date -u +%FT%TZ) funding (devnet)"
echo "main funder $($S address -k "$F") before: $($S -u "$RPC" balance -k "$F" 2>&1 | mask)"
echo "ctl funder $($S address -k "$FC") before: $($S -u "$RPC" balance -k "$FC" 2>&1 | mask)"
$S -u "$RPC" -k "$F" transfer "$($S address -k "$FC")" "${1:-4}" --allow-unfunded-recipient --commitment confirmed 2>&1 | mask | grep -i signature
echo "ctl funder after: $($S -u "$RPC" balance -k "$FC" 2>&1 | mask)"; echo "main funder after: $($S -u "$RPC" balance -k "$F" 2>&1 | mask)"
