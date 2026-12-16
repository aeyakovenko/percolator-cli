import sys, re, subprocess, difflib
sys.path.insert(0, sys.argv[1] + '/scripts')
import proof_ledger as pl
repo = '/home/ubuntu/build-tree/read-bec5e1c'
def show(rev, path):
    return subprocess.run(['git', '-C', repo, 'show', f'{rev}:{path}'], capture_output=True, text=True).stdout
D = show('c93efc3', 'Percolator/Verify/AbstractOp23SettledOracleAmmDispatch.lean')
i = D.index('macro doc:docComment "close_cor_settled_theorem"')
j = D.index('`(', i)
k = D.index(':= by', j)
body = D[j + 2:k]
args = {'name': 'dispatch_oracleAmm_close_long_mode1_settled_exists', 'md': '1', 'dir': '1',
        'pL': 'f.takerData', 'pS': 'f.lpData', 'core': '(tradeCore f.dData mCore f.takerData f.lpData)'}
new = body.replace('$doc:docComment', '')
for p, a in args.items():
    new = re.sub(r'\$' + p + r'\b', a, new)
old = pl.lookup(pl.index(sys.argv[2]), 'TypedOp23SettledCloseLongCor.dispatch_oracleAmm_close_long_mode1_settled_exists', None)[0]['stmt']
def norm(t):
    t = re.sub(r'--[^\n]*', '', t)
    t = pl._NS_RE.sub('', t)
    t = t.replace(',', ' , ')
    return [x for x in t.replace('(', ' ( ').replace(')', ' ) ').split() if x not in '()']
A, B = norm(old), norm(new)
print('EQUAL' if A == B else 'DIFF')
for t in list(difflib.unified_diff(A, B, lineterm='', n=3))[:80]: print(t)
