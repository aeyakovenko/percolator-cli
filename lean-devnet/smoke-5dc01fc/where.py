#!/usr/bin/env python3
"""where.py <old.so> <new.so>: changed instruction ranges, old and new (jump and call offsets masked), and how many conditional jumps lie in each new range"""
import sys,difflib,os
exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'code.py')).read().split('a,b=text')[0])
a,b=text(sys.argv[1]),text(sys.argv[2]); s=difflib.SequenceMatcher(None,a,b,autojunk=False)
ch=[list(o[1:]) for o in s.get_opcodes() if o[0]!='equal']; m=[]
for o in ch:
    if m and o[2]-m[-1][3]<60: m[-1][1],m[-1][3]=o[1],o[3]
    else: m.append(o[:])
print(len(a),'->',len(b),'instructions;',len(ch),'changed blocks in',len(m),'regions')
for o in m: print(f'  old {o[0]}-{o[1]}  new {o[2]}-{o[3]}  old->new length {o[1]-o[0]} -> {o[3]-o[2]}  cond. jumps in new', sum((q[0]&7) in(5,6) and q[0] not in (5,0x85,0x95) for q in b[o[2]:o[3]]), ' changed blocks', sum(o[2]<=c[2]<=o[3] for c in ch))
