#!/usr/bin/env python3
"""codealign.py <old.so> <new.so>: compares code that has moved. Jump and call targets are carried over through the alignment; prints what still differs"""
import sys,subprocess,re,difflib
def rd(f):
    o=subprocess.run(['python3','-I','dis.py',f,'0-99999'],capture_output=True,text=True).stdout.splitlines(); return [l.split(' ',1)[1].strip() for l in o if l[:1].isdigit()]
a,b=rd(sys.argv[1]),rd(sys.argv[2])
def tgt(i,s):
    m=re.search(r'goto (\d+)',s)
    if m: return int(m[1])
    m=re.match(r'call (-?\d+)$',s)
    return i+1+int(m[1]) if m and abs(int(m[1]))<100000 else None  # larger numbers are syscalls
st=lambda s: re.sub(r'^call -?\d+$','call T',re.sub(r'goto \d+','goto T',s))
A,B=[st(x) for x in a],[st(x) for x in b]
ops=difflib.SequenceMatcher(None,A,B,autojunk=False).get_opcodes(); m={}
for t,i,j,k,l in ops:
    if t=='equal':
        for x in range(j-i): m[i+x]=k+x
bad=[(i,m[i]) for i in m if tgt(i,a[i]) is not None and m.get(tgt(i,a[i]))!=tgt(m[i],b[m[i]])]
print(len(a),len(b),'instructions; aligned',len(m),'; only in the old',len(a)-len(m),'; only in the new',len(b)-len(m),'; jumps whose target is not aligned the same way',len(bad))
for t,i,j,k,l in ops:
    if t!='equal':
        print(f'-- old {i}..{j-1}  new {k}..{l-1}')
        for x in range(max(j-i,l-k)): print(f'  {(str(i+x)+" "+a[i+x]) if x<j-i else "":44}{(str(k+x)+" "+b[k+x]) if x<l-k else ""}')
print('-- jumps'); [print(f'  {i} {a[i]:40} {k} {b[k]}') for i,k in bad]
