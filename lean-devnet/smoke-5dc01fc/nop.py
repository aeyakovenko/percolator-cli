#!/usr/bin/env python3
"""nop.py <new.so> <out.so> <instruction> nop|always|edge : a conditional jump never taken, always taken, or <= / >= / < / > exchanged for the neighbour that differs at equality"""
import struct,sys
b=bytearray(open(sys.argv[1],'rb').read()); po,=struct.unpack_from('<Q',b,32); n,=struct.unpack_from('<H',b,56)
for i in range(n):
    t,fl,off,va,pa,fs,ms,al=struct.unpack_from('<IIQQQQQQ',b,po+56*i)
    if fl&1: lo=off
o=lo+8*int(sys.argv[3]); m=sys.argv[4]; E={2:3,3:2,10:11,11:10}
if m=='nop': b[o]=5; b[o+1]=0; b[o+2:o+8]=bytes(6)
elif m=='always': b[o]=5; b[o+1]=0; b[o+4:o+8]=bytes(4)
else: b[o]=E[b[o]>>4]<<4|b[o]&15
open(sys.argv[2],'wb').write(b)
