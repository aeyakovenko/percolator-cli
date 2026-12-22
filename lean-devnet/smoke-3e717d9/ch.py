#!/usr/bin/env python3
"""ch.py <diff-*.jsonl> [filter]: old -> new outcome counts of the cases made for the two fixes"""
import json,sys,collections
c=collections.Counter(); n=0
for l in open(sys.argv[1]):
    r=json.loads(l); n+=r['nchg']
    for k,v in r['ch'].items(): c[k]+=v
print("cases where old and new gave a different result:",n)
for k,v in sorted(c.items()):
    if len(sys.argv)<3 or sys.argv[2] in k: print(f"{v:8} {k}")
