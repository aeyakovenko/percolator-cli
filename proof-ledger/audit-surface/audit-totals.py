#!/usr/bin/env python3
"""audit-totals.py REPO REV: stripped lines (no blanks, no comments) per area; for Audit also without theorem proofs ("read")."""
import subprocess,re,sys,collections
repo,rev=sys.argv[1:3]
def git(*a): return subprocess.run(['git','-C',repo,*a],capture_output=True,text=True,check=True).stdout
def strip(s):
    o=[];d=0;i=0
    while i<len(s):
        if s.startswith('/-',i): d+=1;i+=2;continue
        if d and s.startswith('-/',i): d-=1;i+=2;continue
        if not d and s.startswith('--',i):
            j=s.find('\n',i); i=len(s) if j<0 else j; continue
        if not d or s[i]=='\n': o.append(s[i])
        i+=1
    return [l for l in ''.join(o).split('\n') if l.strip()]
def read(ls):
    """Lines that are not inside the proof of a public theorem, nor in a private one."""
    n=0;state=None;depth=0
    for l in ls:
        if not l[0].isspace() and l[0] not in ')]}⟩|':
            m=re.match(r'(@\[[^\]]*\]\s*)*(private |protected )*(theorem|lemma)\b',l)
            state='st' if m and 'private' not in m[0] else 'skip' if m else None; depth=0
        if state=='skip': continue
        if state is None or state=='st': n+=1
        if state=='st':
            for i,c in enumerate(l):
                depth+=(c in '([{⟨')-(c in ')]}⟩')
                if depth==0 and l.startswith(':=',i): state='skip'; break
    return n
c=collections.Counter()
for f in git('ls-tree','-r','--name-only',rev,'Percolator').split():
    if not f.endswith('.lean'): continue
    m=re.match(r'Percolator/(?:\w+/)?(Impl|Audit|Proofs|Abi)/',f); shared=f.startswith('Percolator/Audit/')
    k='verify' if f.startswith('Percolator/Verify/') else 'shared' if shared else m[1].lower() if m else 'program'
    ls=strip(git('show',f'{rev}:{f}')); c[k]+=len(ls)
    if k in('shared','audit'): c[k+'_read']+=read(ls)
print('\t'.join(str(c[k]) for k in('shared','shared_read','audit','audit_read','impl','abi','program','proofs','verify')))
