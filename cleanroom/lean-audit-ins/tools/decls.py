#!/usr/bin/env python3
"""per-declaration code lines (non-blank, non-comment) of one Lean file, largest first"""
import re, sys
START = re.compile(r'^(?:@\[[^\]]*\]\s*)?(?:noncomputable\s+)?(theorem|def|abbrev|instance|inductive|structure|macro|mutual|example)\b\s*([\w.\']*)')
rows, cur, depth = [], None, 0
for line in open(sys.argv[1]):
    s = line.strip()
    if depth:
        depth += s.count('/-') - s.count('-/'); continue
    if s.startswith('/-'):
        depth = s.count('/-') - s.count('-/'); continue
    if not s or s.startswith('--') or s.startswith(('import', 'namespace', 'end ', 'open ')): continue
    m = START.match(line)
    if m: cur = [m.group(2) or m.group(1), 0]; rows.append(cur)
    if cur: cur[1] += 1
for n, c in sorted(rows, key=lambda r: -r[1])[:int(sys.argv[2]) if len(sys.argv) > 2 else 99]: print(f'{c:4d}  {n}')
print('total', sum(r[1] for r in rows))
