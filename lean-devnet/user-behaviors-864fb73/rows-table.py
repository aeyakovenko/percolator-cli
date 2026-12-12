"""Print every journey row (journey/rows.jsonl) as one line: id | user | result | dUSDC | invariants | signature.
Run: python3 -I rows-table.py journey/rows.jsonl > ROWS.txt   (the last row of an id is the one that counts; earlier
attempts of the same id are kept and marked 'superseded')."""
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1])]
last = {}
for i, r in enumerate(rows):
    last[r["id"]] = i
def usd(x):
    x = int(x); s = "-" if x < 0 else "+"; x = abs(x); return f"{s}{x // 1_000_000}.{x % 1_000_000:06d}"
print(f"{len(rows)} rows ({len(last)} distinct ids); every row's invariant check: {sum(1 for r in rows if r.get('invOk'))} ok / {sum(1 for r in rows if r.get('invOk') is False)} bad")
print("result: OK = landed as the user intended | FAIL <code> = the user's intended step was refused | REFUSED <code> = a")
print("misuse attempt sent WITHOUT preflight and refused on chain | LANDED = a misuse attempt that landed | NOTE = operator row")
print()
for i, r in enumerate(rows):
    if r.get("note"):
        res = "NOTE"
    elif "expect" in r:
        res = "LANDED" if r.get("landed") else f"REFUSED {r.get('code') if r.get('code') is not None else r.get('err')}"
    else:
        res = "OK" if r.get("ok") else f"FAIL {r.get('err') or r.get('code')}"
    sup = "" if last[r["id"]] == i else " (superseded)"
    d = usd(r["dUsdc"]) if "dUsdc" in r else ""
    inv = "inv ok" if r.get("invOk") else ("inv BAD: " + "; ".join(r.get("invProblems", [])) if r.get("invOk") is False else "")
    print(f"{r['id']:<34} {r.get('user','-'):<5} {res[:44]:<44} {d:>12} {inv:<7} {r.get('sig') or ''}{sup}")
    print(f"    {r.get('what','')}" + (f"  [expect: {r['expect']}]" if "expect" in r else ""))
