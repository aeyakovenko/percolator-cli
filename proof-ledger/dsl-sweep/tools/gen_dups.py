#!/usr/bin/env python3
"""Render DUPS.md families from clusters.tsv + hand-written family specs (families.py).
Usage: gen_dups.py clusters.tsv families.py > body.md"""
import sys, csv, runpy, collections
rows = list(csv.DictReader(open(sys.argv[1]), delimiter="\t"))
allrows = list(csv.DictReader(open(sys.argv[3]), delimiter="\t")) if len(sys.argv) > 3 else rows
ns = runpy.run_path(sys.argv[2])
fam = ns['FAMILIES']
NOTES = ns.get('NOTES', {})
APPX = ns.get('APPENDIX', {})
bycl = collections.OrderedDict()
for r in rows:
    bycl.setdefault(r['cluster'], []).append(r)
allby = collections.OrderedDict()
for r in allrows:
    allby.setdefault(r['cluster'], []).append(r)
used = set()
out = []
summary = []
for f in fam:
    out.append(f"### {f['id']} {f['title']}\n")
    out.append(f"- **Repo / labels:** aeyakovenko/percolator-lean · {', '.join(f.get('labels', ['dup']))}" +
               (f" · ELF: {f['elf']}" if f.get('elf') else ''))
    tot_copies, tot_ident = 0, 0
    absorbed = []
    lines = []
    ncl = 0
    for cid in f.get('clusters', []):
        if cid in APPX:
            continue
        g = bycl.get(cid) or allby.get(cid)
        if not g:
            absorbed.append(cid)
            continue
        used.add(cid)
        ncl += 1
        tot_ident += sum(int(x['identical_vs_largest']) for x in g if not x['largest'])
        tot_copies += len(g)
        dl = g[0]['dup_lines']
        mem = '; '.join(f"`{x['decl'].rsplit('.', 1)[-1]}` {x['where']} ({x['loc']} L{', largest' if x['largest'] else ', ' + x['identical_vs_largest'] + ' identical'})" for x in g)
        note = f" → {NOTES[cid]}" if NOTES.get(cid) else ''
        lines.append(f"  - `{cid}` ({g[0]['pass']}, {dl} dup lines): {mem}{note}")
    if absorbed:
        lines.append(f"  - (clusters {', '.join(absorbed)}: every copy already counted in an earlier cluster; each decl is counted once)")
    for e in f.get('extra', []):
        lines.append(f"  - {e}")
    summary.append((f['id'], f['title'], ncl, tot_copies, tot_ident, 'yes' if f.get('elf', '').startswith('program text') else 'no'))
    out.append(f"- **Copies (script cluster id, pass, copies with file:line and non-blank LOC; `identical` = stripped lines equal to the largest copy):**")
    out.extend(lines)
    out.append(f"- **Single home:** {f['home']}")
    out.append(f"- **Change:** {f['change']}")
    if f.get('delete'):
        out.append(f"- **Delete:** {f['delete']}")
    if f.get('deps'):
        out.append(f"- **Depends on:** {f['deps']}")
    if f.get('src'):
        out.append(f"- **Supersedes #264 row / review item:** {f['src']}")
    out.append('')
rest = [c for c in bycl if c not in used]
hdr = ['| draft | cluster family | script clusters | decl copies | identical lines in the non-largest copies | ELF change |', '|---|---|---|---|---|---|']
hdr += [f'| {a} | {b} | {c} | {d} | {e} | {g} |' for a, b, c, d, e, g in summary]
open(sys.argv[1].replace('.tsv', '') + '.summary.md', 'w').write('\n'.join(hdr) + '\n')
out.append('### Appendix: same skeleton, different statements (not filed)\n')
for c, why in APPX.items():
    g = bycl.get(c) or allby.get(c)
    if g:
        used.add(c)
        mem = '; '.join(f"`{x['decl'].rsplit('.', 1)[-1]}` {x['where']} ({x['loc']})" for x in g)
        out.append(f"- `{c}` ({g[0]['pass']}): {mem}. {why}")
out.append('')
rest = [c for c in bycl if c not in used]
if not rest:
    print('\n'.join(out)); sys.exit(0)
out.append('### Residual clusters (not assigned to a family above)\n')
out.append('Each is a near-copy of a proof skeleton (fuzzy pass, < 50 % identical or < 20 identical lines) or a parallel '
           'per-op proof with the same shape. They are listed for completeness and folded into the per-program '
           '"small / parallel" drafts below; most are removable only via the kits in DSL-PRIMITIVES (P-RUNKIT, P-FRAME, P-BYTES).\n')
out.append('| cluster | pass | dup lines | copies (file:line, LOC) |')
out.append('|---|---|---|---|')
for c in rest:
    g = bycl[c]
    mem = '; '.join(f"`{x['decl'].rsplit('.', 1)[-1]}` {x['where']} ({x['loc']})" for x in g)
    out.append(f"| {c} | {g[0]['pass']} | {g[0]['dup_lines']} | {mem} |")
print('\n'.join(out))
print(f"\n<!-- families {len(fam)}, clusters assigned {len(used)}, residual {len(rest)} -->", file=sys.stderr)
