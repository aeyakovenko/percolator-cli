#!/usr/bin/env python3
"""patch.py <new.so> <out.so> <instruction> <field: op|reg|off|imm> <value> ...: broken copy with chosen instructions changed"""
import struct,sys
b=bytearray(open(sys.argv[1],'rb').read()); po,=struct.unpack_from('<Q',b,32); n,=struct.unpack_from('<H',b,56)
for i in range(n):
    t,fl,off,va,pa,fs,ms,al=struct.unpack_from('<IIQQQQQQ',b,po+56*i)
    if fl&1: lo=off
a=sys.argv[3:]
for i in range(0,len(a),3):
    o=lo+8*int(a[i]); v=int(a[i+2],0)
    if a[i+1]=='op': b[o]=v
    elif a[i+1]=='reg': b[o+1]=v
    elif a[i+1]=='off': struct.pack_into('<h',b,o+2,v)
    else: struct.pack_into('<i',b,o+4,v)
open(sys.argv[2],'wb').write(b)
