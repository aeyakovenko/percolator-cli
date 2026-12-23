import json,collections,sys
c=collections.Counter(); e=collections.Counter()
for l in open(sys.argv[1]):
    d=json.loads(l)
    for k,v in d['ch'].items():
        if k.startswith('TOK '): 
            _,g,r=k.split(' | '); c[(int(k.split()[2]),g.replace('token program: ',''),r)]+=v
        if k.startswith('8 '): e[k]+=v
o=None
for (op,g,r),v in sorted(c.items()):
    if op!=o: print('op',op); o=op
    print('  ',g,'|',r,'x',v)
if len(sys.argv)>2:
    for k,v in sorted(e.items()): print(v,k)
