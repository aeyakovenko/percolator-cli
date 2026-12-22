import json,sys,collections
for f in sys.argv[1:]:
    c=collections.Counter(); ab=collections.Counter()
    for l in open(f):
        r=json.loads(l); p=r['label'].split('|')
        if r['kind']=='base' : c[(p[0],p[2],'ok' if p[1]=='OK' else 'err')]+=1
        for a in r.get('aborts',[]): ab[(p[0],a[:230])]+=1
    print(f.split('/')[-1]); 
    d=collections.defaultdict(lambda:collections.defaultdict(list))
    for (o,v,k),n in sorted(c.items()): d[o][k].append(f"{v} x{n}")
    for o in d:
        for k in d[o]: print("  ",o,k,"; ".join(d[o][k])[:900])
    for (o,a),n in list(ab.items())[:12]: print("   ABORT",o,a)
