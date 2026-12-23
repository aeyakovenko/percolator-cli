import json,sys,glob,collections
zero=collections.defaultdict(list); lam=collections.Counter(); diffs=[]
for fn in sys.argv[1:]:
    for l in open(fn):
        r=json.loads(l); 
        for k,n in r.get('ch',{}).items():
            if k.startswith('ZERO '): zero[fn.split('diff-lam-')[-1].replace('.jsonl','')].append((k,n))
            if k.startswith('LAM '): lam[k]+=n
        for b in r.get('bad',[]): diffs.append((fn,r['label'],b[:200]))
print("=== 0-lamport per position: OK->refused means NEW adds the check; OK->OK means still accepted ===")
for prog,rows in sorted(zero.items()):
    seen=set()
    for k,n in rows:
        key=k[5:]
        if key in seen: continue
        seen.add(key); print(f"  [{prog}] {key}  x{n}")
print("=== LAM fold counts (expected-difference tally) ==="); 
for k,n in sorted(lam.items()): print(f"  {k}  x{n}")
print("=== unexpected differences ==="); 
for d in diffs[:40]: print("  DIFF",d)
if not diffs: print("  none")
