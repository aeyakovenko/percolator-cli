#!/usr/bin/env python3
"""Duplicate-declaration scan over decls.pkl (from decls.py).

Passes:
  E  exact      : full span (statement + proof/body), comments stripped, whitespace collapsed,
                  the declaration's own short name masked.  min 3 non-blank lines.
  A  alpha      : tokens; every identifier renamed to its first-occurrence index (alpha-renaming),
                  numerals -> N; min 60 tokens and 5 lines.  Catches renamed copies + offset twins.
  F  fuzzy      : 5-token shingles of the raw token stream (numerals -> N), Jaccard >= 0.45 (candidates share >= 3 rare shingles) between decls of >= 15 lines
                  (shingles seen in > 40 decls ignored).  Catches near-copies (a few lines differ).
  S  short-name : same last name component, >= 3 lines, in >= 2 different files (reported separately).
Writes clusters to OUTDIR/{exact,alpha,fuzzy,shortname}.tsv
"""
import sys, pickle, re, hashlib, collections, os, itertools, difflib

recs = pickle.load(open(sys.argv[1], 'rb'))
outdir = sys.argv[2]
os.makedirs(outdir, exist_ok=True)
IDCH = r"A-Za-z_Ͱ-ορ-Ͽἀ-῿℀-⅏"
IDREST = IDCH + r"0-9'!?₀-ₜᵢ-ᵪ⁰-ⁿ"
TOK = re.compile(rf"[{IDCH}][{IDREST}]*(?:\.[{IDCH}][{IDREST}]*)*|\d+|0x[0-9a-fA-F]+|:=|[^\s]")
KEEP = set('''theorem lemma def abbrev structure class inductive instance where with fun by have show
from let in if then else match do return for at as calc exact intro intros apply rfl simp Type Prop
forall exists true false private protected noncomputable partial example opaque using only this
omega decide constructor cases rcases obtain refine rw simp_all unfold split subst induction rintro
exact? norm_num linarith nlinarith ring aesop grind first try all_goals any_goals repeat case next
congr ext funext trivial contradiction exfalso left right use exists assumption specialize generalize
change show dsimp simpa rwa refine' injection native_decide sorry mut pure bind Nat UInt64 UInt8 UInt32
UInt16 Bool Prop Option some none List Fin'''.split())

def short(n):
    return n.rsplit('.', 1)[-1]

def toks(r):
    b = r['body']
    s = short(r['name'])
    return TOK.findall(b), s

for i, r in enumerate(recs):
    r['i'] = i
    t, s = toks(r)
    ex = ' '.join('SELF' if x == s else x for x in t)
    r['hE'] = hashlib.sha1(ex.encode()).hexdigest()
    m = {}
    al = []
    for x in t:
        if x == s:
            al.append('SELF')
        elif re.match(rf'[{IDCH}]', x) and x not in KEEP:
            if x not in m:
                m[x] = 'v%d' % len(m)
            al.append(m[x])
        elif re.match(r'\d|0x', x):
            al.append('N')
        else:
            al.append(x)
    r['ntok'] = len(al)
    r['hA'] = hashlib.sha1(' '.join(al).encode()).hexdigest()
    r['al'] = al
    r['raw'] = ['N' if re.match(r'\d|0x', x) else x for x in t]

def where(r):
    return f"{r['tree']}:{r['file']}:{r['l0']}-{r['l1']}"

def dump(name, groups, extra=None):
    rows = []
    for key, g in groups:
        g = sorted(g, key=lambda r: (r['tree'], r['file'], r['l0']))
        if not any(r['tree'] == 'perc' for r in g):
            continue   # lean-svm-internal clusters are out of scope
        home = max(g, key=lambda r: r['loc'])
        if name in ('exact', 'alpha'):
            dupl = sum(r['loc'] for r in g) - home['loc']
        else:   # near copies: count only stripped lines identical to the largest copy
            hl = [l.strip() for l in home['body'].split('\n') if l.strip()]
            dupl = 0
            for r in g:
                if r is home: continue
                rl = [l.strip() for l in r['body'].split('\n') if l.strip()]
                sm = difflib.SequenceMatcher(None, hl, rl, autojunk=False)
                dupl += sum(m.size for m in sm.get_matching_blocks())
        files = len(set((r['tree'], r['file']) for r in g))
        rows.append((dupl, len(g), files, key, g))
    rows.sort(key=lambda x: (-x[0], -x[1]))
    with open(os.path.join(outdir, name + '.tsv'), 'w') as f:
        f.write('cluster\tdup_lines\tcopies\tfiles\tkind\tname\tloc\twhere\n')
        for ci, (dupl, n, files, key, g) in enumerate(rows):
            for r in g:
                f.write(f"{name[0].upper()}{ci}\t{dupl}\t{n}\t{files}\t{r['kind']}\t{r['name']}\t{r['loc']}\t{where(r)}\n")
    return rows

# E
byE = collections.defaultdict(list)
for r in recs:
    if r['loc'] >= 3:
        byE[r['hE']].append(r)
E = dump('exact', [(k, g) for k, g in byE.items() if len(g) >= 2])
inE = set(r['i'] for _, _, _, _, g in E for r in g)
# A
byA = collections.defaultdict(list)
for r in recs:
    if r['ntok'] >= 60 and r['loc'] >= 5:
        byA[r['hA']].append(r)
A = dump('alpha', [(k, g) for k, g in byA.items() if len(g) >= 2 and len(set(x['hE'] for x in g)) >= 2])
inA = set(r['i'] for _, _, _, _, g in A for r in g)
# F
cand = [r for r in recs if r['loc'] >= 15]
sh = {}
inv = collections.defaultdict(set)
for r in cand:
    al = r['raw']
    s = set(hashlib.md5(' '.join(al[j:j + 5]).encode()).digest()[:6] for j in range(max(1, len(al) - 4)))
    sh[r['i']] = s
    for x in s:
        inv[x].add(r['i'])
common = set(k for k, v in inv.items() if len(v) > 40)
pairs = {}
for r in cand:
    cnt = collections.Counter()
    for x in sh[r['i']] - common:
        for j in inv[x]:
            if j > r['i']:
                cnt[j] += 1
    for j, c in cnt.items():
        a, b = sh[r['i']], sh[j]
        if c < 3:
            continue
        jac = len(a & b) / len(a | b)
        if jac >= 0.45 and recs[j]['hA'] != r['hA']:
            pairs[(r['i'], j)] = jac
# union-find
par = {}
def find(x):
    while par.get(x, x) != x:
        x = par[x]
    return x
for (a, b) in pairs:
    ra, rb = find(a), find(b)
    if ra != rb:
        par[ra] = rb
cl = collections.defaultdict(set)
for (a, b) in pairs:
    cl[find(a)].update((a, b))
F = dump('fuzzy', [('fz', [recs[i] for i in g]) for g in cl.values()])
with open(os.path.join(outdir, 'fuzzy-pairs.tsv'), 'w') as f:
    for (a, b), j in sorted(pairs.items(), key=lambda x: -x[1]):
        f.write(f"{j:.2f}\t{recs[a]['name']}\t{where(recs[a])}\t{recs[b]['name']}\t{where(recs[b])}\n")
# S
byS = collections.defaultdict(list)
for r in recs:
    if r['loc'] >= 3 and r['kind'] in ('def', 'abbrev', 'theorem', 'lemma', 'structure', 'inductive'):
        byS[short(r['name'])].append(r)
S = dump('shortname', [(k, g) for k, g in byS.items() if len(set((x['tree'], x['file']) for x in g)) >= 2])
for nm, rows in (('exact', E), ('alpha', A), ('fuzzy', F), ('shortname', S)):
    print(nm, 'clusters', len(rows), 'dup_lines', sum(x[0] for x in rows),
          '>=20 or >=3:', sum(1 for x in rows if x[0] >= 20 or x[1] >= 3))
