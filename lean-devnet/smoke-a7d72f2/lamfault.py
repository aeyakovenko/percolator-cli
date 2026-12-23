"""lamfault.py <new.so> list <where-file> | <new.so> <out.so> <insn>: the lamports checks in changed code (load of a u64 from an account, then a jump against 0); the copy never refuses there"""
import struct,sys,re
b=bytearray(open(sys.argv[1],'rb').read()); po,=struct.unpack_from('<Q',b,32); n,=struct.unpack_from('<H',b,56)
for i in range(n):
    t,fl,off,va,pa,fs,ms,al=struct.unpack_from('<IIQQQQQQ',b,po+56*i)
    if fl&1: lo=off; N=fs//8
I=lambda i: struct.unpack_from('<BBhi',b,lo+8*i)
if sys.argv[2]=='list':
    for m in re.finditer(r'new (\d+)-(\d+)',open(sys.argv[3]).read()):
        for i in range(max(1,int(m[1])-1),int(m[2])+2):
            op,r,o,im=I(i)
            if op in(0x15,0x55) and im==0:
                for j in (1,2,3):
                    q,s,p,_=I(i-j)
                    if q==0x79 and s&15==r&15 and s>>4!=10 and p%8==0 and (p-72)%8==0 and p>=72: print(f'{i} r{s>>4}+{p}'); break
    sys.exit()
i=int(sys.argv[3]); op,r,o,im=I(i); struct.pack_into('<BBhi',b,lo+8*i,*( (0x05,0,0,0) if op==0x15 else (0x05,0,o,0) )); open(sys.argv[2],'wb').write(b)
