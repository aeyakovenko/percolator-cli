#!/usr/bin/env python3
"""code.py <old.so> <new.so>: how much machine code changed (jump/call offsets masked)"""
import struct,sys,difflib
def text(p):
    b=open(p,'rb').read(); po,=struct.unpack_from('<Q',b,32); n,=struct.unpack_from('<H',b,56)
    for i in range(n):
        t,fl,off,va,pa,fs,ms,al=struct.unpack_from('<IIQQQQQQ',b,po+56*i)
        if fl&1: c=b[off:off+fs]
    out=[]
    for i in range(0,len(c),8):
        q=c[i:i+8]; k=q[0]&7
        out.append((q[0],q[1])+((None,None) if q[0]==0x85 else (None,q[4:8]) if k in(5,6) else (q[2:4],q[4:8])))
    return out
a,b=text(sys.argv[1]),text(sys.argv[2]); s=difflib.SequenceMatcher(None,a,b,autojunk=False); ch=[o for o in s.get_opcodes() if o[0]!='equal']
print(sys.argv[1].split('/')[-1],"instructions",len(a),"->",len(b),"| changed blocks",len(ch),"| old instructions replaced",sum(o[2]-o[1] for o in ch),"| new",sum(o[4]-o[3] for o in ch)," at old index",[(o[1],o[2]-o[1],o[4]-o[3]) for o in ch][:14])
