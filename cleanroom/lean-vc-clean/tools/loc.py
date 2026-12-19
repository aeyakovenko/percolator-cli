#!/usr/bin/env python3
"""closure_loc-style count: each top-level declaration = its non-blank, non-comment lines (statement + proof,
attributes and the docstring's code lines excluded; doc/comment lines are not counted). Buckets by name.
Also: the same count width-normalised to 100 columns (a line of n chars counts ceil(n/100))."""
import re, sys, math, os
ROOT = os.path.join(os.path.dirname(__file__), '..', 'LeanVc')
START = re.compile(r'^(?:@\[[^\]]*\]\s*)?(?:private\s+|protected\s+)?(theorem|lemma|def|abbrev|instance|inductive|structure|macro|mutual|register_simp_attr|example|#guard)\b')
FILES = ['Bytes', 'Attr', 'Decl', 'Ledger', 'VC', 'Ins', 'Promise', 'Tests', 'Ablation']

PROMISE = {'POOL', 'RECPT', 'isPool', 'isRec', 'instance', 'sh', 'tot', 'Ledger', 'Keeps',
           'withdraw_keeps', 'deposit_keeps', 'Op', 'Op.h', 'Reach', 'ledger_trace'}
SHAPE = {'sum_erase', 'sum_congr', 'ledger_two', 'applyW_rd_pool', 'ledger_decl', 'LedgerVC', 'keeps_of_decl',
         'ledger_vc'}

def bucket(f, name):
    if f in ('Tests', 'Ablation'): return f.lower()
    if f == 'Ins': return 'handlers (program)'
    if name == 'request_keeps': return 'promise: request step (extra)'
    if name in PROMISE and f in ('Ledger', 'VC', 'Promise'): return 'promise'
    if name in SHAPE: return 'ledger shape (generic, once)'
    return 'generic layer'

def decls(path):
    out, cur, in_block = [], None, 0
    for raw in open(path):
        line = raw.rstrip('\n')
        s = line.strip()
        # block comments / docstrings
        if in_block:
            in_block += s.count('/-') - s.count('-/')
            continue
        if s.startswith('/-'):
            in_block = s.count('/-') - s.count('-/')
            continue
        if not s or s.startswith('--'): continue
        if s.startswith(('import ', 'namespace ', 'end ', 'open ', 'set_option ', 'variable ')) and not START.match(s):
            if s.startswith('set_option') and ' in' not in s: continue
            if not s.startswith('set_option'): continue
        m = START.match(line)
        if m and not line.startswith(' '):
            kind = m.group(1)
            nm = re.match(r'^(?:@\[[^\]]*\]\s*)?(?:\w+\s+)*?(?:theorem|def|abbrev|inductive|structure|macro|mutual|instance|example|#guard|register_simp_attr)\s*"?([\w.\']*)', line)
            name = nm.group(1) if nm and nm.group(1) else kind
            if kind == 'instance': name = 'instance'
            if kind == 'mutual': name = 'mutual'
            cur = [name, 0, 0, 0]; out.append(cur)
        elif s.startswith('set_option') and ' in' in s:
            cur = ['set_option', 0, 0, 0]; out.append(cur); 
        if cur is None: continue
        cur[1] += 1; cur[2] += max(1, math.ceil(len(line) / 100)); cur[3] = max(cur[3], len(line))
    # glue `set_option ... in` onto the next declaration
    res = []
    for d in out:
        if res and res[-1][0] == 'set_option':
            p = res.pop(); d = [d[0], d[1] + p[1], d[2] + p[2], max(d[3], p[3])]
        res.append(d)
    return res

tot = {}
rows = []
for f in FILES:
    for name, n, nw, w in decls(os.path.join(ROOT, f + '.lean')):
        if name == 'mutual': name = 'V/C/eval/evalC (mutual)'
        b = bucket(f, name)
        rows.append((b, f, name, n, nw, w))
        t = tot.setdefault(b, [0, 0, 0]); t[0] += n; t[1] += nw; t[2] = max(t[2], w)
if '-v' in sys.argv:
    for r in rows: print('%-30s %-9s %-28s %4d %4d  (max %d cols)' % r)
    print()
print('%-30s %6s %8s %8s' % ('bucket', 'lines', 'lines@100', 'max col'))
for b, (n, nw, w) in tot.items(): print('%-30s %6d %8d %8d' % (b, n, nw, w))
