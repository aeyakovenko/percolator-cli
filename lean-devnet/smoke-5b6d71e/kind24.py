#!/usr/bin/env python3
"""kind24.py <dn.l> <list of nd>: where does each jump lead? 'refuse N' = straight to an exit with that error, 'other' = on with the calculation"""
import re,sys,collections
L=[l.rstrip('\n') for l in open(sys.argv[1])]
txt=lambda i:L[i].split(' ',1)[1]
def follow(i,n=16):
    out=[]; seen=set()
    while n and 0<=i<len(L) and i not in seen:
        seen.add(i); t=txt(i); m=re.match(r'goto (\d+)',t); n-=1
        if m: i=int(m[1]); continue
        out.append(t)
        if t.startswith('exit'): return out
        if t.startswith('if') or t.startswith('call'): return None
        i+=1
    return None
def code(o):
    if o is None: return None
    s=' ; '.join(o)
    m=re.search(r'\] = (\d+) op7a',s)
    if m and 'r0 = 1 opb7' in s: return 'refuse '+m[1]
    m=re.search(r'imm64 0 ; r0 \+= (\d+) op0',s)
    if m: return f'refuse builtin {m[1]}'
    if 'r0 = 1 opb7' in s: return 'refuse, code kept'
    return 'return'
c=collections.Counter(); ex=collections.defaultdict(list)
for x in open(sys.argv[2]):
    i=int(x.strip().rstrip('d')); t=txt(i); m=re.search(r'goto (\d+)',t)
    if not m: k='?'
    else:
        a,b=code(follow(int(m[1]))),code(follow(i+1)); k=f'taken: {a or "goes on"} | left out: {b or "goes on"}'
    c[k]+=1; ex[k].append(f'{i} {t}')
for k,n in c.most_common(60): print(n,k,ex[k][:3])
