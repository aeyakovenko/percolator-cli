# cov.py <diff files>: what the special Incentives cases reached (deep, grid, genesis, matrix), and the case groups
import json,collections,sys
c=collections.Counter(); g=collections.Counter(); r=collections.defaultdict(lambda:[0,10**9,-10**9,0])
for f in sys.argv[1:]:
    for l in open(f):
        j=json.loads(l); c.update(j['ch']); g.update(j['groups'])
t=collections.defaultdict(collections.Counter)
for k,v in c.items():
    i=k.index(": ",k.index("targets")) if k.startswith("genesis") else (k.index(': InsufficientFundsForRent') if ': InsufficientFundsForRent' in k else k.rfind(": ")); t[k[:i]][k[i+2:]]+=v
print('case groups:',', '.join(f'{k} {v}' for k,v in g.most_common()))
for k in sorted(t): print(k,'|',', '.join(f'{a}:{b}' for a,b in sorted(t[k].items())))
