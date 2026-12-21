#!/usr/bin/env python3
"""Per-program "small dups" drafts: every exact / alpha cluster of clusters-all.tsv that no family in
families.py names (i.e. below the >= 20 lines / >= 3 copies threshold, or not otherwise filed).
Keep rule (stated in DUPS.md): lean-svm > program source > Audit > Abi > Proofs > Verify; ties -> the largest
copy, then the lexicographically first path.  Every other copy is replaced by a reference to the kept decl.
Usage: gen_small.py clusters-all.tsv families.py > small.md"""
import sys, csv, runpy, collections, re
rows = list(csv.DictReader(open(sys.argv[1]), delimiter='\t'))
ns = runpy.run_path(sys.argv[2])
named = set()
for f in ns['FAMILIES']:
    named |= set(f.get('clusters', []))
    for e in f.get('extra', []):
        named |= set(re.findall(r'\b([EAF]\d+)\b', e))
named |= set(ns.get('APPENDIX', {}))
bycl = collections.OrderedDict()
for r in rows:
    if r['pass'] in ('exact', 'alpha') and r['cluster'] not in named:
        bycl.setdefault(r['cluster'], []).append(r)

def layer(w):
    if w.startswith('SVM:'):
        return 0
    if '/Verify/' in '/' + w:
        return 5
    if '/Proofs/' in w:
        return 4
    if '/Abi/' in w:
        return 3
    if '/Audit/' in w or 'CrossAudit' in w:
        return 2
    return 1

def prog(w):
    w = w.split(':')[0] if not w.startswith('SVM:') else w
    if w.startswith('SVM:'):
        return None
    for key, name in (('Core/', 'Core'), ('TypedAccounts', 'Core'), ('Layout', 'Core'), ('Vault/', 'Vault'),
                      ('PercolatorVault', 'Vault'), ('Insurance', 'Insurance'), ('Reward', 'Reward'),
                      ('Governance', 'Governance'), ('Incentives', 'Incentives'), ('Oracles/', 'Oracles'),
                      ('OracleAdapter', 'Oracles'), ('EwmaOracle', 'Oracles'), ('Matchers/', 'Matchers'),
                      ('Matcher.lean', 'Matchers'), ('LimitMatcher', 'Matchers'), ('OracleAmm', 'Matchers'),
                      ('AuditChecker', 'AuditChecker')):
        if key in w:
            return name
    if w.startswith('Verify/'):
        return 'Verify'
    return 'other'

buckets = collections.OrderedDict()
for cid, g in bycl.items():
    progs = set(p for p in (prog(x['where']) for x in g) if p and p != 'Verify')
    b = progs.pop() if len(progs) == 1 else ('Verify (cross-program)' if not progs else 'cross-program')
    buckets.setdefault(b, []).append((cid, g))

order = ['Core', 'Vault', 'Insurance', 'Reward', 'Governance', 'Incentives', 'Oracles', 'Matchers',
         'AuditChecker', 'Verify (cross-program)', 'cross-program', 'other']
out, n = [], 40
summary = []
for b in sorted(buckets, key=lambda k: order.index(k) if k in order else 99):
    items = buckets[b]
    lines = sum(int(g[0]['dup_lines']) for _, g in items)
    did = f'DUP-{n}'
    n += 1
    summary.append((did, b, len(items), lines))
    out.append(f'### {did} {b}: {len(items)} small duplicate clusters (exact / alpha, < 20 lines and < 3 copies, or not otherwise filed)\n')
    out.append('- **Repo / labels:** aeyakovenko/percolator-lean · dup')
    out.append('- **Rule:** keep the copy in the lowest layer (lean-svm > program > Audit > Abi > Proofs > Verify; tie → largest, then first path); replace each other copy by a reference to it (import its file) and delete the copy.')
    out.append('- **Spots (cluster: keep → replace):**')
    for cid, g in items:
        keep = sorted(g, key=lambda x: (layer(x['where']), -int(x['loc']), x['where']))[0]
        rep = [x for x in g if x is not keep]
        k = f"`{keep['decl'].rsplit('.', 1)[-1]}` {keep['where']}"
        r = '; '.join(f"`{x['decl'].rsplit('.', 1)[-1]}` {x['where']} ({x['loc']} L)" for x in rep)
        out.append(f"  - `{cid}` ({g[0]['pass']}, {g[0]['dup_lines']} L): keep {k} → replace {r}")
    out.append('')
hdr = ['| draft | scope | clusters | duplicated lines |', '|---|---|---|---|']
hdr += [f'| {a} | {b} | {c} | {d} |' for a, b, c, d in summary]
print('\n'.join(hdr) + '\n\n' + '\n'.join(out))
