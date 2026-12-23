#!/usr/bin/env python3
"""sum.py <diff-*.jsonl> [-v]: totals of one harvested differential"""
import json,sys,collections,re
R=[json.loads(l) for l in open(sys.argv[1])]; v='-v' in sys.argv
print(sys.argv[1].split('/')[-1],"cases",sum(r['n'] for r in R),"different",sum(r['nbad'] for r in R),"entered on both",sum(r['reached'] for r in R),"abort",sum(r['abort'] for r in R),"| calls taken from tests",sum(r['kind']=='base' for r in R),"| with fault set",sum(r['kind']!='base' for r in R))
ops=collections.defaultdict(lambda:dict(ok=0,err=0,full=0,words=0,n=0,bad=0,tags=collections.defaultdict(lambda:[0,None,None,0,0]),bok=[]))
g=collections.Counter()
for r in R:
    o=ops[r['label'].split('|')[0]]; o['n']+=r['n']; o['bad']+=r['nbad']
    if r['kind']=='base':
        t=next(iter(r['stats'])); o['ok' if t=='OK' else 'err']+=1
        if t=='OK': s=r['stats'][t]; o['bok'].append((s[4],s[3]))
    else: o[r['kind']]=o.get(r['kind'],0)+1
    for t,(n,lo,hi,sm,cua) in r['stats'].items():
        x=o['tags'][t]; x[0]+=n; x[1]=lo if x[1] is None else min(x[1],lo); x[2]=hi if x[2] is None else max(x[2],hi); x[3]+=sm; x[4]+=cua
    for k,n in r['groups'].items(): g[k]+=n
for k,o in sorted(ops.items()):
    b=o['bok']; cu=f"; CU of test calls {min(x[0] for x in b)}..{max(x[0] for x in b)}, change {min(x[1] for x in b)}..{max(x[1] for x in b)}" if b else ""
    codes=collections.Counter()
    for t,x in ((a,b) for a,b in o['tags'].items() if not a.startswith('other op')):
        m=re.search(r'Custom\((\d+)\)',t); codes[('other op ' if t.startswith('other op') else '')+m.group(1) if m else re.sub(r'.*, (.*)\)$',r'\1',t)]+=x[0]
    allt=o['tags']; own=[x for k2,x in allt.items() if not k2.startswith('other op')]; lo=min(x[1] for x in own); hi=max(x[2] for x in own); okc=allt['OK'][0] if 'OK' in allt else 0
    print(f"  {k}: test calls ok {o['ok']} / err {o['err']}, fault sets {o['full']}+{o['words']}, cases {o['n']} (success {okc}), different {o['bad']}{cu}; all cases CU change {lo}..{hi}"+(f"; successes: mean {allt['OK'][4]/okc:.0f} CU, change {allt['OK'][1]}..{allt['OK'][2]} mean {allt['OK'][3]/okc:+.1f}" if okc else ""))
    print("      results:"," ".join(f"{a}:{b}" for a,b in sorted(codes.items(),key=lambda x:str(x[0]))))
print("  groups:",dict(g))
for r in R:
    for b in r['bad'][: (10 if v else 1)]: print("  DIFF",r['label'],r['test'].split('::')[-1],b[:300])
