import json,collections,sys
c=collections.Counter()
for f in sys.argv[1:]:
    for l in open(f):
        for k,v in json.loads(l)['ch'].items():
            if k.startswith(('11 ','XTRA')): c[k]+=v
for k,v in sorted(c.items()): print(f'{v:9}',k)
