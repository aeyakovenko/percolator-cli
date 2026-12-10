#!/usr/bin/env python3
"""scripts/_r9-liq-deploy.ts = scripts/lean-v2-deploy.ts with TWO substitutions (nothing else differs; `diff` shows it):
   the feed account (a mock_pyth-owned PriceUpdateV2-shaped account instead of the Pyth push-oracle PDA) and the cranker
   (scripts/_r9-liq-mock.ts pythCranker instead of the real-Pyth one). DEVNET rehearsal fixture."""
import re, pathlib
d = pathlib.Path(__file__).parent
s = (d / "lean-v2-deploy.ts").read_text()
a = 'conservation, programCodeHash, parseUsd, sleep, pythCranker, legRaw, liveManifestPath } from "./_lean-lib.js";'
assert s.count(a) == 1
s = s.replace(a, 'conservation, programCodeHash, parseUsd, sleep, legRaw, liveManifestPath } from "./_lean-lib.js";\nimport { pythCranker, mockFeedFor } from "./_r9-liq-mock.js";   // _r9-liq: the ONLY change besides the feed account below')
b = 'feed = derivePythPriceFeedAccount(DEFAULT_PYTH_SHARD_ID, feedId);'
assert s.count(b) == 1
s = s.replace(b, 'feed = mockFeedFor(s);   // _r9-liq: was derivePythPriceFeedAccount(DEFAULT_PYTH_SHARD_ID, feedId)')
(d / "_r9-liq-deploy.ts").write_text(s)
print("written", d / "_r9-liq-deploy.ts")
