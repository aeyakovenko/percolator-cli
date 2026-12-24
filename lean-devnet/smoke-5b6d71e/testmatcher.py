#!/usr/bin/env python3
"""testmatcher.py <noop.so> <out.so>: Percolator/TestMatcher.lean in machine code (the build of record leaves it out). Account data word 8 += word 216, word 16 = word 200, word 24 = word 208."""
import struct,sys
b=open(sys.argv[1],'rb').read(); A=96
def i(op,d,s,o,k=0): return struct.pack('<BBhi',op,d|s<<4,o,k)
t=b''.join([i(0x79,2,1,A+8),i(0x79,3,1,A+216),i(0x0f,2,3,0),i(0x7b,1,2,A+8),i(0x79,2,1,A+200),i(0x7b,1,2,A+16),i(0x79,2,1,A+208),i(0x7b,1,2,A+24),i(0xb7,0,0,0,0),i(0x95,0,0,0)])
g=len(t)-16; h=bytearray(b[:0x78]); r=bytearray(b[0x88:])
struct.pack_into('<Q',h,40,struct.unpack_from('<Q',h,40)[0]+g); struct.pack_into('<QQ',h,0x60,len(t),len(t))
struct.pack_into('<Q',r,0xe0+32-0x88+0,struct.unpack_from('<Q',r,0xe0+32-0x88)[0])
o=struct.unpack_from('<Q',b,40)[0]-0x88
struct.pack_into('<Q',r,o+64+32,len(t)); struct.pack_into('<Q',r,o+128+24,struct.unpack_from('<Q',b,0x88+o+128+24)[0]+g)
open(sys.argv[2],'wb').write(bytes(h)+t+bytes(r))
