#!/usr/bin/env python3
"""Extract every top-level Lean declaration of two source trees into a TSV-ish pickle.

Reuses percolator-cli proof-ledger/audit-surface/audit_surface.py (strip_comments + column-0
command segmentation, parse_file) and re-reads the FULL span (statement + proof) of each node.
Usage: decls.py AUDIT_SURFACE_PY OUT.pkl TREE_LABEL=ROOT/SUBDIR ...
"""
import sys, os, pickle, importlib.util, re

spec = importlib.util.spec_from_file_location('asurf', sys.argv[1])
asurf = importlib.util.module_from_spec(spec); spec.loader.exec_module(asurf)
out = sys.argv[2]
recs = []
for arg in sys.argv[3:]:
    label, root = arg.split('=', 1)
    base = os.path.dirname(root.rstrip('/'))
    for dp, dn, fn in os.walk(root):
        for f in sorted(fn):
            if not f.endswith('.lean'):
                continue
            p = os.path.join(dp, f)
            rel = os.path.relpath(p, base)
            nodes, imps = [], {}
            asurf.parse_file(p, rel, label, nodes, imps)
            code = asurf.strip_comments(open(p, encoding='utf-8').read()).split('\n')
            for nd in nodes:
                if nd.kind in ('variable',):
                    continue
                span = code[nd.l0:nd.l1]
                # trim trailing blank lines
                while span and not span[-1].strip():
                    span.pop()
                body = '\n'.join(span)
                recs.append(dict(tree=label, file=rel, l0=nd.l0 + 1, l1=nd.l0 + len(span), kind=nd.kind,
                                 name=nd.name, loc=sum(1 for l in span if l.strip()), body=body,
                                 stmt_loc=nd.loc))
pickle.dump(recs, open(out, 'wb'))
print(len(recs), 'decls')
