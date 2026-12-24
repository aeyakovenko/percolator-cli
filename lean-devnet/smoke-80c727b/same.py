#!/usr/bin/env python3
"""same.py <old.so> <new.so> <start old> <start new>: do two versions of ONE function do the same, whatever the input?
Walks both in step, every path. For each pair of places it keeps which registers and stack slots of the old one hold the same value
as which of the new one. Asked at every step: same branch on the same values, same stores outside the frame in the same order,
same calls with the same arguments, same result. Loops: until nothing changes.
Assumed: pointers that do not come from r10 do not point into this function's frame; a callee touches of the frame only what lies at or above a frame pointer it was given."""
import struct,sys,collections
def text(f):
    b=open(f,'rb').read(); po,=struct.unpack_from('<Q',b,32); n,=struct.unpack_from('<H',b,56)
    for i in range(n):
        t,fl,off,va,pa,fs,ms,al=struct.unpack_from('<IIQQQQQQ',b,po+56*i)
        if fl&1: return [(b[off+k],b[off+k+1]&15,b[off+k+1]>>4)+struct.unpack_from('<hi',b,off+k+2) for k in range(0,fs,8)]
T=[text(sys.argv[1]),text(sys.argv[2])]; S=(int(sys.argv[3]),int(sys.argv[4]))
END=[int(x) for x in sys.argv[5:7]] if len(sys.argv)>6 else None
class Differ(Exception): pass
W={0x79:8,0x61:4,0x69:2,0x71:1,0x7b:8,0x63:4,0x6b:2,0x73:1,0x7a:8,0x62:4,0x6a:2,0x72:1}
def target(w,x):   # a call into the changed file: places after the function are moved
    return x if x<=S[w] else x-(END[w]-END[0]) if END and x>=END[w] else ('inside',x)
def run(w,pc,loc):
    """from pc to the next branch or exit. loc: place -> value. Returns (what happened outside, how it ends, values)"""
    v=dict(loc); eff=[]; n=0
    g=lambda k: v[k] if k in v else ('unset',k,w)
    def off(t): return t[1] if isinstance(t,tuple) and t[0]=='sp' else None
    while True:
        op,d,s,o,im=T[w][pc]; k=op&7
        if op==0x18: v[d]=('c',(im&0xffffffff)|(T[w][pc+1][4]&0xffffffff)<<32); pc+=2; continue
        if k in(0,7) or k==4:
            a=g(d); b=g(s) if op&8 else ('c',im&(2**64-1)); c=op&0xf7 if k!=4 else op
            if op in(0xbf,): v[d]=b
            elif op in(0xb7,): v[d]=b
            elif op in(0x07,) and off(a) is not None: v[d]=('sp',off(a)+im)
            else:
                if off(a) is not None or (op&8 and off(b) is not None): raise Differ(f'arithmetic on a frame pointer at {pc}')
                v[d]=('op',op,o,a,b)
            pc+=1; continue
        if k in(1,2,3) and op in W:
            size=W[op]
            if k==1:
                p=g(s)
                if off(p) is not None:
                    q=off(p)+o
                    if size!=8 or q%8: raise Differ(f'odd stack load at {pc}')
                    v[d]=g(('s',q))
                else: v[d]=('load',size,p,o,v['mem'])
            else:
                p=g(d); x=g(s) if k==3 else ('c',im&(2**64-1))
                if off(p) is not None:
                    q=off(p)+o
                    if size!=8 or q%8: raise Differ(f'odd stack store at {pc}')
                    v[('s',q)]=x
                else:
                    if off(x) is not None: raise Differ(f'frame pointer stored outside at {pc}')
                    e=('store',size,p,o,x); eff.append(e); v['mem']=('after',e,v['mem'])
            pc+=1; continue
        if k==5:
            h=op>>4
            if h==0: pc+=1+o; continue
            if h==9: return eff,('exit',g(0)),v,None
            if h==8:
                t=('syscall',im) if s==0 else ('fn',target(w,pc+1+im))
                if s not in(0,1): raise Differ(f'call by register at {pc}')
                a=tuple(g(r) for r in range(1,6)); low=[off(x) for x in a if off(x) is not None]
                fr=()
                if low:
                    m=min(low); fr=tuple(sorted((q[1],x) for q,x in v.items() if isinstance(q,tuple) and q[0]=='s' and q[1]>=m))
                # leftover values in argument registers and slots need not agree; the relation reports them only if they are used
                e=('call',t,a,v['mem']); eff.append(('call',t,a,fr)); v['mem']=('after',e,v['mem'])
                for r in range(6): v[r]=('ret',r,e)
                if low:
                    for q in range(min(low)-min(low)%8,0,8): v[('s',q)]=('ret',('s',q),e)
                pc+=1; continue
            return eff,('if',op,g(d),g(s) if op&8 else im),v,(pc+1,pc+1+o)
        raise Differ(f'unknown instruction {op:x} at {pc}')
def meet(old,new,A,B):
    """places of both files -> class; two places stay equal only if they are equal on every way here"""
    keys=[(0,k) for k in A]+[(1,k) for k in B]; ids={}; out={}
    for w,k in keys:
        t=(A if w==0 else B)[k]
        if old is not None:
            if (w,k) not in old: continue
            t=(old[w,k],t)
        out[w,k]=t
    if old is not None: out={k:t for k,t in out.items()}
    # numbered so that a repeated visit gives the same numbers
    for k in sorted(out,key=repr): out[k]=ids.setdefault(out[k],len(ids))
    return out
regs=list(range(1,10))
start={}
for w in(0,1):
    for r in regs: start[w,r]=r
    start[w,'mem']=0
for w in(0,1): pass
At={S:start}; todo=collections.deque([S]); seen=set(); steps=0; places=[set(),set()]
def values(R,w):
    d={k:('in',c) for (x,k),c in R.items() if x==w}; d[10]=('sp',0); return d
def parts(R):
    g=collections.defaultdict(list)
    for k,c in R.items(): g[c].append(repr(k))
    return sorted(sorted(x) for x in g.values())
def args(e,used):
    """a call is compared by the arguments that the callee can see; unset leftovers are only reported"""
    return e
weak=set()
try:
    while todo:
        P=todo.popleft(); R=At[P]; steps+=1
        ra,rb=run(0,P[0],values(R,0)),run(1,P[1],values(R,1))
        if len(ra[0])!=len(rb[0]): raise Differ(f'{P}: another number of stores and calls')
        for x,y in zip(ra[0],rb[0]):
            if x!=y:
                if x[0]=='call'==y[0] and x[1]==y[1]:
                    bad=[i+1 for i in range(5) if x[2][i]!=y[2][i]]; f=[p[0] for p,q in zip(x[3],y[3]) if p!=q]
                    raise Differ(f'{P}: call {x[1]} with another argument {bad} or frame {f} {len(x[3])} {len(y[3])}')
                raise Differ(f'{P}: another store {x} {y}'[:600])
        if ra[1]!=rb[1]: raise Differ(f'{P}: ends in another way: {ra[1]} / {rb[1]}'[:600])
        seen.add(P)
        if ra[3]:
            A={k:t for k,t in ra[2].items() if k!=10}; B={k:t for k,t in rb[2].items() if k!=10}
            if any(isinstance(t,tuple) and t[0]=='sp' for t in list(A.values())+list(B.values())):
                A={k:t for k,t in A.items() if t[0]!='sp'}; B={k:t for k,t in B.items() if t[0]!='sp'}
            for q in zip(ra[3],rb[3]):
                N=meet(At.get(q),None,A,B)
                if q not in At or parts(N)!=parts(At[q]): At[q]=N; todo.append(q)
        if steps>200000: raise Differ('does not settle')
    print(f'SAME: {len(seen)} pairs of places, {steps} steps')
except Differ as e: print('NOT SHOWN:',e); sys.exit(1)
