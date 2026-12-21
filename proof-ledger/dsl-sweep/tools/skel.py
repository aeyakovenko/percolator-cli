#!/usr/bin/env python3
"""Print a compressed skeleton of SolanaM handler bodies: line-numbered lines that call a
non-primitive helper (CPI / PDA / loop / kernel / system / token / Query.run), plus per-handler
counts of primitive checks (require / check), loads and stores.
Usage: skel.py FILE.lean name1 name2 ..."""
import sys, re
path = sys.argv[1]
L = open(path, encoding='utf-8').read().split('\n')
PRIM = re.compile(r'\b(load(U8|U16|U32|U64)|store(U8|U16|U32|U64)|AccountView\.(nextCursor|dataPtr|keyPtr|ownerPtr|dataLen|lamports|isWritable|isSigner)|SolanaM\.require|stackAlloc|pure|Pure\.pure)\b')
for name in sys.argv[2:]:
    start = None
    for i, l in enumerate(L):
        if re.match(r'^(@\[[^\]]*\]\s*)?(private\s+)?def\s+' + re.escape(name) + r'\b', l):
            start = i; break
    if start is None:
        print('MISSING', name); continue
    end = start + 1
    while end < len(L) and not re.match(r'^(@\[|def |theorem |private |/--|structure |inductive |open |namespace |end |abbrev |svm_accounts|instance )', L[end]):
        end += 1
    body = L[start:end]
    req = sum(len(re.findall(r'SolanaM\.require|\bcheck\b|require\w*\b', l)) for l in body)
    ld = sum(len(re.findall(r'\bload(U8|U16|U32|U64)\b', l)) for l in body)
    st = sum(len(re.findall(r'\bstore(U8|U16|U32|U64)\b|\.set_|copy_', l)) for l in body)
    nb = sum(1 for l in body if l.strip() and not l.strip().startswith('--'))
    print(f'### {name} {path.split("/")[-1]}:{start+1}-{end} ({nb} L) requires~{req} loads {ld} stores {st}')
    for k, l in enumerate(body[1:], start + 2):
        s = l.strip()
        if not s or s.startswith('--'):
            continue
        calls = re.findall(r"\b([a-z][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\b", s)
        interesting = [c for c in calls if re.search(r'(cpi|Cpi|invoke|Invoke|system|token|Token|Loop|loop|Pda|pda|Seeds|seeds|run|verify|Verify|transfer|Transfer|close|Close|realloc|alloc|assign|parse|unpack|scan|settle|sweep|Kernel|kernel|mulDiv|clock|Clock|Slot|find|check[A-Z]|require[A-Z]|emit|log|Nav|nav)', c) and not PRIM.match(c)]
        if interesting or re.match(r'(if|else|match|for)\b', s):
            print(f'  {k}: {s[:150]}')
