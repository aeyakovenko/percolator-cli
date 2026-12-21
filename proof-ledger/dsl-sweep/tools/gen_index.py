import sys, re
idx_p, dups_p = sys.argv[1:3]
idx = open(idx_p).read()
d = open(dups_p).read()
secs = re.split(r'^### ', d, flags=re.M)[1:]
rows = []
n = 25
for sec in secs:
    head = sec.split('\n', 1)[0]
    if not head.startswith('DUP-'):
        continue
    did, title = head.split(' ', 1)
    dep = re.search(r'\*\*Depends on:\*\*([^\n]*)', sec)
    labels = '`dup`' + (', `depends: lean-svm`' if dep and re.search(r'L-[A-Z]|#128|lean-svm', dep.group(1)) else '')
    rows.append(f'| {n} | {did} | aeyakovenko/percolator-lean | `[dup] {title}` | {labels} |')
    n += 1
lines = idx.split('\n')
keep = [l for l in lines if not re.match(r'^\| \d+ \| DUP-', l)]
i = max(k for k, l in enumerate(keep) if re.match(r'^\| \d+ \| N-', l))
out = keep[:i + 1] + rows + keep[i + 1:]
s = '\n'.join(out)
s = re.sub(r'Counts: .*', f'Counts: 15 lean-svm `dsl-primitive`, 9 percolator-lean `not-on-dsl` (8 programs + the pin bump), {len(rows)} percolator-lean `dup` (31 families + 10 per-program small-dup drafts); {15 + 9 + len(rows)} drafts.', s)
open(idx_p, 'w').write(s)
print(len(rows))
