"""Expand the `losing_op13_theorem` command macro for op13_clearDeadLeg_losing_constructive and compare with the old statement."""
import sys, re, subprocess, difflib
sys.path.insert(0, sys.argv[1] + '/scripts')
import proof_ledger as pl
repo = '/home/ubuntu/build-tree/read-bec5e1c'
def show(rev, path):
    return subprocess.run(['git', '-C', repo, 'show', f'{rev}:{path}'], capture_output=True, text=True).stdout
L = show('dee0aba', 'Percolator/Verify/AbstractWindDownLosingLegL.lean')
i = L.index('macro doc:docComment "losing_op13_theorem "')
j = L.index('`(', i)
d = 0; k = j + 1
while True:
    c = L[k]
    if c == '(': d += 1
    elif c == ')':
        d -= 1
        if d == 0: break
    k += 1
mac = L[j + 2:k]
M = show('dee0aba', 'Percolator/Verify/AbstractWindDownLosingLegM.lean')
a = M.index('losing_op13_theorem op13_clearDeadLeg_losing_constructive :')
b = M.index(':= by', a)
concl = M[a + len('losing_op13_theorem op13_clearDeadLeg_losing_constructive :'):b]
new = mac.replace('$doc:docComment', '').replace('$n', 'op13_clearDeadLeg_losing_constructive').replace('$ext*', '')
new = new.replace('$concl', concl)
new = new.replace(' := $prf', '')
old = pl.lookup(pl.index(sys.argv[2]), 'TypedWindDownLosingLeg.op13_clearDeadLeg_losing_constructive', None)[0]['stmt']
def norm(t):
    t = re.sub(r'--[^\n]*', '', t)
    t = pl._NS_RE.sub('', t)
    return ' '.join(t.replace('(', ' ( ').replace(')', ' ) ').split())
A, B = norm(old), norm(new)
print('MACRO tail:', mac[-120:].replace('\n', ' '))
print('EQUAL', A == B)
if A != B:
    for t in list(difflib.unified_diff(A.split(), B.split(), lineterm='', n=3))[:80]: print(t)
