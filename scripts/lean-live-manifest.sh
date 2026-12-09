#!/usr/bin/env bash
# Prints the manifest of the LIVE mainnet round (the default of the start scripts; the same rule as _lean-lib.ts
# liveManifestPath): lean-mainnet-v5.json (round 8) once the round-8 migration has completed it (round8CompleteAt),
# lean-mainnet-v4.json (round 7) until then. The fallback and v4 can be deleted once round 8 is live.
cd "$(dirname "$0")/.."
if node -e 'process.exit(require(process.argv[1]).round8CompleteAt?0:1)' "$PWD/lean-mainnet-v5.json" 2>/dev/null; then echo lean-mainnet-v5.json; else echo lean-mainnet-v4.json; fi
