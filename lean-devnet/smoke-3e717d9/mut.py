#!/usr/bin/env python3
"""mut.py <new.so> <out.so> <seed> [first last]: broken copy for the detection test. Inverts ONE random conditional jump of the code (jeq<->jne, jgt<->jle, jge<->jlt)."""
import struct,sys,random
b=bytearray(open(sys.argv[1],'rb').read()); po,=struct.unpack_from('<Q',b,32); n,=struct.unpack_from('<H',b,56)
for i in range(n):
    t,fl,off,va,pa,fs,ms,al=struct.unpack_from('<IIQQQQQQ',b,po+56*i)
    if fl&1: lo,sz=off,fs
inv={0x10:0x50,0x50:0x10,0x20:0xb0,0xb0:0x20,0x30:0xa0,0xa0:0x30}
j=[o for o in range(lo,lo+sz,8) if b[o]&7==5 and (b[o]&0xf0) in inv]
if len(sys.argv)>5: j=[o for o in j if int(sys.argv[4])<=(o-lo)//8<int(sys.argv[5])]
random.seed(int(sys.argv[3])); o=random.choice(j); b[o]=(b[o]&0x0f)|inv[b[o]&0xf0]
open(sys.argv[2],'wb').write(b); print("jumps",len(j),"changed instruction",(o-lo)//8)
