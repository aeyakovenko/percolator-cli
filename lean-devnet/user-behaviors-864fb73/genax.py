import re, os, glob
S = '/tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/'
V = '/home/ubuntu/build-tree/864fb73/fresh-clone/Percolator/Verify/'
thms = {}  # name -> list of (module, fullname)
for f in sorted(glob.glob(V + '*.lean')):
    mod = os.path.basename(f)[:-5]
    ns = []
    for line in open(f):
        m = re.match(r'^namespace\s+(\S+)', line)
        if m:
            ns.append(m.group(1)); continue
        m = re.match(r'^end\s+(\S+)', line)
        if m and ns and ns[-1] == m.group(1):
            ns.pop(); continue
        m = re.match(r'^theorem\s+([A-Za-z_][A-Za-z0-9_.]*)', line)
        if m:
            nm = m.group(1)
            full = (ns[-1] + '.' + nm) if ns else nm
            thms.setdefault(nm.split('.')[-1], []).append((mod, full))
rep = open(S + 'proof-map.txt').read()
# cited: Module.name or bare name
cited = []
for w in set(re.findall(r'[A-Za-z_][A-Za-z0-9_]*', rep)):
    if w in thms and ('_' in w) and len(w) > 10:
        cands = thms[w]
        if len(cands) == 1:
            cited.append(cands[0])
        else:
            # disambiguate by Module.name prefix in report
            pick = [c for c in cands if (c[0] + '.' + w) in rep]
            cited.extend(pick if pick else [])
            if not pick:
                print('AMBIG', w, cands)
cited = sorted(set(cited))
mods = sorted(set(c[0] for c in cited))
with open(S + 'ProofMapAxioms.lean', 'w') as o:
    o.write('/- proof-map axiom check, percolator-lean 864fb73. Generated from proof-map.txt by genax.py.\n'
            '   Run: cd /home/ubuntu/build-tree/864fb73/percolator-lean && PATH=$HOME/.elan/bin:$PATH lake env lean <this file> -/\n')
    for m in mods:
        o.write('import Percolator.Verify.%s\n' % m)
    for m, full in cited:
        o.write('#print axioms %s\n' % full)
print(len(cited), 'theorems,', len(mods), 'modules')
