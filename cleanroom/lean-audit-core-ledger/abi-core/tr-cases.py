#!/usr/bin/env python3
"""tr-cases.py: hand-made Trade (op 11) cases on perc-showcase's Core snapshots (the core case set has none), built with
core-cases' own helpers (its module code is run, then its case list is replaced)."""
import sys
SRC = "/home/ubuntu/build-tree/perc-showcase/tools/sbpf/core/core-cases"
sys.argv = [SRC, "/home/ubuntu/build-tree/perc-showcase/tools/sbpf/core/snap-r16.json", "/dev/null"]
g = {"__name__": "core_cases"}
exec(open(SRC).read(), g)
C = g["C"]; C.clear(); case, patch, u64, B, T = g["case"], g["patch"], g["u64"], g["B"], g["T"]
R = [("dex", 0, 1), ("mkt", 0, 1), ("pfl1", 0, 1), ("trader1", 1, 0), ("pfl2", 0, 1), ("trader2", 1, 0)]
Rr = [("dex", 0, 1), ("mkt", 0, 1), ("pfl2", 0, 1), ("trader2", 1, 0), ("pfl1", 0, 1), ("trader1", 1, 0)]
tr = lambda mode, q, ex=None: bytes([11, mode]) + u64(q) + (u64(ex) if ex is not None else b"")
mkt_fund = patch(T["mkt"]["data"], 344, u64(1))
case("tr-ok-open-inc", T, R, tr(0, 1_000_000))
case("tr-ok-open-new", B, R, tr(0, 2_000_000))
case("tr-ok-open-exec-up", T, R, tr(0, 1_000_000, 100_040_000))
case("tr-ok-open-exec-dn-fund", T, R, tr(0, 3_000_000, 99_970_000), over={"mkt": {"data": mkt_fund}})
case("tr-ok-close-part", T, R, tr(1, 4_000_000))
case("tr-ok-close-full", T, R, tr(1, 10_000_000))
case("tr-ok-close-exec", T, R, tr(1, 5_000_000, 100_500_000))
case("tr-ok-close-full-exec-dn", T, R, tr(1, 10_000_000, 99_000_000))
case("tr-e-close-over", T, R, tr(1, 10_000_001))
case("tr-e-open-side", T, Rr, tr(0, 1_000_000))
case("tr-e-close-noleg", B, R, tr(1, 1_000_000))
case("tr-e-open-stale", T, R, tr(0, 1_000_000), slot=151)
case("tr-e-open-clamp", T, R, tr(0, 1_000_000, 106_000_000))
case("tr-e-open-funds", T, R, tr(0, 10**12))
case("tr-e-qty0", T, R, tr(0, 0))
case("tr-e-mode5", T, R, tr(5, 1_000_000))
case("tr-e-nosig", T, R, tr(0, 1_000_000), over={"trader2": {"signer": False}})
case("tr-e-short", T, R, tr(0, 1_000_000)[:9])

# ---- non-shortcut paths: raw basis above OI (ADL haircut), settlement inside the trade, fee 0, premium up, other slots
mk_k, KZ, L0 = g["mk_k"], g["KZ"], g["L0"]
mAdl = patch(T["mkt"]["data"], 224, u64(30_000_000))
mAdl2 = patch(mAdl, 232, u64(20_000_000))
mK = mk_k(KZ + 10**10, KZ - 10**10)
case("tr-ok-open-adl", T, R, tr(0, 1_000_000), over={"mkt": {"data": mAdl}})
case("tr-ok-open-adl2", T, R, tr(0, 3_000_000, 100_020_000), over={"mkt": {"data": mAdl2}})
case("tr-ok-close-adl", T, R, tr(1, 2_000_000), over={"mkt": {"data": mAdl}})
case("tr-ok-close-adl-cap", T, R, tr(1, 3_333_333), over={"mkt": {"data": mAdl}})
case("tr-e-close-adl-over", T, R, tr(1, 3_400_000), over={"mkt": {"data": mAdl}})
case("tr-ok-close-adl2", T, R, tr(1, 3_000_000, 100_300_000), over={"mkt": {"data": mAdl2}})
case("tr-ok-open-settle", T, R, tr(0, 1_000_000), over={"mkt": {"data": mK}})
case("tr-ok-close-settle", T, R, tr(1, 4_000_000), over={"mkt": {"data": mK}})
case("tr-ok-close-settle-full", T, R, tr(1, 10_000_000), over={"mkt": {"data": mK}})
case("tr-ok-open-fee0", T, R, tr(0, 1_000_000, 100_010_000), over={"mkt": {"data": patch(T["mkt"]["data"], 152, u64(0))}})
case("tr-ok-open-exec-up-fund", T, R, tr(0, 2_000_000, 100_040_000), over={"mkt": {"data": mkt_fund}})
case("tr-ok-open-mark-up", T, R, tr(0, 1_000_000), over={"mkt": {"data": patch(T["mkt"]["data"], 80, u64(120 * 10**6))}})
case("tr-ok-close-mark-dn", T, R, tr(1, 5_000_000), over={"mkt": {"data": patch(T["mkt"]["data"], 80, u64(90 * 10**6))}})
case("tr-e-open-otherslot", T, R, tr(0, 1_000_000), over={"pfl1": {"data": patch(T["pfl1"]["data"], L0 + 8, u64(99))}})
pJunk = patch(patch(patch(B["pfl1"]["data"], L0 + 72, u64(5)), L0 + 80, u64(7)), L0 + 96, u64(3))
case("tr-ok-open-junk-inactive", B, R, tr(0, 2_000_000), over={"pfl1": {"data": pJunk}})
import json
json.dump({"features": "simd0460", "cases": C}, open("cases-tr.json", "w"), indent=1)
print(len(C), "cases")
