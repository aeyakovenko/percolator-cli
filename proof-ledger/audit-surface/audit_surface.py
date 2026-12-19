#!/usr/bin/env python3
"""Static audit-surface approximation for percolator-lean promises (proof bodies excluded).

Usage (read-only on the clones; extracts with `git archive`):
  nice python3 audit_surface.py --perc REPO --perc-rev REV --svm REPO --svm-rev REV \
      --promises promises-insurance.tsv --out OUTDIR [--work SCRATCH]

Model.  Every top-level Lean command is a node.  Edges are identifier references:
  * theorem/lemma  -> identifiers in its STATEMENT only (text up to the first depth-0 `:=`, or a
                      column-0 `|` / `where`), plus the `variable` commands of its enclosing scopes
                      and any `local notation` tokens it uses;
  * def/abbrev/structure/inductive/class/instance/opaque/custom command -> identifiers in the whole span;
  * a custom command (`svm_struct`, `view_write`, `checked_dispatch`, ...) -> the syntax/macro/elab
    commands that define its keyword (the generator must be read to know what it declares).
Resolution: Lean-style candidates (enclosing namespaces, `open`ed namespaces, root), longest dotted
prefix wins, restricted to the referencing file's transitive import closure.  `x.f` on a local `x`
and `.ctor` become deferred field tokens, resolved to `T.f` only for types `T` already in the
closure (strict).  `--loose` additionally resolves every unresolved token by short-name suffix.
Instances are added when their header mentions a reached declaration.
LOC = non-blank lines after stripping `--` and nested `/- -/` comments (doc comments included).
"""
import argparse, collections, os, re, subprocess, sys, tarfile, io

MODS = r'(?:(?:private|protected|noncomputable|partial|unsafe|nonrec|scoped|local)\s+)*'
ATTR = r'(?:@\[[^\]]*\]\s*)*'
DECL_KW = ('theorem', 'lemma', 'def', 'abbrev', 'structure', 'class', 'inductive', 'instance',
           'opaque', 'axiom', 'example')
META_KW = ('notation', 'infix', 'infixl', 'infixr', 'prefix', 'postfix', 'macro', 'syntax', 'elab',
           'macro_rules', 'elab_rules', 'declare_syntax_cat')
CONT_KW = ('termination_by', 'decreasing_by', 'deriving', 'where', 'with', '|', ')', ']', '}', '⟩',
           ':=', '·', 'fun', 'mutual_end_')
IDCH = r"A-Za-z_Ͱ-ορ-Ͽἀ-῿℀-⅏\U0001d400-\U0001d7ff"
IDREST = IDCH + r"0-9'!?₀-ₜᵢ-ᵪ⁰-ⁿ"
IDENT = rf"(?:[{IDCH}][{IDREST}]*|«[^»]+»)"
TOKEN_RE = re.compile(rf"(?<![{IDREST}.])(\.?{IDENT}(?:\.{IDENT})*)")
LEAN_KW = set('''theorem lemma def abbrev structure class inductive instance where with fun by have show
from let in if then else match do return for at as open namespace section end variable universe
import mut calc exact intro intros apply rfl simp Type Prop Sort forall exists true false deriving
extends private protected noncomputable partial unsafe example opaque axiom using only this
termination_by decreasing_by nomatch nofun try all_goals any_goals sorry'''.split())


def strip_comments(text):
    """Blank out comments and string contents, keep newlines.  Returns (code, strings_kept)."""
    out, i, n, depth = [], 0, len(text), 0
    while i < n:
        c = text[i]
        if depth:
            if text.startswith('/-', i): depth += 1; out.append('  '); i += 2; continue
            if text.startswith('-/', i): depth -= 1; out.append('  '); i += 2; continue
            out.append('\n' if c == '\n' else ' '); i += 1; continue
        if text.startswith('/-', i): depth = 1; out.append('  '); i += 2; continue
        if text.startswith('--', i):
            j = text.find('\n', i); j = n if j < 0 else j
            out.append(' ' * (j - i)); i = j; continue
        if c == '"':
            j = i + 1
            while j < n and text[j] != '"':
                j += 2 if text[j] == '\\' else 1
            out.append(text[i:j + 1]); i = j + 1; continue
        if c == "'" and i + 2 < n and text[i + 2] == "'" and text[i+1] != "'":
            out.append("' '"); i += 3; continue
        out.append(c); i += 1
    return ''.join(out)


def nonblank(lines):
    return sum(1 for l in lines if l.strip())


class Node:
    __slots__ = ('id', 'kind', 'name', 'file', 'l0', 'l1', 'text', 'stmt_l1', 'ns', 'opens', 'vars',
                 'tree', 'refs', 'dots', 'kw', 'aliases', 'loc', 'local')

    def __init__(self, **kw):
        for k in self.__slots__:
            setattr(self, k, kw.get(k))


def head_kw(line):
    m = re.match(ATTR + MODS + r'([A-Za-z_#][A-Za-z_0-9#!]*|[|)\]}⟩·]|:=)', line)
    return m.group(1) if m else None


def parse_file(path, rel, tree, nodes, file_imports):
    raw = open(path, encoding='utf-8').read()
    code = strip_comments(raw)
    L = code.split('\n')
    file_imports[rel] = re.findall(r'^import\s+(\S+)', code, re.M)
    # segment into column-0 commands
    starts = []
    pending_attr = None
    for i, l in enumerate(L):
        if not l.strip():
            continue
        if l[0].isspace():
            ls = l.lstrip()
            k = head_kw(ls)
            if not (k in DECL_KW + ('namespace', 'section', 'variable')
                    or (k == 'end' and re.match(r'^end(\s+[\w.]+)?\s*$', ls))):
                continue
            l = ls
        k = head_kw(l)
        if k in CONT_KW or k is None:
            continue
        if re.match(r'^@\[[^\]]*\]\s*$', l):
            if pending_attr is None: pending_attr = i
            continue
        starts.append(pending_attr if pending_attr is not None else i); pending_attr = None
    starts.append(len(L))
    scopes = [{'ns': '', 'opens': [], 'vars': [], 'kind': 'file'}]
    once_opens = []
    for a, b in zip(starts, starts[1:]):
        txt = '\n'.join(L[a:b])
        first = txt.lstrip()
        k = head_kw(re.sub(r'^@\[[^\]]*\]\s*', '', first, flags=re.S))
        ns = scopes[-1]['ns']
        opens = list(dict.fromkeys([o for s in scopes for o in s['opens']] + once_opens))
        vars_ = [v for s in scopes for v in s['vars']]
        if k != 'open': once_opens = []
        if k == 'namespace':
            nm = first.split()[1]
            scopes.append({'ns': (ns + '.' + nm) if ns else nm, 'opens': [], 'vars': [], 'kind': 'ns'})
            continue
        if k in ('section', 'mutual', 'noncomputable') and (k != 'noncomputable' or 'section' in first.split()[:2]):
            scopes.append({'ns': ns, 'opens': [], 'vars': [], 'kind': 'sec'})
            continue
        if k == 'end':
            if len(scopes) > 1: scopes.pop()
            continue
        if k in ('open', 'export'):
            body = re.sub(r'^\s*(open|export)\s+', '', first)
            body = re.sub(r'\([^)]*\)', ' ', body)
            body = re.sub(r'\bhiding\b.*', ' ', body)
            is_in = bool(re.search(r'\bin\s*$', body.strip()) or re.search(r'\bin\s*\n', body))
            names = [t for t in re.findall(r'[A-Za-z_][\w.]*', body) if t not in ('in', 'renaming', 'hiding', 'scoped')]
            res = []
            nsp = ns.split('.') if ns else []
            base_opens = [o for o in opens if '.' not in o or o.count('.') <= 2][:40]
            for t in names:  # opens resolve relative to enclosing namespaces and earlier opens too
                res.append(t)
                res.extend('.'.join(nsp[:i]) + '.' + t for i in range(len(nsp), 0, -1))
                res.extend(o + '.' + t for o in base_opens if not o.endswith('.' + t))
            if is_in:
                once_opens = res
            else:
                scopes[-1]['opens'].extend(res)
            continue
        if k == 'variable':
            nid = len(nodes)
            nodes.append(Node(id=nid, kind='variable', name=f'variable@{rel}:{a+1}', file=rel, l0=a, l1=b,
                              text=txt, stmt_l1=b, ns=ns, opens=opens, vars=[], tree=tree, aliases=[], kw=None))
            nodes[-1].loc = nonblank(L[a:b])
            scopes[-1]['vars'].append(nid)
            continue
        if k in ('import', 'set_option', 'universe', 'attribute', 'include', 'omit', 'initialize',
                 'run_cmd', 'deriving') or (k or '').startswith('#'):
            continue
        kind = k
        name, aliases, kwdef = None, [], None
        m = re.match(ATTR + MODS + r'(\w+)\s+(' + IDENT + r'(?:\.' + IDENT + r')*)?', first, re.S)
        if k in DECL_KW:
            name = m.group(2) if m and m.group(2) and m.group(2) not in LEAN_KW else None
            if k == 'instance' and (name is None or re.match(r'\s*instance\s*(\(priority[^)]*\)\s*)?[:(\[{]', re.sub(r'^@\[[^\]]*\]\s*', '', first))):
                name = None
            if k == 'example': name = None
        elif k in META_KW:
            kws = re.findall(r'"([^"\s]+)\s*"', txt) + re.findall(r'`\(\s*(?:\w+\|\s*)?([a-z_][\w]*)', txt)
            kwdef = set(v for w in kws if re.match(r'^[A-Za-z_][\w]*[%!?]?$', w) for v in (w, w.rstrip('%!?')))
            mm = re.search(r'\(name\s*:=\s*(\w+)\)', txt)
            name = mm.group(1) if mm else None
            if k in ('notation', 'infix', 'infixl', 'infixr', 'prefix', 'postfix'):
                kind = 'notation'
            elif re.search(r':\s*(tactic|conv)\b|`\((tactic|conv)\s*\|', txt) or re.search(r'\bTactic\b', first.split('\n')[0]):
                kind = 'meta-tactic'   # tactic syntax never occurs in a statement or def body we count
                kwdef = set()
            else:
                kind = 'meta'
        else:
            kind = 'custom'
            kwdef = None
            idents = re.findall(IDENT, first)
            if len(idents) >= 2:
                name = idents[1]
            for kw2 in ('cursor_replay', 'as'):
                for mm in re.finditer(r'\b' + kw2 + r'\s+(' + IDENT + ')', txt):
                    aliases.append(mm.group(1))
        # statement end for theorems
        stmt_l1 = b
        if kind in ('theorem', 'lemma'):
            depth, pos, cut, lets = 0, 0, None, 0
            s = txt
            j = 0
            while j < len(s):
                ch = s[j]
                if ch in '([{⟨': depth += 1
                elif ch in ')]}⟩': depth = max(0, depth - 1)
                elif depth == 0 and re.match(r'(?<![\w.])(let|have)\b', s[j:j+5]) and (j == 0 or not (s[j-1].isalnum() or s[j-1] in "_.'")):
                    lets += 1
                elif depth == 0 and s.startswith(':=', j):
                    if lets: lets -= 1
                    else: cut = j; break
                elif depth == 0 and ch == '\n' and j + 1 < len(s) and (s[j+1] == '|' or s.startswith('where', j+1)):
                    cut = j; break
                j += 1
            if cut is not None:
                txt = s[:cut]
                stmt_l1 = a + txt.count('\n') + 1
        full = None
        if name:
            nm = name[6:] if name.startswith('_root_.') else name
            full = nm if name.startswith('_root_.') or not ns else ns + '.' + nm
        # structure fields / inductive ctors / svm_struct fields become aliases
        if kind in ('structure', 'class', 'inductive', 'custom') and full:
            for l in txt.split('\n')[1:]:
                mm = re.match(r'^\s+\|?\s*(' + IDENT + r')\s*(?::|\(|\{|$)', l)
                if mm and mm.group(1) not in LEAN_KW: aliases.append(mm.group(1))
                for mm in re.finditer(r'\((' + IDENT + r'(?:\s+' + IDENT + r')*)\s*:', l):
                    if kind != 'inductive': aliases.extend(mm.group(1).split())
            aliases.append('mk')
        nid = len(nodes)
        nodes.append(Node(id=nid, kind=kind, name=full or f'{kind}@{rel}:{a+1}', file=rel, l0=a, l1=b,
                          text=txt, stmt_l1=stmt_l1, ns=ns, opens=opens, vars=vars_, tree=tree,
                          aliases=aliases,
                          kw=kwdef))
        nodes[-1].loc = nonblank(L[a:stmt_l1 if kind in ('theorem', 'lemma') else b])


def extract(repo, rev, sub, dest):
    os.makedirs(dest, exist_ok=True)
    data = subprocess.run(['git', '-C', repo, 'archive', rev] + sub, check=True, capture_output=True).stdout
    tf = tarfile.open(fileobj=io.BytesIO(data))
    tf.extractall(dest, filter="data") if hasattr(tarfile, "data_filter") else tf.extractall(dest)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--perc', required=True); ap.add_argument('--perc-rev', required=True)
    ap.add_argument('--svm', required=True); ap.add_argument('--svm-rev', required=True)
    ap.add_argument('--promises', required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--work', default='/tmp/audit-surface-work')
    ap.add_argument('--loose', action='store_true')
    ap.add_argument('--dump', help='print the closure of one declaration name and exit')
    ap.add_argument('--why', help='with --dump: print the reference path to this declaration')
    args = ap.parse_args()
    pdir = os.path.join(args.work, 'perc-' + args.perc_rev); sdir = os.path.join(args.work, 'svm-' + args.svm_rev)
    if not os.path.isdir(pdir): extract(args.perc, args.perc_rev, ['Percolator', 'Percolator.lean'], pdir)
    if not os.path.isdir(sdir): extract(args.svm, args.svm_rev, ['LeanSVM', 'LeanSVM.lean'], sdir)
    nodes, imports, files = [], {}, {}
    for tree, root, top in (('perc', pdir, 'Percolator'), ('svm', sdir, 'LeanSVM')):
        for dp, _, fs in os.walk(os.path.join(root, top)):
            for f in sorted(fs):
                if f.endswith('.lean'):
                    p = os.path.join(dp, f); rel = os.path.relpath(p, root)
                    files[rel] = tree; parse_file(p, rel, tree, nodes, imports)
    # import closure
    mod2file = {r[:-5].replace('/', '.'): r for r in files}
    clos = {}
    def iclose(f):
        if f in clos: return clos[f]
        clos[f] = {f}; acc = {f}; stack = [f]
        while stack:
            g = stack.pop()
            for m in imports.get(g, []):
                h = mod2file.get(m)
                if h and h not in acc: acc.add(h); stack.append(h)
        clos[f] = acc; return acc
    byname = collections.defaultdict(list)
    bylast = collections.defaultdict(list)
    keyword = collections.defaultdict(list)
    for nd in nodes:
        if nd.kind == 'variable': continue
        byname[nd.name].append(nd.id); bylast[nd.name.split('.')[-1]].append(nd.id)
        for al in nd.aliases or []:
            fa = nd.name + '.' + al
            byname[fa].append(nd.id); bylast[al].append(nd.id)
        if nd.kind == 'notation':
            for w in nd.kw or []: keyword[w].append(nd.id)
        if nd.kind == 'meta':
            for w in nd.kw or []: keyword[w].append(nd.id)
    unresolved = collections.Counter()
    # elaborators attached by attribute (`@[command_elab stx]`, `@[macro stx]`, `@[term_elab stx]`) are
    # read together with their syntax declaration
    elab_of = collections.defaultdict(list)
    for nd in nodes:
        for mm in re.finditer(r'@\[[^\]]*\b(?:command_elab|term_elab|macro)\s+([\w.]+)', nd.text or ''):
            elab_of[mm.group(1).split('.')[-1]].append(nd.id)
    for nd in nodes:
        if nd.kind == 'meta' and nd.name and not nd.name.startswith('meta@'):
            short = nd.name.split('.')[-1]
            for w in list(nd.kw or []):
                for e in elab_of.get(short, []): keyword[w].append(e)
    nsset = set()
    for nd in nodes:
        ps = nd.name.split('.')
        for i in range(1, len(ps)): nsset.add('.'.join(ps[:i]))
    ocache = {}
    for nd in nodes:
        key = tuple(nd.opens or ())
        if key not in ocache:
            seen, lst = set(), []
            for o in key:
                if o in nsset and o not in seen: seen.add(o); lst.append(o)
            ocache[key] = lst
        nd.opens = ocache[key]
    instances = [nd for nd in nodes if nd.kind == 'instance']

    vn_cache = {}
    def var_names(v):
        if v.id not in vn_cache:
            names = set()
            for grp in re.findall(r'[({]\s*([^:(){}\[\]]+?)\s*:', v.text):
                names.update(re.findall(IDENT, grp))
            vn_cache[v.id] = names
        return vn_cache[v.id]

    private_ids = {nd.id for nd in nodes if nd.text and re.match(ATTR + r'(?:(?:noncomputable|protected|partial|unsafe|nonrec)\s+)*private\s', nd.text.lstrip())}
    META_RE = re.compile(r'@\[[^\]]*\b(command_elab|term_elab|macro|tactic)\b|:\s*(CommandElab|TermElab|Macro|Tactic|TacticM|CommandElabM|TermElabM|MetaM|MacroM|CoreM)\b')

    def resolve_node(nd):
        if nd.refs is not None: return
        if nd.kind in ('meta', 'meta-tactic') or (nd.kind == 'def' and META_RE.search(nd.text[:400])):
            # meta code (elaborators, macros) is read as a leaf: what it generates is what the
            # auditor must understand, but its own Lean.Elab helpers are not part of the semantics
            nd.refs, nd.dots = set(), set()
            return
        vis = iclose(nd.file)
        refs, dots = set(), set()
        prefixes = []
        parts = nd.ns.split('.') if nd.ns else []
        for i in range(len(parts), 0, -1): prefixes.append('.'.join(parts[:i]))
        if nd.name and '.' in nd.name and not nd.name.startswith(nd.kind + '@'):
            dn = nd.name.rsplit('.', 1)[0]
            if dn not in prefixes: prefixes.insert(0, dn)
        prefixes += [''] + list(nd.opens)
        body = nd.text
        toks = TOKEN_RE.findall(body)
        head = re.sub(r'^@\[[^\]]*\]\s*', '', body.lstrip())
        if nd.kind == 'custom':
            w = head.split()[0] if head.split() else ''
            for t in keyword.get(w, []):
                if nodes[t].file in vis: refs.add(t)
        for tok in toks:
            if tok.startswith('.'):
                dots.add(tok[1:].split('.')[0]); continue
            if tok in LEAN_KW: continue
            ps = tok.split('.')
            hit = None
            for k in range(len(ps), 0, -1):
                cand = '.'.join(ps[:k])
                for pre in prefixes:
                    fn = pre + '.' + cand if pre else cand
                    ids = [i for i in byname.get(fn, ()) if nodes[i].file in vis and i != nd.id
                           and (nodes[i].file == nd.file or i not in private_ids)]
                    if ids: hit = (ids, k); break
                if hit: break
            if hit:
                refs.update(hit[0])
                if hit[1] < len(ps): dots.update(ps[hit[1]:hit[1] + 1])
                continue
            # local notation / keyword token
            kws = [i for i in keyword.get(tok, ()) if nodes[i].file in vis
                   and (nodes[i].file == nd.file or not nodes[i].text.lstrip().startswith('local'))]
            if kws: refs.update(kws); continue
            if len(ps) > 1: dots.add(ps[1])
            elif args.loose:
                ids = [i for i in bylast.get(tok, ()) if nodes[i].file in vis]
                refs.update(ids)
            unresolved[ps[0]] += 1
        # a `variable` binder enters a declaration only if the declaration mentions one of its names
        tokset = {t.split('.')[0] for t in toks}
        for v in nd.vars or []:
            if var_names(nodes[v]) & tokset: refs.add(v)
        nd.refs, nd.dots = refs, dots

    # instance header = resolved declarations mentioned before `:=`/`where`, minus the class itself
    for nd in instances:
        hdr = re.split(r':=|\bwhere\b', nd.text)[0]
        tmp = Node(id=-1, kind='instance-hdr', name=nd.name, file=nd.file, text=hdr, ns=nd.ns,
                   opens=nd.opens, vars=[], tree=nd.tree)
        resolve_node(tmp)
        depth, cut = 0, -1
        for j, ch in enumerate(hdr):
            if ch in '([{⟨': depth += 1
            elif ch in ')]}⟩': depth = max(0, depth - 1)
            elif ch == ':' and depth == 0: cut = j; break
        rhs = hdr[cut + 1:]
        cls = TOKEN_RE.findall(rhs)
        cls_tmp = Node(id=-1, kind='instance-hdr', name=nd.name, file=nd.file, text=cls[0] if cls else '',
                       ns=nd.ns, opens=nd.opens, vars=[], tree=nd.tree)
        resolve_node(cls_tmp)
        nd.kw = {i for i in tmp.refs if nodes[i].kind in ('structure', 'inductive', 'abbrev', 'def', 'custom', 'class')} - cls_tmp.refs
        nd.local = (nd.text.lstrip().startswith('local'), set(cls_tmp.refs))   # (local?, class if project-defined (empty for Lean-core classes)

    def closure(seed_ids, parent=None):
        reached = set(); stack = list(seed_ids); pending_dots = set()
        par = parent if parent is not None else {}
        while True:
            while stack:
                i = stack.pop()
                if i in reached: continue
                reached.add(i); nd = nodes[i]; resolve_node(nd)
                for r in nd.refs:
                    if r not in reached:
                        stack.append(r)
                        if parent is not None: par.setdefault(r, (i, 'ref'))
                pending_dots |= {(d, nd.file, i) for d in nd.dots}
            reached_names = {nodes[i].name for i in reached}
            new = set()
            for d, f, src in pending_dots:
                vis = iclose(f)
                for i in bylast.get(d, ()):
                    nd = nodes[i]
                    owner = nd.name if nd.name.split('.')[-1] != d else nd.name.rsplit('.', 1)[0]
                    if nd.file in vis and owner in reached_names and i not in reached:
                        new.add(i)
                        if parent is not None: par.setdefault(i, (src, 'dot .' + d))
            # instances whose (resolved) header mentions a reached non-class declaration; `local`
            # instances only when their own file holds a reached declaration
            files_r = {nodes[j].file for j in reached}
            vis_all = set()
            for f in files_r: vis_all |= iclose(f)
            for nd in instances:
                if nd.id in reached or nd.file not in vis_all or (nd.local[0] and nd.file not in files_r):
                    continue
                if nd.kw & reached and (not nd.local[1] or nd.local[1] & reached):
                    new.add(nd.id)
                    if parent is not None: par.setdefault(nd.id, (min(nd.kw & reached), 'instance'))
            if not new: return reached
            stack.extend(new)

    # promises
    promises = []
    for line in open(args.promises):
        if line.startswith('#') or not line.strip(): continue
        cols = line.rstrip('\n').split('\t')
        promises.append(cols)
    hdr = promises[0]; rows = promises[1:]
    ci = {h: i for i, h in enumerate(hdr)}
    seeds, missing = {}, []
    for r in rows:
        nm = r[ci['name']]
        ids = byname.get(nm, [])
        if len(ids) != 1: missing.append((nm, len(ids)))
        if ids: seeds[nm] = ids
    if args.dump and args.why:
        par = {}
        closure(set(byname[args.dump]), par)
        for t in byname[args.why]:
            j, path = t, []
            while j in par and len(path) < 60:
                path.append(f'{nodes[j].name} <-[{par[j][1]}]-'); j = par[j][0]
            path.append(nodes[j].name)
            print('\n'.join(path))
        return
    if args.dump:
        for i in sorted(closure(set(byname[args.dump])), key=lambda i: nodes[i].name):
            print(nodes[i].tree, nodes[i].kind, nodes[i].loc, nodes[i].name, nodes[i].file, sep='\t')
        return
    entry = byname['Percolator.InsuranceModule.entrypoint']
    assert len(entry) == 1, entry

    def cat(i):
        nd = nodes[i]
        if nd.tree == 'svm':
            return 'O1-compiler' if '/Compiler' in nd.file else 'O1-semantics'
        if nd.file.startswith('Percolator/Verify/'):
            return 'spec-lemma-stmt' if nd.kind in ('theorem', 'lemma') else 'spec-def'
        return 'prog-lemma-stmt' if nd.kind in ('theorem', 'lemma') else 'prog'

    p1 = closure(entry)
    p1_prog = {i for i in p1 if nodes[i].tree == 'perc' and cat(i) == 'prog'}
    seed_ids = {i for ids in seeds.values() for i in ids}
    p2 = {i for i in seed_ids if nodes[i].kind in ('theorem', 'lemma')}
    allc = closure(seed_ids | set(entry))
    os.makedirs(args.out, exist_ok=True)
    sfx = '-loose' if args.loose else ''

    def loc(ids): return sum(nodes[i].loc for i in ids)
    p3 = allc - p1_prog - p2
    out = []
    def put(k, v): out.append(f'{k}\t{v}')
    put('perc_rev', args.perc_rev); put('svm_rev', args.svm_rev); put('mode', 'loose' if args.loose else 'strict')
    put('nodes_parsed', len(nodes))
    put('theorems_parsed_perc', sum(1 for n in nodes if n.tree == 'perc' and n.kind == 'theorem'))
    put('defs_parsed_perc', sum(1 for n in nodes if n.tree == 'perc' and n.kind == 'def'))
    put('promises', len(rows)); put('promises_unresolved', ';'.join(f'{a}({b})' for a, b in missing) or '-')
    if 'witness' in ci:
        wc = collections.Counter(r[ci['witness']].split(':')[0] for r in rows)
        put('P4_witness_classes', ' '.join(f'{k}={v}' for k, v in sorted(wc.items())))
        put('P4_no_witness(C-*)', sum(v for k, v in wc.items() if k.startswith('C-')))
    ins_file = 'Percolator/InsuranceModule.lean'
    put('P1_file_defs_loc', loc(i for i in range(len(nodes)) if nodes[i].file == ins_file and nodes[i].kind not in ('theorem', 'lemma', 'variable')))
    put('P1_file_all_loc', nonblank(strip_comments(open(os.path.join(pdir, ins_file)).read()).split('\n')))
    put('P1_reach_loc', loc(p1_prog)); put('P1_reach_decls', len(p1_prog))
    put('P1_reach_insfile_loc', loc(i for i in p1_prog if nodes[i].file == ins_file))
    put('P1_reach_O1_loc', loc(i for i in p1 if nodes[i].tree == 'svm'))
    put('P2_loc', loc(p2)); put('P2_theorems', len(p2))
    cats = collections.Counter(); catn = collections.Counter()
    for i in p3:
        c = cat(i); cats[c] += nodes[i].loc; catn[c] += 1
    for c in sorted(cats): put(f'P3_{c}_loc', cats[c]); put(f'P3_{c}_decls', catn[c])
    p3_noO1 = {i for i in p3 if nodes[i].tree == 'perc'}
    put('P3_perc_loc', loc(p3_noO1))
    put('surface_perc_loc(P1+P2+P3, no O1)', loc(p1_prog) + loc(p2) + loc(p3_noO1))
    put('ratio_incl_P1', round((loc(p1_prog) + loc(p2) + loc(p3_noO1)) / max(1, loc(p1_prog)), 2))
    put('ratio_excl_P1', round((loc(p2) + loc(p3_noO1)) / max(1, loc(p1_prog)), 2))
    put('O1_loc', loc(i for i in allc if nodes[i].tree == 'svm'))
    put('O1_all_LeanSVM_loc', sum(n.loc for n in nodes if n.tree == 'svm' and n.kind not in ('theorem', 'lemma')) )
    put('perc_files_total_loc_nonthm', sum(n.loc for n in nodes if n.tree == 'perc' and n.kind not in ('theorem', 'lemma')))
    open(os.path.join(args.out, f'summary{sfx}.tsv'), 'w').write('\n'.join(out) + '\n')
    # per-declaration listing
    with open(os.path.join(args.out, f'closure{sfx}.tsv'), 'w') as f:
        f.write('cat\tloc\tkind\tname\tfile:line\n')
        for i in sorted(allc, key=lambda i: (-nodes[i].loc)):
            nd = nodes[i]
            c = 'P1' if i in p1_prog else 'P2' if i in p2 else 'P3-' + cat(i)
            f.write(f'{c}\t{nd.loc}\t{nd.kind}\t{nd.name}\t{nd.file}:{nd.l0+1}\n')
    # per promise
    with open(os.path.join(args.out, f'per-promise{sfx}.tsv'), 'w') as f:
        f.write('family\tname\tkind\tstmt_loc\tclosure_perc_loc_excl_P1\tclosure_O1_loc\tfile:line\n')
        for r in rows:
            nm = r[ci['name']]; fam = r[ci['family']]
            ids = seeds.get(nm)
            if not ids: f.write(f'{fam}\t{nm}\tUNRESOLVED\t-\t-\t-\t-\n'); continue
            c = closure(set(ids))
            pl = loc(i for i in c if nodes[i].tree == 'perc' and i not in p1_prog)
            ol = loc(i for i in c if nodes[i].tree == 'svm')
            nd = nodes[ids[0]]
            f.write(f'{fam}\t{nm}\t{nd.kind}\t{nd.loc}\t{pl}\t{ol}\t{nd.file}:{nd.l0+1}\n')
    with open(os.path.join(args.out, f'per-family{sfx}.tsv'), 'w') as f:
        f.write('family\tpromises\tP2_stmt_loc\tclosure_perc_excl_P1\tof_which_other_program_code\tclosure_O1_loc\tO1_compiler_loc\n')
        fams = collections.OrderedDict()
        for r in rows: fams.setdefault(r[ci['family']], []).append(r[ci['name']])
        for fam, nms in fams.items():
            ids = {i for nm in nms for i in seeds.get(nm, [])}
            c = closure(ids)
            perc = [i for i in c if nodes[i].tree == 'perc' and i not in p1_prog]
            f.write('\t'.join(map(str, [fam, len(nms), loc(i for i in ids if i in p2), loc(perc),
                    loc(i for i in perc if cat(i) == 'prog'), loc(i for i in c if nodes[i].tree == 'svm'),
                    loc(i for i in c if cat(i) == 'O1-compiler')])) + '\n')
    # O2: trusted base beyond the kernel, on comment-stripped code (string literals blanked) of both trees
    pats = collections.OrderedDict([
        ('axiom', r'^\s*(?:@\[[^\]]*\]\s*)*(?:private\s+|protected\s+)?axiom\s'),
        ('sorry/admit', r'\b(sorry|admit)\b'),
        ('native_decide', r'\bnative_decide\b'),
        ('ofReduceBool/trustCompiler', r'\b(ofReduceBool|reduceBool|trustCompiler)\b'),
        ('implemented_by', r'\bimplemented_by\b'),
        ('extern', r'@\[\s*extern\b'),
        ('opaque', r'^\s*(?:@\[[^\]]*\]\s*)*(?:private\s+)?opaque\s'),
        ('unsafe', r'\bunsafe\s+(def|instance|abbrev)\b'),
        ('partial def', r'\bpartial\s+def\b'),
        ('skipKernelTC', r'skipKernelTC'),
        ('csimp', r'@\[[^\]]*\bcsimp\b'),
    ])
    line_owner = {}
    for i in allc:
        nd = nodes[i]
        hi = nd.stmt_l1 if nd.kind in ('theorem', 'lemma') else nd.l1
        line_owner.setdefault(nd.file, []).append((nd.l0, hi, nd.name))
    code_cache = {}
    for rel, tree in files.items():
        root = pdir if tree == 'perc' else sdir
        code_cache[rel] = strip_comments(open(os.path.join(root, rel), encoding='utf-8').read()).split('\n')
    with open(os.path.join(args.out, f'o2-trusted{sfx}.tsv'), 'w') as f:
        f.write('pattern\tperc_hits\tsvm_hits\thits_in_reached_surface\texamples\n')
        for pn, rx in pats.items():
            r = re.compile(rx)
            cnt = collections.Counter(); inr = []; ex = []
            for rel, lines in code_cache.items():
                for ln, l in enumerate(lines):
                    if r.search(re.sub(r'"[^"]*"', '""', l)):
                        cnt[files[rel]] += 1
                        if len(ex) < 4: ex.append(f'{rel}:{ln+1}')
                        for a, b, nm in line_owner.get(rel, ()):
                            if a <= ln < b: inr.append(f'{nm}@{rel}:{ln+1}'); break
            f.write(f"{pn}\t{cnt['perc']}\t{cnt['svm']}\t{len(inr)}\t{'; '.join((inr or ex)[:6])}\n")
    with open(os.path.join(args.out, f'unresolved-tokens{sfx}.tsv'), 'w') as f:
        for t, n in unresolved.most_common(200): f.write(f'{n}\t{t}\n')
    print('\n'.join(out))


if __name__ == '__main__':
    main()
