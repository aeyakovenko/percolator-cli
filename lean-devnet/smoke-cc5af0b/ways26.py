#!/usr/bin/env python3
"""ways26.py <old.so> <new.so> <jump file>: how much of each file ran, and which ways of the conditional jumps were never taken"""
import struct,sys,collections
W=collections.Counter()
for l in open(sys.argv[3]):
    w,p,far,n=map(int,l.split()); W[w,p,far]+=n
C={1,2,3,4,5,6,7,10,11,12,13}
for w in (0,1):
    b=open(sys.argv[1+w],'rb').read(); po,=struct.unpack_from('<Q',b,32); n,=struct.unpack_from('<H',b,56)
    for i in range(n):
        t,fl,off,va,pa,fs,ms,al=struct.unpack_from('<IIQQQQQQ',b,po+56*i)
        if fl&1: c=b[off:off+fs]
    real=[]; i=0
    while i<len(c)//8: real.append(i); i+=2 if c[8*i]==0x18 else 1
    J=[p for p in real if c[8*p]&7 in (5,6) and c[8*p]>>4 in C]
    miss=[(p,'jump taken' if f else 'jump not taken') for p in J for f in (0,1) if not W[w,p,f]]
    print(['old','new'][w],f'instructions run {sum(1 for p in real if W[w,p,0]+W[w,p,1])} of {len(real)}; ways of jumps {2*len(J)-len(miss)} of {2*len(J)}; jumps never reached {sum(1 for p in J if not W[w,p,0]+W[w,p,1])}')
    print('  one way only:',*[f'{p} {m}' for p,m in miss if W[w,p,0]+W[w,p,1]],sep='\n    ')
    if '-j' in sys.argv and w: open(sys.argv[-1],'w').write('\n'.join(f'{p}d' for p in J if W[w,p,0]+W[w,p,1])+'\nclean\n')
