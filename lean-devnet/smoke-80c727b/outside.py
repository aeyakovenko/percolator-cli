#!/usr/bin/env python3
"""outside.py <old.so> <new.so>: everything except the one function (old 3485-6582, new 3485-6578): same after moving call targets by 4?"""
import struct,sys
def load(f):
    b=open(f,'rb').read(); so,=struct.unpack_from('<Q',b,40); n,ix=struct.unpack_from('<HH',b,60); S=[struct.unpack_from('<IIQQQQIIQQ',b,so+64*i) for i in range(n)]
    st=S[ix][4]; return b,{b[st+s[0]:b.index(0,st+s[0])].decode():(s[3],b[s[4]:s[4]+s[5]] if s[1]!=8 else b'') for s in S}
(a,A),(b,B)=load(sys.argv[1]),load(sys.argv[2])
print({k:(hex(A[k][0]),len(A[k][1]),hex(B[k][0]) if k in B else None,len(B[k][1]) if k in B else None,A[k][1]==B.get(k,(0,b''))[1]) for k in A})
ta,tb=A['.text'][1],B['.text'][1]; va,vb=A['.text'][0],B['.text'][0]
I=lambda t:[t[i:i+8] for i in range(0,len(t),8)]; x,y=I(ta),I(tb); mv=lambda p:p if p<6582 else p-4
bad=[]; wide=False
for p in list(range(3485))+list(range(6582,len(x))):
    u,v=x[p],y[mv(p)]
    if wide: wide=False; continue
    if u[0]==0x18:
        wide=True; w1=x[p+1]; w2=y[mv(p)+1]
        k=int.from_bytes(u[4:],'little')|int.from_bytes(w1[4:],'little')<<32; l=int.from_bytes(v[4:],'little')|int.from_bytes(w2[4:],'little')<<32
        if u[:4]!=v[:4] or w1[:4]!=w2[:4] or k!=l: bad.append((p,hex(k),hex(l)))
        continue
    if u==v and not(u[0]==0x85 and u[1]>>4==1): continue
    if u[0]==0x85 and u[1]>>4==1 and v[:4]==u[:4]:
        s=mv(p+1+int.from_bytes(u[4:],'little',signed=True)); t=mv(p)+1+int.from_bytes(v[4:],'little',signed=True)
        if s==t: continue
    bad.append((p,u.hex(),v.hex()))
print('instructions outside the function that differ:',len(bad),bad[:20])
