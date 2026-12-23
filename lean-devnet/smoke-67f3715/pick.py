#!/usr/bin/env python3
"""pick.py <old.dis> <new.dis>: numbers of the instructions of the new file that are not in the old one (jump targets, call targets and stack slots are left out of the comparison)"""
import sys,re,difflib
def rd(f): return [l.split(' ',1) for l in open(f) if l[0].isdigit()]
def nz(s): return re.sub(r'(goto|->|call|ja|pc)\s*[-+]?\w+',r'\1',re.sub(r'r10-\d+','r10',s)).strip()
a,b=rd(sys.argv[1]),rd(sys.argv[2]); m=difflib.SequenceMatcher(None,[nz(x[1]) for x in a],[nz(x[1]) for x in b],autojunk=False)
for t,i,j,k,l in m.get_opcodes():
    if t!='equal':
        for q in range(k,l): print(b[q][0],b[q][1].strip())
