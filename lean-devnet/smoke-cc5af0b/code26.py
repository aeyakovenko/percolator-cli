#!/usr/bin/env python3
"""code26.py <old.so> <new.so>: the two machine codes side by side, without jump targets: every instruction that is not the same"""
import struct,sys,difflib,re
def text(f):
    b=open(f,'rb').read(); po,=struct.unpack_from('<Q',b,32); n,=struct.unpack_from('<H',b,56)
    for i in range(n):
        t,fl,off,va,pa,fs,ms,al=struct.unpack_from('<IIQQQQQQ',b,po+56*i)
        if fl&1: return b[off:off+fs]
def lines(c):
    l=[]
    for i in range(len(c)//8):
        op,r,o,im=struct.unpack_from('<BBhi',c,8*i)
        l.append(f'{op:02x} r{r&15} r{r>>4} '+('' if op==0x85 and r>>4==1 or op&7 in(5,6) else f'off {o} ')+(f'imm {im}' if not(op==0x85 and r>>4==1) else 'call'))
    return l
a,b=lines(text(sys.argv[1])),lines(text(sys.argv[2]))
same=0
for t,i,j,k,l in difflib.SequenceMatcher(None,a,b,False).get_opcodes():
    if t=='equal': same+=j-i; continue
    print(f'{i}-{j} | {k}-{l} |',' ; '.join(a[i:j]),' => ',' ; '.join(b[k:l]))
print(f'the same: {same} of {len(a)} and {len(b)}')
# where the jumps and calls go: the same place, once the two are laid side by side
A,B=text(sys.argv[1]),text(sys.argv[2]); m={}
for t,i,j,k,l in difflib.SequenceMatcher(None,a,b,False).get_opcodes():
    if t=='equal' or j-i==l-k:
        for x in range(j-i): m[i+x]=k+x
def goal(c,i):
    op,r,o,im=struct.unpack_from('<BBhi',c,8*i)
    if op&7 in(5,6) and op not in(0x85,0x95): return i+1+o
    if op==0x85 and r>>4==1: return i+1+im
n=bad=0
for i,k in m.items():
    x,y=goal(A,i),goal(B,k)
    if x is None and y is None: continue
    n+=1
    if x is None or y is None or m.get(x)!=y: bad+=1; print('jump',i,'->',x,'; new',k,'->',y,'; expected',m.get(x))
print(f'jumps and calls: {n}, of them to another place: {bad}')
def rest(f):
    b=open(f,'rb').read(); po,=struct.unpack_from('<Q',b,32); n,=struct.unpack_from('<H',b,56); l=[]
    for i in range(n):
        t,fl,off,va,pa,fs,ms,al=struct.unpack_from('<IIQQQQQQ',b,po+56*i)
        if t==1 and not fl&1: l.append(b[off:off+fs])
    return l
p,q=rest(sys.argv[1]),rest(sys.argv[2]); print('constant data:',[len(x) for x in p],[len(x) for x in q],'the same' if p==q else 'NOT the same')
