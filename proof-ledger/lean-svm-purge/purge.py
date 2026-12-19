#!/usr/bin/env python3
"""Reachability over graph.json (+ optional ilean edges) for the lean-svm purge list."""
import json, os, re, sys, collections

SCR = os.path.dirname(os.path.abspath(__file__))
G = json.load(open(os.path.join(SCR, 'out', os.environ.get('GRAPH', 'graph.json'))))
LEDGER = sys.argv[1]
ILEAN = '/home/ubuntu/lean-svm-compiler-kits/.lake/build/lib/lean'
OUT = os.path.join(SCR, 'out')

mods = G['modules']
chunks = G['chunks']
edges = {int(k): set(v) for k, v in G['edges'].items()}
N = len(chunks)
by_file = collections.defaultdict(list)
for i, c in enumerate(chunks):
    by_file[c['file']].append(i)
for f in by_file:
    by_file[f].sort(key=lambda i: chunks[i]['line'])

def is_svm(m):
    return mods[m]['pkg'] in ('svm', 'svm-script')

def chunk_at(mod, line1):
    best = None
    for i in by_file.get(mod, []):
        if chunks[i]['line'] <= line1:
            best = i
        else:
            break
    return best

# ---------- ilean edges (exact syntactic refs, lean-svm head 6d698df build) ----------
ilean_edges = collections.defaultdict(set)
ilean_stats = collections.Counter()
decl_pos = {}  # (module, declname) -> chunk
il = {}
for dp, dn, fn in os.walk(ILEAN):
    for f in fn:
        if f.endswith('.ilean'):
            p = os.path.join(dp, f)
            d = json.load(open(p))
            il[d['module']] = d
for m, d in il.items():
    if m not in mods:
        continue
    for name, rng in d['decls'].items():
        c = chunk_at(m, rng[4] + 1)
        if c is not None:
            decl_pos[(m, name)] = c
for m, d in il.items():
    if m not in mods:
        continue
    for key, v in d['references'].items():
        k = json.loads(key)
        if 'c' not in k:
            continue
        tm, tn = k['c']['m'], k['c']['n']
        if tm not in mods:
            continue
        tgt = decl_pos.get((tm, tn))
        if tgt is None:
            # generated sub-name: strip components
            parts = tn.split('.')
            while parts and tgt is None:
                parts = parts[:-1]
                tgt = decl_pos.get((tm, '.'.join(parts)))
        for u in v['usages']:
            src = chunk_at(m, u[0] + 1)
            if src is None or tgt is None or src == tgt:
                ilean_stats['unmapped'] += 1
                continue
            ilean_edges[src].add(tgt)
miss = []
tot = 0
for s, ts in ilean_edges.items():
    for t in ts:
        tot += 1
        if t not in edges.get(s, ()):
            miss.append((s, t))
ilean_stats['edges'] = tot
ilean_stats['static_missed'] = len(miss)
USE_ILEAN = os.environ.get('NOILEAN') != '1'
if os.environ.get('EXACT') == '1':
    for i in range(N):
        if chunks[i]['file'] in il:
            edges[i] = set(ilean_edges.get(i, ()))
elif USE_ILEAN:
    for s, ts in ilean_edges.items():
        edges.setdefault(s, set()).update(ts)

# ---------- module closure ----------
def mclosure(roots):
    seen = set(); st = list(roots)
    while st:
        x = st.pop()
        if x in seen or x not in mods:
            continue
        seen.add(x); st.extend(mods[x]['imports'])
    return seen

perc_mods = [m for m in mods if mods[m]['pkg'] == 'perc']
EX_CI = ['Examples.Noop', 'Examples.Counter', 'Examples.Vault', 'Examples.HashCheck', 'Examples.Amm', 'Examples.Lending',
         'Examples.DutchAuction', 'Examples.BondingCurve', 'Examples.CompilerRegression', 'Examples.PdaReturnData',
         'Examples.Blake3Secp256k1', 'Examples.ClockReplay', 'Examples.CpiKeyResolution', 'Examples.HelperWalkReplay', 'Examples.Issue60Regression']
SCRIPTS = [m for m in mods if mods[m]['pkg'] == 'svm-script']
DIFF = [m for m in mods if is_svm(m) and re.search(r'DiffOracle', m)]
MOD_A = mclosure(perc_mods)
MOD_B = mclosure(['Main'])
MOD_C = mclosure(EX_CI + SCRIPTS + DIFF)
LIBROOT = mclosure(['LeanSVM', 'Examples', 'Main'])

# ---------- roots ----------
def names(i):
    return chunks[i]['names']

def last(n):
    return n.split('.')[-1]

ledger_names = set()
for fn in ('replacements.tsv', 'ledger.tsv'):
    for line in open(os.path.join(LEDGER, fn)):
        for t in re.findall(r'Percolator(?:\.[\w\'!?]+)+', line):
            ledger_names.add(t)
R_perc_all = {i for i in range(N) if mods[chunks[i]['file']]['pkg'] == 'perc'}
R_promise = set()
for i in R_perc_all:
    c = chunks[i]
    ns = c['names']
    if c['file'].endswith('PromiseMasterIndex') and c['kind'] not in ('baseline',):
        R_promise.add(i)
    if any(re.search(r'_(checked|settled)$', last(n)) or last(n).startswith('certified_') for n in ns) and c['kind'] in ('theorem', 'lemma'):
        R_promise.add(i)
    if any(n in ledger_names for n in ns):
        R_promise.add(i)
# (b) certify pipeline
R_b = set(by_file['Main'])
B_MODS = ['LeanSVM.Compiler.CheckedArtifact', 'LeanSVM.Compiler.CertifyDriver', 'LeanSVM.Compiler.CertifyBase',
          'LeanSVM.SBPF.ELF']
for m in B_MODS:
    R_b |= set(by_file.get(m, []))
for i in range(N):
    if is_svm(chunks[i]['file']) and any(re.match(r'certified_.*sound', last(n)) or re.match(r'certified_elf_', last(n)) for n in names(i)):
        R_b.add(i)
R_c = set()
for m in EX_CI + SCRIPTS + DIFF:
    R_c |= set(by_file.get(m, []))

def reach(roots, blocked=frozenset(), modroots=None, implicit=None):
    IMP = implicit or os.environ.get('IMPLICIT', 'closure')
    """conservative: implicit chunks in module closure of the root files are roots; baseline of any
    file with a reachable chunk is reachable."""
    rootfiles = {chunks[i]['file'] for i in roots}
    mc = mclosure(rootfiles if modroots is None else modroots)
    seen = set()
    st = [i for i in roots if i not in blocked]
    if IMP == 'closure':
        st += [i for i in range(N) if chunks[i]['implicit'] and chunks[i]['file'] in mc and i not in blocked]
    files_done = set()
    while st:
        x = st.pop()
        if x in seen:
            continue
        seen.add(x)
        f = chunks[x]['file']
        if f not in files_done:
            files_done.add(f)
            st.extend(j for j in by_file[f] if (chunks[j]['kind'] == 'baseline' or (chunks[j]['implicit'] and IMP != 'closure')) and j not in blocked)
        for y in edges.get(x, ()):
            if y not in seen and y not in blocked:
                st.append(y)
    return seen

def svm_loc(S):
    return sum(chunks[i]['loc'] for i in S if is_svm(chunks[i]['file']))

svm_files = sorted(m for m in mods if is_svm(m))
equiv_files = sorted(m for m in mods if mods[m]['pkg'] == 'equiv')
TOTAL = sum(mods[m]['loc'] for m in svm_files)
EQTOTAL = sum(mods[m]['loc'] for m in equiv_files)


# ======================= final bucketing =======================
# Main: the `build` subcommand without --certify (Driver.compileEntrypoint) and --oracle are not the
# certified chain; drop those edges out of Main only (graph elsewhere untouched).
main_ids = set(by_file['Main'])
def nm_last(i):
    return {n.split('.')[-1] for n in chunks[i]['names']}
diff_ids = {i for m in DIFF for i in by_file[m]}
uncert = {i for i in range(N) if is_svm(chunks[i]['file']) and (nm_last(i) & {'compileEntrypoint', 'formatStats'})
          and chunks[i]['file'].startswith('LeanSVM.Compiler')}
saved_main = {i: set(edges.get(i, ())) for i in main_ids}
def main_edges(mode):
    for i in main_ids:
        e = set(saved_main[i])
        if mode == 'certify':
            e -= uncert; e -= diff_ids
            if 'runOracleStdinLoop' in nm_last(i):
                e = set()
        edges[i] = e
R_b_cert = (R_b - {i for i in main_ids if 'runOracleStdinLoop' in nm_last(i)})
# stage-soundness roots: unreached theorems ABOUT live certify-path code (validators / emit / assemble / ELF);
# produced iteratively by stagecheck.py; test-suite files and witness_* theorems excluded.
STAGE_TSV = os.path.join(OUT, 'stage-soundness-unreached.tsv')
STAGE_ROOTS = set()
if os.environ.get('STAGE_ROOTS', '1') == '1' and os.path.exists(STAGE_TSV):
    want = set()
    for line in list(open(STAGE_TSV))[1:]:
        loc_, mod_, line_, name_, why_ = line.rstrip('\n').split('\t')
        if re.search(r'Regression|SelfTest|Example|Test$', mod_) or name_.split('.')[-1].startswith('witness'):
            continue
        want.add((mod_, int(line_)))
    STAGE_ROOTS = {i for i in range(N) if (chunks[i]['file'], chunks[i]['line']) in want}
    R_b_cert |= STAGE_ROOTS
    R_b |= STAGE_ROOTS

# loader-model cut (TCB): loader / ProgramData / upgrade-authority models
LOADER_FILES = {'LeanSVM.Verify.ProgramDataExec', 'LeanSVM.Verify.UpgradeAuth'}
loader_cut = {i for i in range(N) if is_svm(chunks[i]['file']) and (chunks[i]['file'] in LOADER_FILES or
              any('Loader' in n for n in chunks[i]['names']))}
SHA_FILES = {'LeanSVM.Compiler.CertificateSHA256', 'LeanSVM.Compiler.CertificateSHA256Chunks', 'LeanSVM.Compiler.CertificateSHA256Replay'}
sha_cut = {i for i in range(N) if chunks[i]['file'] in SHA_FILES}
# harness roots: code only (defs/abbrevs/structures/instances of CI programs) vs full Examples incl. proofs
R_c_code = {i for i in R_c if chunks[i]['kind'] not in ('theorem', 'lemma', 'example') or chunks[i]['file'] in DIFF
            or mods[chunks[i]['file']]['pkg'] == 'svm-script'}

def run():
    main_edges('certify')
    chain = reach(R_perc_all | R_b_cert)
    promise = reach(R_promise | R_b_cert)
    chain_noloader = reach((R_perc_all | R_b_cert) - loader_cut, blocked=frozenset(loader_cut))
    chain_nosha = reach((R_perc_all | R_b_cert) - sha_cut - loader_cut, blocked=frozenset(sha_cut | loader_cut))
    main_edges('full')
    cli = reach(R_perc_all | R_b) | chain
    harness_code = reach(R_c_code, implicit='file') - cli
    harness = (reach(R_c) | harness_code) - cli
    R_eq = {i for i in range(N) if mods[chunks[i]['file']]['pkg'] == 'equiv'}
    equiv = reach(R_eq) - cli - harness
    return dict(equiv=equiv, chain=chain, promise=promise, chain_noloader=chain_noloader, chain_nosha=chain_nosha, cli=cli,
                harness=harness, harness_code=harness_code)

S = run()
def floc(S_):
    d = collections.Counter()
    for i in S_:
        if is_svm(chunks[i]['file']):
            d[chunks[i]['file']] += chunks[i]['loc']
    return d
F = {k: floc(v) for k, v in S.items()}
MODROOT = mclosure(perc_mods + ['Main'])
NEW_AFTER_PIN = {'LeanSVM.Verify.VerifiedHandler', 'LeanSVM.Verify.VerifiedHandlerTest', 'LeanSVM.Verify.CheckedDispatchPrelude'}
AGG = {'LeanSVM', 'LeanSVM.Verify', 'Examples'}
rows = []
for m in svm_files:
    loc = mods[m]['loc']
    if m in AGG:
        b = 'AGGREGATOR'
    elif m == 'LeanSVM.Verify.HygieneCheck':
        b = 'TOOL-KEEP'  # README's named audit entry point (unbuilt)
    elif F['chain'].get(m):
        if not F['chain_noloader'].get(m):
            b = 'TCB-LOADER'
        elif not F['chain_nosha'].get(m):
            b = 'SHA-BINDING'
        else:
            b = 'KEEP'
    elif F['cli'].get(m):
        b = 'HARNESS-ORACLE' if m in DIFF else 'CLI-UNCERTIFIED'
    elif m in NEW_AFTER_PIN:
        b = 'NEW-UNPINNED'
    elif F['harness_code'].get(m):
        b = 'HARNESS-CODE'
    elif F['harness'].get(m):
        b = 'HARNESS-PROOF'
    elif F['equiv'].get(m):
        b = 'TCB-EQUIV'
    elif m in MODROOT:
        b = 'PURGE-T2'
    else:
        b = 'PURGE-T1'
    rows.append(dict(module=m, loc=loc, bucket=b, chain_loc=F['chain'].get(m, 0), promise_loc=F['promise'].get(m, 0),
                     noloader=F['chain_noloader'].get(m, 0),
                     lib=('lib' if m in LIBROOT else 'unbuilt'),
                     equiv_dead=F['equiv'].get(m, 0) if b == 'KEEP' else 0, dead_in_kept=max(0, loc - F['chain'].get(m, 0) - mods[m]['header_loc']) if b == 'KEEP' else 0))
with open(os.path.join(OUT, 'files.tsv'), 'w') as f:
    f.write('module\tloc\tbucket\treachable_loc\treachable_loc_promise_roots\treachable_loc_without_loader\tbuilt_by_lean_svm_lib\tdead_decl_loc_if_kept\tof_which_used_only_by_equiv\n')
    for r in sorted(rows, key=lambda r: (r['bucket'], -r['loc'])):
        f.write('%(module)s\t%(loc)d\t%(bucket)s\t%(chain_loc)d\t%(promise_loc)d\t%(noloader)d\t%(lib)s\t%(dead_in_kept)d\t%(equiv_dead)d\n' % r)
B = collections.defaultdict(lambda: [0, 0])
for r in rows:
    B[r['bucket']][0] += 1; B[r['bucket']][1] += r['loc']
out = dict(total=TOTAL, files=len(svm_files), equiv=(EQTOTAL, len(equiv_files)), buckets=dict(B),
           reach={k: svm_loc(v) for k, v in S.items()}, ilean=dict(ilean_stats),
           roots=dict(stage_roots=len(STAGE_ROOTS), perc_all=len(R_perc_all), promise=len(R_promise), b=len(R_b_cert), c=len(R_c)))
print(json.dumps(out, indent=1))
json.dump(dict(out=out, chain=sorted(S['chain']), noloader=sorted(S['chain_noloader'])),
          open(os.path.join(OUT, 'final-%s.json' % ('exact' if os.environ.get('EXACT') == '1' else 'cons')), 'w'))

# dead declarations inside KEEP files (decl-level purge candidates; need file edits)
keep_files = {r['module'] for r in rows if r['bucket'] == 'KEEP'}
dead = []
for i, c in enumerate(chunks):
    if c['file'] in keep_files and i not in S['chain'] and c['kind'] not in ('baseline',):
        dead.append((c['loc'], c['file'], c['line'], c['kind'], (c['names'] or ['-'])[0],
                     'equiv' if i in S['equiv'] else ('harness' if i in S['harness'] else '')))
dead.sort(key=lambda t: (-t[0], t[1], t[2]))
with open(os.path.join(OUT, 'dead-decls.tsv'), 'w') as f:
    f.write('loc\tmodule\tline\tkind\tname\talso_used_by\n')
    for t in dead:
        f.write('%d\t%s\t%d\t%s\t%s\t%s\n' % t)
kinds = collections.Counter()
for t in dead:
    kinds[t[3]] += t[0]
print('dead decls', len(dead), sum(t[0] for t in dead), dict(kinds.most_common(8)),
      'equiv-used', sum(t[0] for t in dead if t[5] == 'equiv'), 'harness-used', sum(t[0] for t in dead if t[5] == 'harness'))
