#!/usr/bin/env python3
"""Per-op hand-written vs DSL reach over program source (no proofs / Verify / Audit / Abi).

For each handler (entry decl), take the transitive closure of identifier references over the
program-source decls of its program (resolution: exact full name, then the same file, then the
same namespace, then a unique short name), and classify every reached decl:
  DSL  : its text mentions a lean-svm DSL construct (Query / Writes / Scalar / VerifiedHandler* /
         Update2 / CpiUpdate2 / RecordAction / AccountSpec / unroll_* / dsl_entry / svm_accounts unpackN)
  HAND : its signature returns `SolanaM` (raw monadic program text, hand-written)
  PURE : anything else (constants, pure helpers, structures).
LOC = non-blank lines after comment stripping (audit_surface.py rule).
Usage: opscan.py decls.pkl PROGRAM handler1 handler2 ... (handler = full decl name)
"""
import sys, pickle, re, collections

recs = pickle.load(open(sys.argv[1], 'rb'))
PROG_FILES = {
    'core': lambda f: f.startswith('Percolator/Core/') and not any(x in f for x in ('/Proofs/', '/Audit/', '/Abi/', 'Check.lean')) or f in ('Percolator/Layout.lean', 'Percolator/TypedAccounts.lean'),
    'vault': lambda f: f in ('Percolator/PercolatorVault.lean', 'Percolator/Layout.lean', 'Percolator/OracleAdapter.lean', 'Percolator/OracleAmmMatcher.lean'),
    'ins': lambda f: f in ('Percolator/InsuranceModule.lean', 'Percolator/Layout.lean'),
    'rew': lambda f: f in ('Percolator/RewardModule.lean', 'Percolator/Layout.lean'),
    'gov': lambda f: f in ('Percolator/GovernanceModule.lean', 'Percolator/Layout.lean') or f.startswith('Percolator/Governance/Impl/'),
    'inc': lambda f: f in ('Percolator/IncentivesModule.lean', 'Percolator/GovernanceModule.lean', 'Percolator/Layout.lean') or f.startswith('Percolator/Governance/Impl/'),
    'orc': lambda f: f in ('Percolator/OracleAdapter.lean', 'Percolator/EwmaOracle.lean', 'Percolator/Layout.lean'),
    'mat': lambda f: f in ('Percolator/Matcher.lean', 'Percolator/LimitMatcher.lean', 'Percolator/OracleAmmMatcher.lean', 'Percolator/OracleAdapter.lean', 'Percolator/Layout.lean') or f.startswith('Percolator/Matchers/Impl/'),
}
prog = sys.argv[2]
pf = PROG_FILES[prog]
pool = [r for r in recs if r['tree'] == 'perc' and pf(r['file']) and r['kind'] not in ('theorem', 'lemma', 'meta-tactic', 'example')]
byfull = {r['name']: r for r in pool}
byshort = collections.defaultdict(list)
for r in pool:
    byshort[r['name'].rsplit('.', 1)[-1]].append(r)
TOK = re.compile(r"[A-Za-z_][A-Za-z0-9_'!?]*(?:\.[A-Za-z_][A-Za-z0-9_'!?]*)*")
DSLRE = re.compile(r"\b(Query|Writes|Scalar|VerifiedHandler\w*|VerifiedCpi\w*|Update2|CpiUpdate2|RecordAction|AccountSpec|unroll_\w+|dsl_entry|unpack[0-9]|Query\.\w+|DeclEvent|CloseWithTombstone|VerifiedClose\w*)\b")

def ns(r):
    return r['name'].rsplit('.', 1)[0] if '.' in r['name'] else ''

def resolve(tok, src):
    parts0 = tok.split('.')
    for cut in range(len(parts0), 0, -1):   # `X.run` / `Accs.unpack`: drop trailing member names
        r = resolve1('.'.join(parts0[:cut]), src)
        if r is not None:
            return r
    return None

def resolve1(tok, src):
    if tok in byfull:
        return byfull[tok]
    parts = tok.split('.')
    cands = []
    for k in range(len(parts)):
        suf = '.'.join(parts[k:])
        sh = parts[-1]
        for r in byshort.get(sh, []):
            if r['name'].endswith('.' + suf) or r['name'] == suf:
                cands.append(r)
        if cands:
            break
    if not cands:
        return None
    if len(cands) == 1:
        return cands[0]
    same = [r for r in cands if r['file'] == src['file']]
    if same:
        return same[0]
    nsm = [r for r in cands if ns(src).startswith(ns(r))]
    return nsm[0] if nsm else cands[0]

def sig(b):
    d = 0
    for i, ch in enumerate(b):
        if ch in '([{': d += 1
        elif ch in ')]}': d -= 1
        elif d == 0 and b.startswith(':=', i): return b[:i]
        elif d == 0 and b.startswith(' where', i): return b[:i]
    return b

def classify(r):
    head = sig(r['body'])
    if re.search(r'\b(Query|Writes|Scalar|Update2|CpiUpdate2|RecordAction|VerifiedHandler\w*|VerifiedCpi\w*)\b', head):
        return 'DSL'
    if 'SolanaM' in head and not DSLRE.search(r['body']):
        return 'HAND'
    if 'SolanaM' in head:
        return 'MIX'
    if DSLRE.search(r['body']):
        return 'DSL'
    if 'SolanaM' in head:
        return 'HAND'
    return 'PURE'

def closure(root):
    seen, stack = {root['name']: root}, [root]
    while stack:
        r = stack.pop()
        for t in set(TOK.findall(r['body'])):
            x = resolve(t, r)
            if x is not None and x['name'] not in seen:
                seen[x['name']] = x
                stack.append(x)
    return seen

if sys.argv[3] == '--dead':
    roots = sys.argv[4:]
    reach = {}
    for h in roots:
        reach.update(closure(byfull[h]))
    files = set(r['file'] for r in pool if not r['file'].endswith(('Layout.lean', 'TypedAccounts.lean')))
    for r in sorted(pool, key=lambda r: (r['file'], r['l0'])):
        if r['file'] in files and r['name'] not in reach and r['kind'] in ('def', 'abbrev', 'structure', 'inductive', 'custom'):
            print(f"DEAD\t{r['loc']}\t{r['name']}\t{r['file']}:{r['l0']}-{r['l1']}\t{classify(r)}")
    sys.exit(0)
for h in sys.argv[3:]:
    if h not in byfull:
        print('MISSING', h); continue
    root = byfull[h]
    cl = closure(root)
    tot = collections.Counter()
    rows = []
    for r in sorted(cl.values(), key=lambda r: (r['file'], r['l0'])):
        c = classify(r)
        tot[c] += r['loc']
        rows.append((c, r))
    print(f"### {h}  {root['file']}:{root['l0']}-{root['l1']} ({root['loc']} L, {classify(root)})  reach HAND {tot['HAND']} MIX {tot['MIX']} DSL {tot['DSL']} PURE {tot['PURE']}")
    for c, r in rows:
        if c != 'PURE' and r is not root:
            print(f"   {c:4} {r['loc']:4} {r['name']}  {r['file']}:{r['l0']}-{r['l1']}")
