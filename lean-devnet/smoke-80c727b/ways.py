#!/usr/bin/env python3
"""ways.py <old listing> <new listing> <jump files...>: in the stretch, how many instructions ran and which ways of the conditional jumps were never taken"""
import re,sys,collections
L=[[l.rstrip('\n').split(' ',1)[1] for l in open(f)] for f in sys.argv[1:3]]
R=[(3617,6302),(3617,6298)]
W=collections.Counter()
for f in sys.argv[3:]:
    for l in open(f):
        w,p,far,n=map(int,l.split()); W[w,p,far]+=n
for w in (0,1):
    lo,hi=R[w]; T=L[w]
    real=[p for p in range(lo,hi) if not (T[p-1].find('imm64')>=0)]
    ran=[p for p in real if W[w,p,0]+W[w,p,1]]
    J=[p for p in real if T[p].startswith('if')]
    miss=[]
    for p in J:
        t=int(re.search(r'goto (\d+)',T[p])[1])
        for far in (0,1):
            if not W[w,p,far]: miss.append((p,T[p],'taken' if far else 'not taken'))
    print(['old','new'][w],f'instructions run {len(ran)} of {len(real)}; ways of jumps {2*len(J)-len(miss)} of {2*len(J)}')
    for m in miss: print('  never',m)
