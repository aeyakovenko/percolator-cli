#!/usr/bin/env python3
"""lean-svm audit surface: today's closure (Q1) vs the minimal end-to-end statement (Q3).

Usage (read-only on the clones; snapshots are extracted by audit_surface.extract):
  nice python3 svm_surface.py --perc REPO --perc-rev 3253253 --svm REPO --svm-rev be6aa01 \
      --ledger ../ledger.tsv --replacements ../replacements.tsv --roots-min roots-minimal.tsv --out out [--loose]
Graph, LOC and resolution rules are those of ../audit-surface/audit_surface.py (imported, unmodified):
theorems contribute their STATEMENT only, defs/structures/instances their whole body.
Themes are assigned per declaration by THEME_RULES (first match on file + name).
"""
import argparse, collections, os, re, sys, types

HERE = os.path.dirname(os.path.abspath(__file__))
AS_PATH = os.path.join(HERE, '..', 'audit-surface', 'audit_surface.py')
A = types.ModuleType('audit_surface'); A.__file__ = AS_PATH
_src = open(AS_PATH).read(); exec(compile(_src, AS_PATH, 'exec'), A.__dict__)
# Lift the graph construction out of audit_surface.main() (between the parse and `# promises`).
_L = _src.split('\n')
_i0 = _L.index('    nodes, imports, files = [], {}, {}'); _i1 = _L.index('    # promises')
assert not any('args.' in l and 'args.loose' not in l for l in _L[_i0:_i1])
# Instance rule.  audit_surface adds an instance when ANY project declaration in its header is reached
# (e.g. `instance : Decidable (EmittedChecksAt fc (code : Array Insn) ..)` enters as soon as `Insn` does).
# INST_ALL=True (default here) requires ALL of them, i.e. the instance's subject is itself in the surface.
_INST_OLD = '                if nd.kw & reached and (not nd.local[1] or nd.local[1] & reached):'
assert _INST_OLD in _L[_i0:_i1]
_body = [l.replace('args.loose', 'loose') for l in _L[_i0:_i1]]
_body = [('                if (nd.kw and nd.kw <= reached if INST_ALL else nd.kw & reached) and '
          '(not nd.local[1] or nd.local[1] & reached):') if l == _INST_OLD else l for l in _body]
A.INST_ALL = True
exec('def build_graph(pdir, sdir, loose=False):\n' + '\n'.join(_body)
     + '\n    return nodes, files, byname, iclose, closure, unresolved\n', A.__dict__)

# (theme, file regex, name regex) -- first match wins (name regex is searched in the full name).
#  isa      sBPF instruction semantics, decoder, interpreters (ProgramMachine / RawSbpf / V3)
#  elf      ELF reader/writer, image binding, SHA-256 tie
#  syscall  host syscall semantics (solanaSyscallSem, SvmMeta, hashes, logging, sysvars)
#  cpi      CPI marshalling / Agave CPI model / CPI handler types
#  abi      serialized-input ABI, machine Input/Output observation, InputRep, input contracts
#  acct     account-db / chain model (Chain, World, commitTx, TxEnv, traces)
#  solanam  SolanaM monad, SvmState, runEntry, memory primitives used by programs
#  query    Query / VerifiedHandler / typed-program DSL, svm_struct, CheckedDispatch glue
#  compiler compiler IR, lowering, optimizer, regalloc, codegen, assembler, validators, certs
#  misc     Math, Types, Hygiene, generic utilities
THEME_RULES = [
    ('elf', r'SBPF/ELF\.lean|Compiler/(CertifiedImage|CertificateSHA256\w*)\.lean', r''),
    ('elf', r'', r'\.(verifyCertifiedElfBytes|elfReadLE|checkRodataTable|RodataTable|LoadedArtifact|ArtifactBinding|sha256Hex|elfRodataBase|checkElfImage|checkCertifiedImage)$'),
    ('compiler', r'SBPF/(Peephole\w*|LongBranch|AssembleBridge)\.lean', r''),
    ('compiler', r'SBPF/(ISA|RawDecoder)\.lean', r'\.(assemble\w*|encode\w*|enc[A-Z]\w*|AssembledText\w*|collectLabels\w*|pushRawInsn|disasm\w*|Disasm\w*|layout\w*|emit\w*|insnBytes|slotCount)$'),
    ('isa', r'SBPF/(ISA|RawBytes|RawDecoder|V3Decode|V3Machine|V3MachineCu|AssembleSound|RequisiteVerifier)\.lean|Compiler/ProgramMachine\.lean', r''),
    ('syscall', r'SBPF/SyscallCost\.lean|(^|/)(Keccak256|Blake3|Ed25519|Shake256|Sha256)\.lean', r''),
    ('isa', r'Compiler/(Proofs|CompileProofs|ProgramRefinement|LowerProofs)\.lean', r'MachState\.\w+$|\.(MachTrap|rodataByte|execInsn\w*|evalJmpCond|evalAlu\w*|MachState\w*|signExt\w*|findLabelIdx|mem[A-Z]\w*|readMem\w*|writeMem\w*|loadMem\w*|storeMem\w*|regRead|regWrite|setReg|getReg|alu\w*|evalBinop\w*|shift\w*|RodataMirror|lddw\w*|readLE\w*|writeLE\w*|effAddr\w*|trunc\w*|mask\w*|stepRun\w*|isStraightInsn|loadBytes|storeBytes)$'),
    ('syscall', r'Compiler/(Proofs|CompileProofs|RuntimeHostHandlers)\.lean', r'\.(solanaSyscallSem|SvmMeta\w*|SyscallSem\w*|syscall\w*|Syscall\w*|sol[A-Z_]\w*|host\w*|Host\w*|hardwareIntrinsic\w*|supportedHostSyscalls|cpi\w*|clock\w*|log\w*|memcpy\w*|memset\w*|memmove\w*|memcmp\w*|returnData\w*|sysvar\w*|createProgramAddress\w*|tryFindProgramAddress\w*|sha256\w*|keccak\w*|blake3\w*|readLogString|IRSyscallSem)$'),
    ('abi', r'Compiler/(LowerObservation|EntrypointSemantics)\.lean', r'\.(Input|Output|observeHost|InputRep|Entrypoint)(\.\w+)?$'),
    ('abi', r'Compiler/ExecutionContract\.lean', r'\.(RuntimeInputContract|serializeTx\w*|ValidSerializedInput|SerializedAccSpec|accPtr|supportedHostSyscalls|sbpfInitStackSp)(\.\w+)?$'),
    ('abi', r'Verify/CertifiedProgramAuto\.lean', r'\.(AccMemEq|machineSvmState|serializeTx\w*|CommitSlotsInAccMem)$'),
    ('acct', r'Verify/CertifiedProgramAuto\.lean', r'\.executeChain\w*$'),
    ('compiler', r'Compiler/|Verify/(CheckedProgramAuto|CertifiedProgramAuto|CertifiedProgram\w*|CheckedDispatch\w*)\.lean', r''),
    ('abi', r'(^|/)Input\.lean|Verify/(StrictInput|ExitInput|TxUnpack|InputCpiSpecs)\.lean', r''),
    ('cpi', r'(^|/)CPI\.lean|Verify/(Cpi\w*|Callee\w*|TypedCpi\w*|ChainExt|HandlerCpi\w*|LinkedCpiAuto|DepthRgCpi\w*|TokenCpiBridge|Token2022Cpi|VerifiedCpiHandler\w*|ConstructiveCpiFwd)\.lean', r''),
    ('cpi', r'(^|/)Runtime\.lean', r'(Cpi|cpi|Invoke|invoke|marshal|Marshal|callee|Callee|Agave)'),
    ('syscall', r'(^|/)Runtime\.lean', r'(sol_|Syscall|syscall|sysvar|Sysvar|Clock|clock|\.log|Log|memcpy|memset|memmove|memcmp|ReturnData|returnData|ProgramAddress|Pda|pda|Hash|hash|keccak|sha256|blake3|ed25519|curve|Curve|secp|Secp|poseidon|bigMod|altBn|StackHeight|remainingCompute)'),
    ('solanam', r'(^|/)(Runtime|RecordAction|Rodata|Types)\.lean|Verify/(Memory|MonadPres|Pure|DoStep|AccountRegion|Footprint)\.lean', r''),
    ('acct', r'Verify/(World|TxEnv|TxForward|ProgramTrace|ProgramDataExec|UpgradeAuth|MessageLayer|ExactTrace|ReceiptIndex|ReceiptPoolTrace|Tx\w*|Chain\w*|Commit\w*|AccountFunding|SplTransport|SplTokenSpecs|Token2022\w*|SignedMint|ScopedPda|CryptoPda|Spl\w*)\.lean|(^|/)Token2022\.lean', r''),
    ('query', r'Verify/(Query\w*|VerifiedHandler\w*|Typed\w*|Handler\w*|Specs|Layout|StructFrame\w*|SvmPeel|WireAuto|ForwardRules|Struct\w*)\.lean', r''),
    ('misc', r'', r''),
]
_TR = [(t, re.compile(f), re.compile(n)) for t, f, n in THEME_RULES]


def theme(nd):
    for t, f, n in _TR:
        if f.search(nd.file) and n.search(nd.name or ''):
            return t


def apply_exports(roots, byname):
    """audit_surface ignores `export NS (a b)`; alias `<current namespace>.a` -> `NS.a` (e.g. CheckedDispatch
    re-exports FullCursorReplayCertificate, which Percolator statements then name unqualified)."""
    n = 0
    for root in roots:
        for dp, _, fs in os.walk(root):
            for f in fs:
                if not f.endswith('.lean'): continue
                code = A.strip_comments(open(os.path.join(dp, f), encoding='utf-8').read())
                stack = []
                for m in re.finditer(r'^(namespace|section|end|export)\b([^\n(]*)(\([^)]*\))?', code, re.M):
                    kw, arg, par = m.group(1), m.group(2).strip(), m.group(3)
                    if kw == 'namespace': stack.append(arg)
                    elif kw == 'section': stack.append('')
                    elif kw == 'end':
                        if stack: stack.pop()
                    elif par:
                        cur = '.'.join(s for s in stack if s)
                        for nm in par[1:-1].split():
                            tgt = byname.get(f'{arg}.{nm}', [])
                            if tgt:
                                al = f'{cur}.{nm}' if cur else nm
                                byname[al] = list(dict.fromkeys(list(byname.get(al, [])) + list(tgt))); n += 1
    return n


THEMES = ['isa', 'elf', 'syscall', 'cpi', 'abi', 'acct', 'solanam', 'query', 'compiler', 'misc']


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--perc', required=True); ap.add_argument('--perc-rev', required=True)
    ap.add_argument('--svm', required=True); ap.add_argument('--svm-rev', required=True)
    ap.add_argument('--ledger'); ap.add_argument('--replacements')
    ap.add_argument('--roots-min', required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--work', default='/tmp/svm-surface-work'); ap.add_argument('--loose', action='store_true')
    ap.add_argument('--why', nargs=2, metavar=('ROOTSET', 'NAME'),
                    help='print the reference path to NAME from ROOTSET (today|min|minA)')
    ap.add_argument('--no-frontier', action='store_true')
    ap.add_argument('--probe', nargs='+', help='print the svm closure LOC (total / compiler) of each declaration')
    ap.add_argument('--inst-any', action='store_true', help="audit_surface's original instance rule (upper bound)")
    ap.add_argument('--block', nargs='+', help='what-if: drop these declarations (NAME or PREFIX.*) from every closure')
    ap.add_argument('--cut', nargs='+', metavar='SRC=DST', help='what-if: drop the reference edge SRC -> DST')
    args = ap.parse_args()
    A.INST_ALL = not args.inst_any
    pdir = os.path.join(args.work, 'perc-' + args.perc_rev); sdir = os.path.join(args.work, 'svm-' + args.svm_rev)
    if not os.path.isdir(pdir): A.extract(args.perc, args.perc_rev, ['Percolator', 'Percolator.lean'], pdir)
    if not os.path.isdir(sdir): A.extract(args.svm, args.svm_rev, ['LeanSVM', 'LeanSVM.lean'], sdir)
    nodes, files, byname, iclose, closure, unresolved = A.build_graph(pdir, sdir, args.loose)
    n_exports = apply_exports([os.path.join(pdir, 'Percolator'), os.path.join(sdir, 'LeanSVM')], byname)
    blocked = set()
    for b in args.block or ():   # aspirational what-if: cut these declarations (and only what they alone pull in)
        hits = [nd.id for nd in nodes if nd.name and (nd.name == b or (b.endswith('.*') and nd.name.startswith(b[:-1])))]
        if not hits: sys.exit(f'--block: no declaration {b}')
        blocked |= set(hits)
    for i in blocked: nodes[i].refs, nodes[i].dots = set(), set()
    for e in args.cut or ():     # what-if: drop one reference edge SRC=DST (e.g. a field default value)
        src, dst = e.split('=')
        dst_ids = set(byname.get(dst, []))
        for i in byname.get(src, []):
            closure({i}); nodes[i].refs = nodes[i].refs - dst_ids
    if blocked:
        _closure = closure
        closure = lambda seeds, parent=None: _closure(seeds, parent) - blocked
    sfx = ('-loose' if args.loose else '') + ('-instany' if args.inst_any else '')
    os.makedirs(args.out, exist_ok=True)
    thm = lambda nd: nd.kind in ('theorem', 'lemma')

    # ---- Q1 roots: (a') of lean-svm-purge/PURGE.md
    q1 = set(); q1_src = collections.Counter(); unres = collections.Counter()
    chain_ids, settled_ids, ledger_ids = set(), set(), set()   # chain = certified_*/_checked/macro; promises = rest
    for nd in nodes:
        if nd.tree != 'perc' or not thm(nd) or not nd.name: continue
        short = nd.name.split('.')[-1]
        if short.startswith('certified_') or short.endswith('_checked'):
            chain_ids.add(nd.id); q1_src['certified_*/_checked'] += 1
        elif short.endswith('_settled'):
            settled_ids.add(nd.id); q1_src['_settled'] += 1
    master = set(byname.get('Percolator.Verify.PromiseMasterIndex.master_promise_layers_inhabited', []))
    # statements of the `checked_dispatch` macro's generated theorems (certified_*_full_cursor_replay_chain_commit,
    # certified_*_unknown_opcode_rejects, dispatch_eq_of_opcode): the macro body is a leaf for audit_surface
    for nm in ('CursorReplayChainCommit', 'RejectsFrom', 'Dispatches'):
        chain_ids |= set(byname.get('LeanSVM.Verify.CheckedDispatch.' + nm, []))
    names = []
    if args.ledger:
        for l in open(args.ledger):
            if l.startswith('#') or l.startswith('name\t') or not l.strip(): continue
            names.append((l.split('\t')[0], 'ledger'))
    if args.replacements:
        for l in open(args.replacements):
            if l.startswith('#') or l.startswith('old_name\t') or not l.strip(): continue
            c = l.rstrip('\n').split('\t')
            if len(c) > 1:   # new_names = comma list of `Name@fingerprint`
                names += [(x.split('@')[0], 'replacements') for x in re.split(r'[;, ]+', c[1]) if x.startswith('Percolator.')]
    for nm, src in sorted(set(names)):
        ids = [i for i in byname.get(nm, []) if nodes[i].tree == 'perc']
        if ids: ledger_ids |= set(ids); q1_src[f'{src} resolved'] += 1
        else: unres[src] += 1
    q1 = chain_ids | settled_ids | ledger_ids | master
    # promise statements proper: ledger rows naming certified_* / *_checked* theorems are chain statements
    is_chain = lambda i: (nodes[i].name.split('.')[-1].startswith('certified_') or '_checked' in nodes[i].name.split('.')[-1])
    promise_ids = {i for i in settled_ids | ledger_ids | master if not is_chain(i)}

    # ---- Q3 roots
    rows = [l.rstrip('\n').split('\t') for l in open(args.roots_min) if l.strip() and not l.startswith('#')]
    hdr = rows[0]; rows = rows[1:]; ci = {h: i for i, h in enumerate(hdr)}
    min_ids, minA_ids, prog_ids, missing = set(), set(), set(), []
    for r in rows:
        nm, part = r[ci['name']], r[ci['part']]
        ids = byname.get(nm, [])
        if len(ids) != 1: missing.append(f'{nm}({len(ids)})')
        min_ids |= set(ids)
        if part != 'model': minA_ids |= set(ids)
        if nm.endswith('.entrypoint'): prog_ids |= set(ids)
    # plink = what an auditor reads after the restatement: promise statements (no certified_*/_checked/macro
    # chain statements) + the minimal chain statement's vocabulary; prog = the 12 entrypoints alone
    rootsets = {'today': q1, 'min': min_ids, 'minA': minA_ids, 'plink': promise_ids | min_ids, 'prog': prog_ids}
    if args.probe:
        for nm in args.probe:
            ids = byname.get(nm, [])
            c = {i for i in closure(set(ids)) if nodes[i].tree == 'svm'}
            print(f'{nm}\tdecls={len(ids)}\tself={sum(nodes[i].loc for i in ids)}\tsvm={sum(nodes[i].loc for i in c)}'
                  f'\tcompiler={sum(nodes[i].loc for i in c if theme(nodes[i]) == "compiler")}')
        return
    if args.why:
        par = {}; closure(rootsets[args.why[0]], par)
        for t in byname[args.why[1]]:
            j, path = t, []
            while j in par and len(path) < 80:
                path.append(f'{nodes[j].name} [{nodes[j].file}] <-[{par[j][1]}]-'); j = par[j][0]
            path.append(nodes[j].name); print('\n'.join(path))
        return

    def svm_part(ids): return {i for i in ids if nodes[i].tree == 'svm'}

    def by_theme(ids):
        c = collections.OrderedDict((t, [0, 0, 0]) for t in THEMES)   # def loc, stmt loc, decls
        for i in ids:
            nd = nodes[i]; e = c[theme(nd)]
            e[1 if thm(nd) else 0] += nd.loc; e[2] += 1
        return c
    out = []
    put = lambda k, v: out.append(f'{k}\t{v}')
    put('perc_rev', args.perc_rev); put('svm_rev', args.svm_rev); put('mode', 'loose' if args.loose else 'strict')
    put('instance_rule', 'any-head' if args.inst_any else 'all-heads'); put('export_aliases', n_exports)
    put('svm_nonthm_loc_total', sum(n.loc for n in nodes if n.tree == 'svm' and not thm(n)))
    put('q1_roots', len(q1)); put('q1_roots_by_source', dict(q1_src)); put('q1_ledger_names_unresolved', dict(unres)); put('plink_roots', len(rootsets['plink']))
    put('min_roots', len(min_ids)); put('min_roots_unresolved', ';'.join(missing) or '-')
    res = {}
    for key, seeds in rootsets.items():
        c = closure(seeds); s = svm_part(c); res[key] = (c, s)
        bt = by_theme(s)
        put(f'{key}_svm_loc', sum(nodes[i].loc for i in s))
        put(f'{key}_svm_def_loc', sum(nodes[i].loc for i in s if not thm(nodes[i])))
        put(f'{key}_svm_stmt_loc', sum(nodes[i].loc for i in s if thm(nodes[i])))
        put(f'{key}_svm_decls', len(s))
        put(f'{key}_perc_loc', sum(nodes[i].loc for i in c if nodes[i].tree == 'perc'))
        with open(os.path.join(args.out, f'{key}-themes{sfx}.tsv'), 'w') as f:
            f.write('theme\tdef_loc\tstmt_loc\ttotal\tdecls\ttop_files(loc)\n')
            for t, (d, st, n) in bt.items():
                fl = collections.Counter()
                for i in s:
                    if theme(nodes[i]) == t: fl[nodes[i].file.replace('LeanSVM/', '')] += nodes[i].loc
                f.write(f'{t}\t{d}\t{st}\t{d+st}\t{n}\t' + ', '.join(f'{a} {b}' for a, b in fl.most_common(6)) + '\n')
        with open(os.path.join(args.out, f'{key}-closure{sfx}.tsv'), 'w') as f:
            f.write('theme\tloc\tkind\tname\tfile:line\n')
            for i in sorted(s, key=lambda i: (-nodes[i].loc, nodes[i].name)):
                nd = nodes[i]; f.write(f'{theme(nd)}\t{nd.loc}\t{nd.kind}\t{nd.name}\t{nd.file}:{nd.l0+1}\n')
    # leak check: compiler-themed nodes in the minimal closures
    for key in ('min', 'minA', 'plink', 'prog'):
        leak = [i for i in res[key][1] if theme(nodes[i]) == 'compiler']
        put(f'{key}_compiler_leak_loc', sum(nodes[i].loc for i in leak))
        put(f'{key}_compiler_leak', ';'.join(sorted(nodes[i].name for i in leak))[:3000] or '-')
    # promise roots that still reach the compiler (they mention the chain themselves and need restating too)
    cnt = 0
    with open(os.path.join(args.out, f'promise-roots{sfx}.tsv'), 'w') as f:
        f.write('svm_loc\tcompiler_loc\troot\n')
        rows_p = []
        for i in promise_ids:
            s = svm_part(closure({i}))
            comp = sum(nodes[j].loc for j in s if theme(nodes[j]) == 'compiler')
            cnt += comp > 0
            rows_p.append((comp, sum(nodes[j].loc for j in s), nodes[i].name))
        for comp, tot, nm in sorted(rows_p, reverse=True): f.write(f'{tot}\t{comp}\t{nm}\n')
    put('promise_roots_reaching_compiler', f'{cnt}/{len(promise_ids)}')
    if not args.no_frontier:
        # today: lean-svm frontier (svm decls referenced directly from Percolator) and what each pulls in
        c_today, s_today = res['today']
        frontier = set()
        for i in c_today:
            nd = nodes[i]
            if nd.tree == 'perc':
                for r in nd.refs or ():
                    if nodes[r].tree == 'svm': frontier.add(r)
        own = {f_: svm_part(closure({f_})) for f_ in frontier}
        top = sorted(frontier, key=lambda f_: -sum(nodes[i].loc for i in own[f_]))[:40]
        with open(os.path.join(args.out, f'today-frontier{sfx}.tsv'), 'w') as f:
            f.write('own_closure_svm_loc\texclusive_svm_loc\tcompiler_loc_in_own\ttheme\tname\tfile\n')
            for f_ in top:
                rest = set()
                for g in frontier:
                    if g != f_: rest |= own[g]
                excl = own[f_] - rest
                f.write(f'{sum(nodes[i].loc for i in own[f_])}\t{sum(nodes[i].loc for i in excl)}\t'
                        f'{sum(nodes[i].loc for i in own[f_] if theme(nodes[i]) == "compiler")}\t'
                        f'{theme(nodes[f_])}\t{nodes[f_].name}\t{nodes[f_].file}\n')
        put('today_frontier_decls', len(frontier))
    open(os.path.join(args.out, f'summary{sfx}.tsv'), 'w').write('\n'.join(out) + '\n')
    print('\n'.join(out))


if __name__ == '__main__':
    main()
