#!/usr/bin/env python3
"""codediff.py <old.so> <new.so>: the instructions that differ. Same length: place by place. Prints each group with its lines from both files, and what the group is made of"""
import sys,subprocess,collections
def rd(f):
    o=subprocess.run(['python3','-I','dis.py',f,'0-99999'],capture_output=True,text=True).stdout.splitlines(); return [l.split(' ',1)[1] for l in o if l[:1].isdigit()]
a,b=rd(sys.argv[1]),rd(sys.argv[2]); print(len(a),'and',len(b),'instructions')
if len(a)!=len(b): import difflib; sys.exit('different length')
d=[i for i in range(len(a)) if a[i]!=b[i]]; g=[]
for i in d:
    if g and i-g[-1][-1]<=6: g[-1].append(i)
    else: g.append([i])
print(len(d),'differ, in',len(g),'groups; same instructions in another order:',sum(collections.Counter(a[x[0]:x[-1]+1])==collections.Counter(b[x[0]:x[-1]+1]) for x in g))
for x in g:
    print(f'-- {x[0]}..{x[-1]}')
    for i in range(x[0],x[-1]+1): print(f'{i:6} {a[i]:34} {b[i]:34}{"  *" if a[i]!=b[i] else ""}')
