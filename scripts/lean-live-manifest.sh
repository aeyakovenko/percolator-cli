#!/usr/bin/env bash
# Prints the manifest of the LIVE mainnet round (the default of the start scripts; the same rule as _lean-lib.ts
# liveManifestPath): lean-mainnet-v5.json (round 8) once the round-8 migration has completed it (round8CompleteAt),
# lean-mainnet-v4.json (round 7) until then. The fallback and v4 can be deleted once round 8 is live.
cd "$(dirname "$0")/.."
# round 16: lean-mainnet-v13.json once scripts/lean-mainnet-r16-migrate.ts has verified it (round16CompleteAt)
if node -e 'process.exit(require(process.argv[1]).round16CompleteAt?0:1)' "$PWD/lean-mainnet-v13.json" 2>/dev/null; then echo lean-mainnet-v13.json; exit 0; fi
# round 15: lean-mainnet-v12.json once scripts/lean-mainnet-r15-migrate.ts has verified it (round15CompleteAt)
if node -e 'process.exit(require(process.argv[1]).round15CompleteAt?0:1)' "$PWD/lean-mainnet-v12.json" 2>/dev/null; then echo lean-mainnet-v12.json; exit 0; fi
# round 14: lean-mainnet-v11.json once scripts/lean-mainnet-r14-migrate.ts has verified it (round14CompleteAt)
if node -e 'process.exit(require(process.argv[1]).round14CompleteAt?0:1)' "$PWD/lean-mainnet-v11.json" 2>/dev/null; then echo lean-mainnet-v11.json; exit 0; fi
# round 13: lean-mainnet-v10.json once scripts/lean-mainnet-r13-migrate.ts has verified it (round13CompleteAt)
if node -e 'process.exit(require(process.argv[1]).round13CompleteAt?0:1)' "$PWD/lean-mainnet-v10.json" 2>/dev/null; then echo lean-mainnet-v10.json; exit 0; fi
# round 12: lean-mainnet-v9.json once scripts/lean-mainnet-r12-migrate.ts has verified it (round12CompleteAt)
if node -e 'process.exit(require(process.argv[1]).round12CompleteAt?0:1)' "$PWD/lean-mainnet-v9.json" 2>/dev/null; then echo lean-mainnet-v9.json; exit 0; fi
# round 11: lean-mainnet-v8.json once scripts/lean-mainnet-r11-migrate.ts has verified it (round11CompleteAt)
if node -e 'process.exit(require(process.argv[1]).round11CompleteAt?0:1)' "$PWD/lean-mainnet-v8.json" 2>/dev/null; then echo lean-mainnet-v8.json; exit 0; fi
# round 10: lean-mainnet-v7.json once scripts/lean-mainnet-r10-migrate.ts has verified it (round10CompleteAt)
if node -e 'process.exit(require(process.argv[1]).round10CompleteAt?0:1)' "$PWD/lean-mainnet-v7.json" 2>/dev/null; then echo lean-mainnet-v7.json; exit 0; fi
# round 9: lean-mainnet-v6.json once scripts/lean-mainnet-r9-migrate.ts has verified it (round9CompleteAt)
if node -e 'process.exit(require(process.argv[1]).round9CompleteAt?0:1)' "$PWD/lean-mainnet-v6.json" 2>/dev/null; then echo lean-mainnet-v6.json; exit 0; fi
if node -e 'process.exit(require(process.argv[1]).round8CompleteAt?0:1)' "$PWD/lean-mainnet-v5.json" 2>/dev/null; then echo lean-mainnet-v5.json; else echo lean-mainnet-v4.json; fi
