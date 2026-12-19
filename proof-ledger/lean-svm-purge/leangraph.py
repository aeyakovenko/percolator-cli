#!/usr/bin/env python3
"""Static, conservative declaration/module reference graph over Lean 4 sources.

Usage: leangraph.py  (paths are configured below)  -> writes JSON + TSV sidecars to OUT.
Approximations (all lean toward KEEP):
 * a command chunk = text from a column-0 command keyword (or @[attr]/modifier) to the next one;
   every name it defines (primary, structure fields/ctors, inductive ctors, mutual members,
   `where` helpers) is an alias of that chunk.
 * an identifier token c1.c2...cn references every chunk defining a name whose components end
   with ANY contiguous sub-sequence of c1..cn (handles open namespaces, dot-notation on locals,
   generated names like .eq_1/.mk/.rec via prefix match), restricted to the referencing file's
   own transitive import closure (Lean cannot see anything else).
 * backtick name literals (`Foo.bar, ``Foo) are tokens too.
 * implicit-use items (instances, any attribute other than pure codegen hints, `attribute [...]`,
   macro/syntax/notation/elab/initialize/deriving/simproc/declare_*) are roots whenever their
   file is in the module closure of the roots.
 * file baseline (variable/open/universe/#eval/#guard/example/set_option... chunks) is reachable
   whenever any decl of that file is reachable (kept files must still compile).
"""
import os, re, sys, json, collections

SVM = '/home/ubuntu/build-tree/read-lean-svm'
PERC = sys.argv[1]
OUT = sys.argv[2]
LOOSE = os.environ.get('LOOSE', '1') == '1'

ID_START = r"[^\W\d]|_"
IDENT = r"(?:«[^»]*»|(?:[^\W\d]|_)[\w'!?₀-₉ₐ-ₜᵢ-ᵪⱼ]*)"
TOKEN_RE = re.compile(r"(?<![\w'.!?])(`{0,2})(\.?)(" + IDENT + r"(?:\." + IDENT + r")*)")
NUMCOMP = re.compile(r"^\d+$")

CMD_KW = {'def', 'theorem', 'lemma', 'abbrev', 'structure', 'class', 'inductive', 'instance', 'opaque',
          'axiom', 'example', 'macro', 'macro_rules', 'syntax', 'notation', 'infix', 'infixl', 'infixr',
          'prefix', 'postfix', 'elab', 'elab_rules', 'declare_syntax_cat', 'initialize', 'builtin_initialize',
          'deriving', 'attribute', 'register_simp_attr', 'simproc', 'simproc_decl', 'namespace', 'section',
          'end', 'open', 'variable', 'universe', 'set_option', 'mutual', 'export', 'noncomputable',
          'private', 'protected', 'partial', 'unsafe', 'nonrec', 'scoped', 'local', 'public', 'meta',
          'import', 'module', 'termination_by', 'omit', 'include', 'add_decl_doc', 'register_option',
          'register_label_attr', 'declare_aesop_rule_sets', 'run_cmd', 'run_meta', 'run_elab', 'grind_pattern',
          'seal', 'unseal', 'irreducible_def', 'library_note', 'alias', 'theorem', 'recommended_spelling'}
MODIFIERS = {'private', 'protected', 'noncomputable', 'partial', 'unsafe', 'nonrec', 'scoped', 'local',
             'public', 'meta'}
DECL_KW = {'def', 'theorem', 'lemma', 'abbrev', 'structure', 'class', 'inductive', 'instance', 'opaque',
           'axiom', 'irreducible_def'}
IMPLICIT_KW = {'macro', 'macro_rules', 'syntax', 'notation', 'infix', 'infixl', 'infixr', 'prefix', 'postfix',
               'elab', 'elab_rules', 'declare_syntax_cat', 'initialize', 'builtin_initialize', 'deriving',
               'attribute', 'register_simp_attr', 'simproc', 'simproc_decl', 'register_option',
               'register_label_attr', 'declare_aesop_rule_sets', 'grind_pattern', 'add_decl_doc', 'alias',
               'export', 'seal', 'unseal'}
# attributes that are pure code-generation / transparency hints: not implicit uses
HINT_ATTRS = {'inline', 'noinline', 'reducible', 'irreducible', 'semireducible', 'specialize', 'always_inline',
              'inherit_doc', 'deprecated', 'nolint', 'match_pattern', 'export', 'expose', 'implemented_by',
              'extern', 'computed_field', 'macro_inline', 'nospecialize', 'instance_reducible'}


def strip_comments(src):
    """Return (code, lines) with comments blanked (newlines kept); strings kept but their contents blanked
    for tokenisation in `code_nostr`."""
    out = []
    nostr = []
    i, n = 0, len(src)
    depth = 0
    while i < n:
        c = src[i]
        if depth == 0:
            if src.startswith('/-', i):
                depth = 1; out.append('  '); nostr.append('  '); i += 2; continue
            if src.startswith('--', i):
                j = src.find('\n', i)
                j = n if j < 0 else j
                out.append(' ' * (j - i)); nostr.append(' ' * (j - i)); i = j; continue
            if c == '"':
                j = i + 1
                while j < n and src[j] != '"':
                    if src[j] == '\\':
                        j += 1
                    j += 1
                seg = src[i:j + 1]
                out.append(seg)
                nostr.append('"' + ''.join('\n' if ch == '\n' else ' ' for ch in seg[1:-1]) + '"')
                i = j + 1; continue
            if c == "'" and i + 2 < n and (src[i + 2] == "'" or (src[i + 1] == '\\' and src.find("'", i + 2) - i < 8)) \
                    and not (i > 0 and (src[i - 1].isalnum() or src[i - 1] in "_'")):
                j = src.find("'", i + 2) if src[i + 1] == '\\' else i + 2
                seg = src[i:j + 1]
                out.append(seg); nostr.append(' ' * len(seg)); i = j + 1; continue
            out.append(c); nostr.append(c); i += 1
        else:
            if src.startswith('/-', i):
                depth += 1; out.append('  '); nostr.append('  '); i += 2; continue
            if src.startswith('-/', i):
                depth -= 1; out.append('  '); nostr.append('  '); i += 2; continue
            ch = '\n' if c == '\n' else ' '
            out.append(ch); nostr.append(ch); i += 1
    return ''.join(out), ''.join(nostr)


def first_word(line):
    m = re.match(r"[#@]?\[?[\w_]+|@\[", line)
    return m.group(0) if m else None


INDENT_OK = {'def', 'theorem', 'lemma', 'abbrev', 'structure', 'class', 'inductive', 'instance', 'opaque', 'axiom',
             'example', 'namespace', 'section', 'end', 'mutual', 'variable', 'macro', 'macro_rules', 'syntax',
             'notation', 'elab', 'elab_rules', 'attribute', 'irreducible_def', 'simproc', 'initialize'}


def is_boundary(line):
    if not line or not line.strip():
        return False
    if line[0] in ' \t':
        t = re.sub(r"^(\s*@\[[^\]]*\])+", "", line).split()
        while t and t[0] in MODIFIERS:
            t = t[1:]
        if line.lstrip().startswith('@[') and not t:
            return True
        return bool(t) and t[0] in INDENT_OK
    if line.startswith('@['):
        return True
    if line.startswith('#'):
        return True
    w = re.match(r"[\w_]+", line)
    return bool(w) and w.group(0) in CMD_KW and w.group(0) != 'termination_by'


CHILD_SKIP = {'where', 'have', 'let', 'show', 'from', 'by', 'fun', 'match', 'with', 'if', 'then', 'else', 'do',
              'return', 'calc', 'exact', 'intro', 'intros', 'simp', 'rw', 'omega', 'decide', 'rfl', 'obtain', 'rcases',
              'refine', 'apply', 'cases', 'induction', 'constructor', 'unfold', 'split', 'subst', 'next', 'case',
              'all_goals', 'any_goals', 'first', 'try', 'repeat', 'exacts', 'specialize', 'generalize', 'change',
              'simp_all', 'simpa', 'norm_num', 'linarith', 'nlinarith', 'positivity', 'aesop', 'grind', 'bv_decide',
              'native_decide', 'termination_by', 'decreasing_by', 'deriving', 'for', 'in', 'at', 'only', 'using',
              'congr', 'ext', 'funext', 'left', 'right', 'exfalso', 'contradiction', 'trivial', 'assumption', 'dsimp',
              'show_term', 'set', 'clear', 'revert', 'injection', 'nofun', 'nomatch', 'mutual', 'end', 'def', 'theorem',
              'lemma', 'abbrev', 'instance', 'structure', 'inductive', 'open', 'unless', 'pure', 'some', 'none', 'true',
              'false', 'mod_cases', 'interval_cases', 'conv', 'arg', 'enter', 'lhs', 'rhs', 'push_cast', 'norm_cast',
              'exists', 'use', 'existsi', 'rename_i', 'symm', 'trans', 'gcongr', 'field_simp', 'ring', 'ring_nf'}


class Chunk:
    __slots__ = ('id', 'file', 'line', 'kind', 'names', 'text', 'loc', 'implicit', 'attrs', 'private')


def comps(name):
    return tuple(c.strip('«»') for c in name.split('.'))


def parse_file(path, modname):
    src = open(path, encoding='utf-8', errors='replace').read()
    code, nostr = strip_comments(src)
    lines = code.split('\n')
    nlines = nostr.split('\n')
    loc_flags = [bool(l.strip()) for l in lines]
    imports = []
    for l in nlines:
        m = re.match(r"^(?:(?:public|meta|private)\s+)*import\s+(.+)$", l)
        if m:
            for t in m.group(1).split():
                if t in ('all',):
                    continue
                imports.append(t.strip('«»'))
    # chunking
    starts = [i for i, l in enumerate(nlines) if is_boundary(l)]
    # merge an @[...] line with following decl line(s): attribute lines start a chunk anyway; the
    # decl keyword line right after (no blank needed) is part of the same command.
    merged = []
    for s in starts:
        if merged and _prev_is_modifier_only(nlines, merged[-1], s):
            continue
        merged.append(s)
    starts = merged
    chunks = []
    header_end = starts[0] if starts else len(nlines)
    ns_stack = []  # list of (kind, comps)
    for ci, s in enumerate(starts):
        e = starts[ci + 1] if ci + 1 < len(starts) else len(nlines)
        text = '\n'.join(nlines[s:e])
        ch = Chunk()
        ch.file = modname; ch.line = s + 1; ch.text = text
        ch.loc = sum(loc_flags[s:e])
        ch.names = []; ch.implicit = False; ch.attrs = []; ch.private = False
        toks = text.split()
        # attributes
        attrs = re.findall(r"@\[([^\]]*)\]", text[:400]) if text.lstrip().startswith('@[') else []
        for a in attrs:
            for part in a.split(','):
                p = part.strip().split()
                if not p:
                    continue
                if p[0] in ('local', 'scoped') and len(p) > 1:
                    p = p[1:]
                ch.attrs.append(p[0])
        body = re.sub(r"^(\s*@\[[^\]]*\]\s*)+", "", text.lstrip())
        words = body.split()
        k = 0
        while k < len(words) and words[k] in MODIFIERS:
            if words[k] == 'private':
                ch.private = True
            k += 1
        kw = words[k] if k < len(words) else ''
        if kw == 'class' and k + 1 < len(words) and words[k + 1] == 'inductive':
            k += 1; kw = 'inductive'
        cur_ns = tuple(c for kind, cs in ns_stack if kind == 'ns' for c in cs)
        ch.kind = kw
        if kw == 'namespace':
            ns_stack.append(('ns', comps(words[k + 1]))); ch.kind = 'baseline'
        elif kw == 'section' or (kw == 'noncomputable' and k + 1 < len(words) and words[k + 1] == 'section'):
            ns_stack.append(('sec', ())); ch.kind = 'baseline'
        elif kw == 'end':
            if ns_stack:
                nm = words[k + 1] if k + 1 < len(words) and re.match(IDENT, words[k + 1]) and words[k + 1] not in CMD_KW else None
                if nm and ns_stack[-1][0] == 'ns':
                    # pop namespace entries covering nm's components
                    need = len(comps(nm))
                    top = ns_stack.pop()
                    if len(top[1]) > need:
                        ns_stack.append(('ns', top[1][:-need]))
                else:
                    ns_stack.pop()
            ch.kind = 'baseline'
        elif kw in DECL_KW or kw == 'mutual':
            if kw == 'instance':
                ch.implicit = True
            nm = None
            if kw == 'instance':
                m = re.match(r"instance\s*(?:\(priority\s*:=[^)]*\)\s*)?(" + IDENT + r"(?:\." + IDENT + r")*)?\s*(?:[:{(\[]|where)?",
                             ' '.join(words[k:k + 12]))
                if m and m.group(1) and not re.search(r"\s:\s", ' '.join(words[k:k + 2])) and words[k + 1] != ':':
                    nm = m.group(1)
            elif kw != 'mutual' and k + 1 < len(words):
                nm = words[k + 1]
                mm = re.match(IDENT + r"(?:\." + IDENT + r")*", nm)
                nm = mm.group(0) if mm else None
            def reg(n, ns=cur_ns):
                if n.startswith('_root_.'):
                    ch.names.append(comps(n[7:]))
                else:
                    ch.names.append(ns + comps(n))
            if nm:
                reg(nm)
            prim = ch.names[0] if ch.names else None
            # mutual / nested decls inside chunk
            for m in re.finditer(r"(?m)^\s*(?:(?:private|protected|noncomputable|partial|unsafe)\s+)*(?:def|theorem|lemma|abbrev|inductive|structure|opaque)\s+(" + IDENT + r"(?:\." + IDENT + r")*)", text):
                if m.group(1) != nm:
                    reg(m.group(1))
            if prim is not None:
                # children: inductive ctors, structure fields/ctor, where-helpers
                if kw == 'inductive':
                    for m in re.finditer(r"\|\s*(" + IDENT + r")", text):
                        ch.names.append(prim + comps(m.group(1)))
                if kw in ('structure', 'class'):
                    for m in re.finditer(r"(?m)^\s+(" + IDENT + r"(?:\s+" + IDENT + r")*)\s*:(?!=)", text):
                        for f in m.group(1).split():
                            ch.names.append(prim + comps(f))
                    for m in re.finditer(r"(?m)^\s+\(?(" + IDENT + r"(?:\s+" + IDENT + r")*)\s*:", text):
                        for f in m.group(1).split():
                            ch.names.append(prim + comps(f))
                    for m in re.finditer(r"(" + IDENT + r")\s*::", text):
                        ch.names.append(prim + comps(m.group(1)))
                wm = re.search(r"(?m)(^\s*where\b|\swhere\s*$)", text)
                if wm and kw not in ('structure', 'class', 'inductive'):
                    for m in re.finditer(r"(?m)^\s*(?:where\s+)?(?:(?:private|protected|noncomputable|partial|unsafe)\s+)*(" + IDENT + r")\b", text[wm.start():]):
                        if m.group(1) not in CHILD_SKIP:
                            ch.names.append(prim + comps(m.group(1)))
        elif kw in IMPLICIT_KW:
            ch.implicit = True
            ch.kind = kw
            if kw == 'alias' or kw == 'export':
                pass
        else:
            ch.kind = 'baseline'
        if ch.attrs and any(a not in HINT_ATTRS for a in ch.attrs):
            ch.implicit = True
        chunks.append(ch)
    header_loc = sum(loc_flags[:header_end])
    return dict(mod=modname, path=path, imports=imports, chunks=chunks, header_loc=header_loc,
                loc=sum(loc_flags), raw=len(src.split('\n')))


def _attr_closed_cmd(nlines, a, s):
    # attribute line that itself contains a full command after the attribute (e.g. "@[simp] theorem x")
    return bool(re.match(r"@\[[^\]]*\]\s*\S", nlines[a])) and a != s


def _prev_is_modifier_only(nlines, prev, s):
    if prev == s:
        return False
    for k in range(prev, s):
        t = nlines[k].strip()
        if not t:
            continue
        if re.sub(r"@\[[^\]]*\]", "", t).split() and all(w in MODIFIERS for w in re.sub(r"@\[[^\]]*\]", "", t).split()):
            continue
        if re.fullmatch(r"(@\[[^\]]*\]\s*)+", t):
            continue
        return False
    return True


def collect(root, prefix_strip, exclude=()):
    res = {}
    for dp, dn, fn in os.walk(root):
        dn[:] = [d for d in dn if d not in ('.lake', '.git', 'build', 'target') and os.path.join(dp, d) not in exclude]
        for f in fn:
            if f.endswith('.lean'):
                p = os.path.join(dp, f)
                rel = os.path.relpath(p, prefix_strip)[:-5]
                res[rel.replace('/', '.')] = p
    return res


def main():
    os.makedirs(OUT, exist_ok=True)
    files = {}  # mod -> (pkg, path)
    for mod, p in collect(SVM, SVM, exclude=(os.path.join(SVM, 'equiv-asymmetric-svm'), os.path.join(SVM, 'svm-runner'),
                                              os.path.join(SVM, 'benchmarks'))).items():
        pkg = 'svm'
        if mod.startswith('scripts.'):
            pkg = 'svm-script'
        files[mod] = (pkg, p)
    EQ = os.path.join(SVM, 'equiv-asymmetric-svm')
    for mod, p in collect(EQ, EQ).items():
        files['equiv:' + mod] = ('equiv', p)
    for mod, p in collect(PERC, PERC).items():
        files['perc:' + mod if mod.startswith('scripts.') else mod] = ('perc', p)
    parsed = {}
    for mod, (pkg, p) in files.items():
        d = parse_file(p, mod)
        d['pkg'] = pkg
        parsed[mod] = d
    # import resolution: module names are global except prefixed ones
    def resolve_import(imp, frommod):
        if frommod.startswith('equiv:') and ('equiv:' + imp) in parsed:
            return 'equiv:' + imp
        if imp in parsed:
            return imp
        return None
    imports = {m: [x for x in (resolve_import(i, m) for i in d['imports']) if x] for m, d in parsed.items()}
    ext_imports = {m: [i for i in d['imports'] if not resolve_import(i, m)] for m, d in parsed.items()}
    closure_cache = {}
    def closure(m):
        if m in closure_cache:
            return closure_cache[m]
        seen = set(); st = [m]
        while st:
            x = st.pop()
            if x in seen:
                continue
            seen.add(x); st.extend(imports.get(x, []))
        closure_cache[m] = frozenset(seen)
        return closure_cache[m]
    # chunk table and name index
    allchunks = []
    for m, d in parsed.items():
        for ch in d['chunks']:
            ch.id = len(allchunks); allchunks.append(ch)
    suffix_index = collections.defaultdict(set)  # suffix tuple -> chunk ids
    for ch in allchunks:
        for nm in ch.names:
            for i in range(len(nm)):
                suffix_index[nm[i:]].add(ch.id)
    file_chunks = collections.defaultdict(list)
    for ch in allchunks:
        file_chunks[ch.file].append(ch.id)
    KW_SKIP = CMD_KW | {'fun', 'let', 'have', 'show', 'from', 'by', 'at', 'with', 'match', 'if', 'then', 'else',
                        'do', 'return', 'for', 'in', 'Type', 'Prop', 'Sort', 'where', 'calc', 'exact', 'intro',
                        'simp', 'rw', 'omega', 'decide', 'rfl', 'True', 'False', 'Nat', 'fun'}
    def refs_of(ch):
        cl = closure(ch.file)
        out = set()
        for m in TOKEN_RE.finditer(ch.text):
            tok = m.group(3)
            cs = comps(tok)
            if len(cs) == 1 and cs[0] in KW_SKIP and not m.group(1):
                continue
            n = len(cs)
            subs = set()
            if LOOSE:
                for i in range(n):
                    for j in range(i + 1, n + 1):
                        subs.add(cs[i:j])
            else:
                for j in range(1, n + 1):
                    subs.add(cs[:j])
                for i in range(n):
                    subs.add(cs[i:])
            for sub in subs:
                if all(NUMCOMP.match(c) for c in sub):
                    continue
                for cid in suffix_index.get(sub, ()):
                    if allchunks[cid].file in cl and cid != ch.id:
                        out.add(cid)
        return out
    edges = {}
    for ch in allchunks:
        if ch.kind != 'baseline' or True:
            edges[ch.id] = refs_of(ch)
    # dump
    data = dict(
        modules={m: dict(pkg=d['pkg'], path=d['path'], loc=d['loc'], raw=d['raw'], header_loc=d['header_loc'],
                         imports=imports[m], ext_imports=ext_imports[m]) for m, d in parsed.items()},
        chunks=[dict(file=c.file, line=c.line, kind=c.kind, names=['.'.join(n) for n in c.names[:8]], nnames=len(c.names),
                     loc=c.loc, implicit=c.implicit, attrs=c.attrs, private=c.private) for c in allchunks],
        edges={str(k): sorted(v) for k, v in edges.items()},
    )
    json.dump(data, open(os.path.join(OUT, 'graph%s.json' % ('' if LOOSE else '-strict')), 'w'))
    print('modules', len(parsed), 'chunks', len(allchunks), 'edges', sum(len(v) for v in edges.values()))


if __name__ == '__main__':
    main()
