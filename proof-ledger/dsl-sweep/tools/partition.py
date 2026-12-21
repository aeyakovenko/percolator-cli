import sys, csv, runpy, re, collections
rows = list(csv.DictReader(open(sys.argv[1]), delimiter='\t'))
thr = set(r['cluster'] for r in csv.DictReader(open(sys.argv[3]), delimiter='\t'))
ns = runpy.run_path(sys.argv[2])
fam, extra = set(), set()
for f in ns['FAMILIES']:
    fam |= set(f.get('clusters', []))
    for e in f.get('extra', []):
        extra |= set(re.findall(r'\b([EAF]\d+)\b', e))
appx = set(ns.get('APPENDIX', {}))
allc = collections.OrderedDict()
for r in rows:
    allc.setdefault(r['cluster'], r['pass'])
part = collections.Counter()
for c, p in allc.items():
    if c in appx:
        k = 'appendix (not filed)'
    elif c in fam:
        k = 'family cluster list'
    elif c in extra:
        k = 'family, named in copy text'
    elif p in ('exact', 'alpha'):
        k = 'small-dup drafts DUP-40..49'
    else:
        k = 'sub-threshold fuzzy, not filed' if c not in thr else 'THRESHOLD UNASSIGNED'
    part[k] += 1
for k, v in part.items():
    print(f'{k}\t{v}')
print('total', sum(part.values()), 'of', len(allc))
