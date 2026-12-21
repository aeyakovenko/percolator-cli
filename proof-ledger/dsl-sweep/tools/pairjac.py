import sys, pickle, difflib
recs = pickle.load(open(sys.argv[1], 'rb'))
names = sys.argv[2:]
sel = [r for r in recs if any(r['name'].endswith(n) for n in names)]
for r in sel:
    print(r['name'], r['file'], r['l0'], r['l1'], r['loc'])
for i in range(len(sel)):
    for j in range(i + 1, len(sel)):
        a, b = sel[i], sel[j]
        sm = difflib.SequenceMatcher(None, [l.strip() for l in a['body'].split('\n')], [l.strip() for l in b['body'].split('\n')], autojunk=False)
        same = sum(m.size for m in sm.get_matching_blocks())
        print(a['name'].rsplit('.', 1)[-1], b['name'].rsplit('.', 1)[-1], 'line ratio %.2f' % sm.ratio(), 'identical lines', same)
