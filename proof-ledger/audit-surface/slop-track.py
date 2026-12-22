#!/usr/bin/env python3
"""slop-track.py REPO REV [STATE]: the audited text only: promises (Audit: statements and definitions) and program code (Impl, Abi, top level).
Copies (same text up to names and numbers, >= 5 lines and 60 tokens), program functions outside the DSL, definitions used nowhere.
With STATE (json): prints only what is new since the last call and updates it. Without: everything."""
import subprocess,re,sys,json,collections,os
repo,rev=sys.argv[1:3]; state=sys.argv[3] if len(sys.argv)>3 else None
git=lambda *a: subprocess.run(['git','-C',repo,*a],capture_output=True,text=True,check=True).stdout
def blank(s):
    """Comments become spaces; line numbers stay."""
    o=[];d=0;i=0
    while i<len(s):
        if s.startswith('/-',i): d+=1;o.append('  ');i+=2;continue
        if d and s.startswith('-/',i): d-=1;o.append('  ');i+=2;continue
        if not d and s.startswith('--',i):
            j=s.find('\n',i); j=len(s) if j<0 else j; o.append(' '*(j-i)); i=j; continue
        o.append(s[i] if not d or s[i]=='\n' else ' '); i+=1
    return ''.join(o)
HEAD=re.compile(r'(?:@\[[^\]]*\]\s*)*((?:(?:private|protected|noncomputable|partial|scoped|local)\s+)*)(theorem|lemma|def|abbrev|structure|inductive|class|instance)\s+([^\s:({\[]+)')
WORD=re.compile(r"[A-Za-z_\u0370-\u03ff][\w'!?\u2080-\u209c\u0370-\u03ff]*")
TOK=re.compile(r"[A-Za-z_\u0370-\u03ff][\w'!?.\u2080-\u209c\u0370-\u03ff]*|\d+|:=|\S")
KEEP=set('theorem def structure inductive if then else match with do let return fun Prop Nat Int UInt64 UInt8 Bool List Option SolanaM Unit where'.split())
DSL=re.compile(r'\b(Query|Writes|Scalar|Update2|CpiUpdate2|RecordAction|VerifiedHandler\w*|VerifiedCpi\w*|Splt?TransferCall|SplTransferCall|unroll_\w+|dsl_entry)\b')
def cut(t):
    """A theorem without its proof."""
    d=0
    for i,c in enumerate(t):
        d+=(c in '([{⟨')-(c in ')]}⟩')
        if d==0 and t.startswith(':=',i): return t[:i]
    return t
files={f:blank(git('show',f'{rev}:{f}')) for f in git('ls-tree','-r','--name-only',rev,'Percolator').split() if f.endswith('.lean')}
uses=collections.Counter()
for t in files.values(): uses.update(WORD.findall(t))
copies=collections.defaultdict(list); hand={}; dead={}
for f,t in files.items():
    m=re.match(r'Percolator/(?:\w+/)?(Impl|Audit|Proofs|Abi|Verify)/',f); area=m[1] if m else 'program'
    if area in('Proofs','Verify'): continue
    ls=t.split('\n'); starts=[i for i,l in enumerate(ls) if l and not l[0].isspace() and l[0] not in ')]}|⟩']
    for a,b in zip(starts,starts[1:]+[len(ls)]):
        text='\n'.join(ls[a:b]); h=HEAD.match(text)
        if not h: continue
        thm=h[2] in('theorem','lemma'); name=h[3]; short=name.split('.')[-1]
        if thm and 'private' in h[1]: continue
        if thm: text=cut(text)
        n=sum(1 for l in text.split('\n') if l.strip()); at=f'{f[11:]}:{a+1} {name}'
        ids={}; al=[]
        for x in TOK.findall(text): al.append('N' if x[0].isdigit() else x if x in KEEP or not WORD.match(x) else ids.setdefault(x,f'i{len(ids)}'))
        if n>=5 and len(al)>=60: copies[' '.join(al)].append((at,n))
        if area!='Audit' and h[2] in('def','abbrev') and re.search(r'\bSolanaM\b',text) and not DSL.search(text): hand[f'{f[11:]} {name}']=(a+1,n)
        if not thm and h[2]!='instance' and uses[short]<=1 and '@[export' not in text and '@[extern' not in text and short not in('entrypoint','main'): dead[f'{f[11:]} {name}']=(a+1,n)
groups={'|'.join(sorted(x[0].split(':')[0]+' '+x[0].split()[-1] for x in v)):v for v in copies.values() if len(v)>1}
extra=sum(v[0][1]*(len(v)-1) for v in groups.values())
line=f'{len(groups)} groups of copies ({extra} extra lines), {len(hand)} program functions outside the DSL ({sum(n for _,n in hand.values())} lines), {len(dead)} unused definitions'
if state:
    old=json.load(open(state)) if os.path.exists(state) else None
    new=lambda now,key: [] if old is None else [k for k in now if k not in old[key]]
    out=[f'copy: {" = ".join(x[0] for x in groups[k][:4])} ({groups[k][0][1]} lines)' for k in new(groups,'groups')]
    out+=[f'outside the DSL: {k} (line {hand[k][0]}, {hand[k][1]} lines)' for k in new(hand,'hand')]
    out+=[f'unused: {k} (line {dead[k][0]}, {dead[k][1]} lines)' for k in new(dead,'dead')]
    if old is None or out or old['line']!=line: print(f'[slop] @ {rev[:8]}: {line}'+(f' (was {old["line"]})' if old and old['line']!=line else ''))
    for o in out[:12]: print('[slop]   new '+o)
    if len(out)>12: print(f'[slop]   and {len(out)-12} more')
    json.dump({'line':line,'groups':list(groups),'hand':list(hand),'dead':list(dead)},open(state,'w'))
else:
    print(line)
    for v in sorted(groups.values(),key=lambda v:-v[0][1]*(len(v)-1)): print(f'copy {v[0][1]} lines x{len(v)}: '+' = '.join(x[0] for x in v))
    for k,(a,n) in sorted(dead.items()): print(f'unused {k} line {a}, {n} lines')
