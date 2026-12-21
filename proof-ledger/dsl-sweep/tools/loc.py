#!/usr/bin/env python3
"""Locate declarations by (suffix of) name in decls.pkl. Usage: loc.py decls.pkl [--tree perc] name ...
A name may be `File.lean::name` to restrict to a file. Prints tree:file:l0-l1 (loc) kind fullname."""
import sys, pickle
recs = pickle.load(open(sys.argv[1], 'rb'))
args = sys.argv[2:]
tree = None
if args and args[0] == '--tree':
    tree = args[1]; args = args[2:]
for a in args:
    f = None
    if '::' in a:
        f, a = a.split('::', 1)
    hits = [r for r in recs if (r['name'] == a or r['name'].endswith('.' + a)) and (tree is None or r['tree'] == tree)
            and (f is None or r['file'].endswith(f))]
    if not hits:
        print(f'MISSING\t{a}')
    for r in hits:
        print(f"{r['loc']}\t{r['tree']}:{r['file']}:{r['l0']}-{r['l1']}\t{r['kind']}\t{r['name']}")
