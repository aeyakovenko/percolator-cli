#!/usr/bin/env python3
"""Merge exact / alpha / fuzzy clusters (perc-involving) into one list with per-copy identity vs
the largest copy (difflib on stripped non-blank lines).  Keeps clusters with dup_lines >= MIN or
copies >= 3.  A decl already listed in an earlier pass (E before A before F) is not repeated.
Usage: clusters.py decls.pkl dupsdir MIN > clusters.tsv"""
import sys, pickle, difflib, csv, os
recs = pickle.load(open(sys.argv[1], 'rb'))
by = {(r['tree'], r['file'], r['l0']): r for r in recs}
d = sys.argv[2]; MIN = int(sys.argv[3])
seen = set()
out = []
for p in ('exact', 'alpha', 'fuzzy'):
    rows = list(csv.reader(open(os.path.join(d, p + '.tsv')), delimiter='\t'))[1:]
    cl = {}
    for row in rows:
        cl.setdefault(row[0], []).append(row)
    for cid, g in cl.items():
        mem = []
        for row in g:
            tree, rest = row[7].split(':', 1)
            f, span = rest.rsplit(':', 1)
            l0 = int(span.split('-')[0])
            r = by[(tree, f, l0)]
            if (r['tree'], r['file'], r['l0']) not in seen:   # each decl counted in one cluster only
                mem.append(r)
        if len(mem) < 2 or not any(r['tree'] == 'perc' for r in mem):
            continue
        seen |= set((r['tree'], r['file'], r['l0']) for r in mem)
        home = max(mem, key=lambda r: r['loc'])
        hl = [l.strip() for l in home['body'].split('\n') if l.strip()]
        rows_out, dup = [], 0
        for r in mem:
            rl = [l.strip() for l in r['body'].split('\n') if l.strip()]
            same = sum(m.size for m in difflib.SequenceMatcher(None, hl, rl, autojunk=False).get_matching_blocks())
            if r is not home:
                dup += r['loc'] if p in ('exact', 'alpha') else same
            f = ('SVM:' if r['tree'] != 'perc' else '') + r['file'].replace('Percolator/', '')
            rows_out.append([cid, p, 0, len(mem), r['name'].replace('Percolator.', ''), r['loc'], same, f'{f}:{r["l0"]}-{r["l1"]}', 'HOME' if r is home else ''])
        if not (dup >= MIN or len(mem) >= 3):
            continue
        for ro in rows_out:
            ro[2] = dup
            out.append(tuple(ro))
w = csv.writer(sys.stdout, delimiter='\t', lineterminator='\n')
w.writerow(('cluster', 'pass', 'dup_lines', 'copies', 'decl', 'loc', 'identical_vs_largest', 'where', 'largest'))
for o in out:
    w.writerow(o)
