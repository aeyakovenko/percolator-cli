import json,sys,collections
c=collections.Counter(); bad=[]; g=collections.Counter(); st={}
for l in open(sys.argv[1]):
    j=json.loads(l)
    for k,v in j['ch'].items():
        if k[:3] in ('342','378'): c[k]+=v
    for k,v in j['groups'].items():
        if k[:3] in ('342','378'): g[k]+=v
    bad+=[(j['label'],b) for b in j['bad']]
for k,v in sorted(c.items()): print(f'{v:8} {k}')
print('planted cases',sum(g.values()))
if '-g' in sys.argv:
    for k,v in sorted(g.items()): print(f'{v:8} {k}')
print('different',len(bad)); [print('  ',a[:120],'|',b[:700]) for a,b in bad[:12]]
