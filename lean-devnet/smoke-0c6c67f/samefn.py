"""samefn.py <old.so> <new.so> <first> <last>: is this piece of the new file in the old one, instruction for instruction? Call targets are left out of the comparison."""
import struct,sys
def code(p):
    b=open(p,'rb').read(); po,=struct.unpack_from('<Q',b,32); n,=struct.unpack_from('<H',b,56)
    for i in range(n):
        t,fl,off,va,pa,fs,ms,al=struct.unpack_from('<IIQQQQQQ',b,po+56*i)
        if fl&1: c=b[off:off+fs]
    return [c[j:j+8] if c[j]!=0x85 else c[j:j+2] for j in range(0,len(c),8)]
o,n=code(sys.argv[1]),code(sys.argv[2]); a,z=map(int,sys.argv[3:5]); w=n[a:z]
hit=[i for i in range(len(o)-len(w)+1) if o[i]==w[0] and o[i:i+len(w)]==w]
if hit: print(f'{a}..{z}: the same {z-a} instructions stand in the old file at',hit)
else:
    best=max(range(len(o)-len(w)+1),key=lambda i:sum(x==y for x,y in zip(o[i:i+len(w)],w))); d=[a+j for j,(x,y) in enumerate(zip(o[best:best+len(w)],w)) if x!=y]; print(f'{a}..{z}: closest at {best}, {len(d)} differ, first {d[:12]}')
