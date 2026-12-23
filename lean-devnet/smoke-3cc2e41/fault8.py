#!/usr/bin/env python3
"""fault.py <new.so> list <first> <last>            instructions in the range, j = conditional jump, i = other
   fault.py <new.so> <out.so> <instruction>        copy with that one instruction broken: jump inverted, load/store address +8, constant xor 1, register source + 1"""
import struct,sys
b=bytearray(open(sys.argv[1],'rb').read()); po,=struct.unpack_from('<Q',b,32); n,=struct.unpack_from('<H',b,56)
for i in range(n):
    t,fl,off,va,pa,fs,ms,al=struct.unpack_from('<IIQQQQQQ',b,po+56*i)
    if fl&1: lo=off
INV={1:5,5:1,2:11,11:2,3:10,10:3,6:13,13:6,7:12,12:7}
def kind(i):
    op=b[lo+8*i]; k=op&7
    if k in(5,6): return 'j' if op>>4 in INV else None      # jumps, calls, exit
    if op==0x18 or lo+8*i>=8+lo and b[lo+8*(i-1)]==0x18: return 'c' if op==0x18 else None
    return 'i'
if sys.argv[2]=='list': print(*[f'{kind(i)}{i}' for i in range(int(sys.argv[3]),int(sys.argv[4])) if kind(i)]); sys.exit()
i=int(sys.argv[3].rstrip('dt')); o=lo+8*i; op=b[o]; k=op&7
if sys.argv[3][-1]=='d': b[o:o+8]=bytes([5,0,0,0,0,0,0,0]); w='left out'
elif sys.argv[3][-1]=='t': b[o:o+8]=bytes([5,0,255,255,0,0,0,0]); w='endless loop here (is it ever reached?)'
elif kind(i)=='j': b[o]=(INV[op>>4]<<4)|(op&15); w='jump inverted'
elif kind(i)=='c': b[o+4]^=1; w='constant xor 1'
elif (op&15) in (1,3,9,10,11) or op in (0x71,0x61,0x69,0x79,0x72,0x73,0x7b,0x63,0x6b,0x7a,0x62,0x6a) : struct.pack_into('<h',b,o+2,struct.unpack_from('<h',b,o+2)[0]+8); w='address +8'
elif op&8: b[o+1]=(b[o+1]&15)|((((b[o+1]>>4)+1)%10)<<4); w='source register + 1'
else: b[o+4]^=1; w='constant xor 1'
open(sys.argv[2],'wb').write(b); print(f'instruction {i} {w}')
