import sys, csv, runpy, re, collections
rows = list(csv.DictReader(open(sys.argv[1]), delimiter='\t'))
raw = {}
for t in ('exact', 'alpha', 'fuzzy'):
    for r in csv.reader(open(f"{sys.argv[3]}/{t}.tsv"), delimiter='\t'):
        if r[0] != 'cluster':
            raw.setdefault(r[0], set()).add(r[5].rsplit('.', 1)[-1])
by = collections.defaultdict(set)
for r in rows:
    by[r['cluster']].add(r['decl'].rsplit('.', 1)[-1])
ns = runpy.run_path(sys.argv[2])
for f in ns['FAMILIES']:
    for e in f.get('extra', []):
        for cid in set(re.findall(r'\b([EAFS]\d+)\b', e)):
            names = set(re.findall(r'`([A-Za-z0-9_\'.{},]+)`', e))
            flat = set()
            for n in names:
                flat |= set(re.split(r'[.{},]', n))
            mem = by.get(cid) or set()
            rawm = raw.get(cid, set())
            ok_raw = bool(rawm & flat) or any(any(x in n for n in flat) for x in rawm)
            status = 'in-all' if mem else 'absorbed-or-subthreshold'
            if not ok_raw:
                print(f"{f['id']} {cid}: MISMATCH raw members {sorted(rawm)[:4]} vs names in extra {sorted(flat)[:6]}")
            elif not mem:
                print(f"{f['id']} {cid}: {status} (raw members {sorted(rawm)[:3]})")
