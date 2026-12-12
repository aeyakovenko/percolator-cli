"""Per-user USDC ledger from journey/rows.jsonl: start 2,000, every row's delta, the last observed balance.
Run: python3 -I ledger.py journey/rows.jsonl"""
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1])]
def usd(x):
    x = int(x); s = "-" if x < 0 else "+"; x = abs(x); return f"{s}{x // 1_000_000}.{x % 1_000_000:06d}"
users = {}
for r in rows:
    u = r.get("user")
    if not u or u in ("-", "funder") or "dUsdc" not in r: continue
    d = users.setdefault(u, {"sum": 0, "last": None, "moves": []})
    d["sum"] += int(r["dUsdc"]); d["last"] = int(r["after"]["usdc"])
    if int(r["dUsdc"]) != 0: d["moves"].append((r["id"], int(r["dUsdc"])))
for u, d in users.items():
    print(f"{u:<5} start 2000.000000  Σ row deltas {usd(d['sum'])}  last balance {usd(d['last'])[1:]}  (2000 + Σ = {usd(2_000_000_000 + d['sum'])[1:]})")
    print("      " + ", ".join(f"{i} {usd(v)}" for i, v in d["moves"]))
