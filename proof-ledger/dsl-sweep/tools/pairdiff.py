import sys, pickle, difflib
recs = pickle.load(open(sys.argv[1], 'rb'))
a = [r for r in recs if r['name'].endswith(sys.argv[2])][0]
b = [r for r in recs if r['name'].endswith(sys.argv[3])][0]
for l in difflib.unified_diff([x.strip() for x in a['body'].split('\n') if x.strip()],
                              [x.strip() for x in b['body'].split('\n') if x.strip()], lineterm='', n=0):
    print(l[:160])
