import struct,sys
b=open(sys.argv[1],'rb').read(); po,=struct.unpack_from('<Q',b,32); n,=struct.unpack_from('<H',b,56)
for i in range(n):
    t,fl,off,va,pa,fs,ms,al=struct.unpack_from('<IIQQQQQQ',b,po+56*i)
    if fl&1: c=b[off:off+fs]
J={0:'ja',1:'==',2:'>',3:'>=',4:'&',5:'!=',10:'<',11:'<=',8:'call',9:'exit',6:'s>',7:'s>='}
A={0:'+=',1:'-=',2:'*=',3:'/=',4:'|=',5:'&=',6:'<<=',7:'>>=',9:'%=',10:'^=',11:'=',12:'s>>='}
def d(i):
    op,r,o,im=struct.unpack_from('<BBhi',c,i*8); x,y=r&15,r>>4; k=op&7; s=f'r{y}' if op&8 else str(im)
    if op==0x18: return f'r{x} = imm64 {im}'
    if k==5: return ('call '+str(im) if op>>4==8 else 'exit' if op>>4==9 else f'goto {i+1+o}' if op>>4==0 else f'if r{x} {J.get(op>>4,op)} {s} goto {i+1+o}')
    if k in(1,):return f'r{x} = [r{y}{o:+}] op{op:x}'
    if op in (0x7a,0x62,0x6a,0x72): return f'[r{x}{o:+}] = {im} op{op:x}'
    if k==3: return f'[r{x}{o:+}] = r{y} op{op:x}'
    return f'r{x} {A.get(op>>4,hex(op))} {s} op{op:x}'
for a in sys.argv[2:]:
    p,q=map(int,a.split('-')); print('--'); [print(i,d(i)) for i in range(p,q)]
