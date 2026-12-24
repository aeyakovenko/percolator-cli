#!/usr/bin/env python3
"""Proof ledger: track user-story theorems of percolator-lean across refactors.

Read-only on the Lean repo (git show / git grep / git cat-file only).

  python3 scripts/proof_ledger.py check <rev>      # used by scripts/proof-ledger-check.sh
  python3 scripts/proof_ledger.py stmt  <rev> <name>...   # print normalized statements
  python3 scripts/proof_ledger.py index <rev> <out.json>  # dump all decls at <rev>
  python3 scripts/proof_ledger.py refresh-ledger x       # recompute deps/tdeps_fp/ctx_fp at each row's baseline

Env:
  LEAN_REPO    path to a percolator-lean clone (default /home/ubuntu/build-tree/read-bec5e1c)
  LEDGER_DIR   directory holding ledger.tsv / replacements.tsv (default <repo root>/proof-ledger)
  LEDGER_VERBOSE=1  also list FOUND-SAME entries

Each ledger row also pins `tdeps_fp`: a hash over every definition reachable from its
statement through definition bodies (names resolved by Lean's namespace/`open` lookup within
the file's import closure), so a def/structure that changes under an unchanged theorem text is
reported as FOUND-CHANGED with the changed definitions listed. `deps` lists the direct ones.

replacements.tsv (reviewed non-SAME rows): old_name, new_names (comma list of name@fingerprint,
fingerprint from `stmt`), verdict, reviewed_fp (fingerprint of old_name itself when it still
exists but changed), reviewed_at, reason. `def:NAME` pins a definition, for a
sentence's building block that has no theorem of its own. A review goes stale (row reported as unreviewed again)
when any pinned fingerprint no longer matches.

Statement normalization: comments stripped, the text from the `theorem` keyword
(attributes/modifiers included) up to the first top-level `:=` that is not bound by
a `let`/`have` in the statement, whitespace collapsed to single spaces.

Section context: every theorem also carries `ctx`, the normalized in-scope `variable` /
`include` / `omit` / `universe` / `set_option` commands of all enclosing namespaces/sections
(file level included; `... in` forms apply to the next declaration only). Its hash is pinned
per ledger row (`ctx_fp`) and is part of every fingerprint, and its tokens feed the definition
dependencies, so a premise added/removed/edited via `variable` + `include` flips the row to
FOUND-CHANGED. The whole in-scope set is hashed (no attempt to decide which variables Lean
actually includes): false positives are possible, misses are not. `open` lines are not hashed;
their effect on name resolution is captured by the resolved definition fingerprints.
Self-test: scripts/proof-ledger-selftest.sh.
"""
import difflib
import hashlib
import json
import os
import re
import subprocess
import sys

LEAN_REPO = os.environ.get("LEAN_REPO", "/home/ubuntu/build-tree/read-bec5e1c")
HERE = os.path.dirname(os.path.abspath(__file__))
LEDGER_DIR = os.environ.get("LEDGER_DIR", os.path.join(os.path.dirname(HERE), "proof-ledger"))

# Verdicts in replacements.tsv. MODEL-DROPPED = a pure-model (Pure*) lemma removed with no
# compiled-level consequence (never an ELF guarantee); counted as replaced-ok, listed in the review.
OK_VERDICTS = {"SAME-CONTENT-MOVED", "STRONGER", "EQUIVALENT", "SUBSUMED-HELPER", "MODEL-DROPPED"}
BAD_VERDICTS = {"WEAKER", "LOST"}


def git(*args, inp=None):
    r = subprocess.run(["git", "-C", LEAN_REPO, *args], input=inp, capture_output=True)
    if r.returncode not in (0, 1):
        sys.stderr.write(r.stderr.decode(errors="replace"))
        raise SystemExit(f"git {' '.join(args[:2])} failed")
    return r.stdout


def strip_comments(s):
    """Remove nested block comments and line comments; keep newlines (line numbers stay valid)."""
    res = []
    i, n, depth = 0, len(s), 0
    while i < n:
        if s.startswith("/-", i):
            depth += 1
            i += 2
            continue
        if depth > 0:
            if s.startswith("-/", i):
                depth -= 1
                i += 2
                continue
            if s[i] == "\n":
                res.append("\n")
            i += 1
            continue
        if s.startswith("--", i):
            j = s.find("\n", i)
            i = n if j < 0 else j
            continue
        if s[i] == '"':
            j = i + 1
            while j < n and s[j] != '"':
                if s[j] == "\\":
                    j += 1
                j += 1
            res.append(s[i:j + 1])
            i = j + 1
            continue
        res.append(s[i])
        i += 1
    return "".join(res)


DECL_RE = re.compile(
    r"^(@\[[^\]]*\]\s*)?((?:private|protected|noncomputable|partial|unsafe)\s+)*"
    r"(theorem|lemma|def|abbrev|structure|class|inductive|axiom|opaque|instance)\s+([^\s(:{\[]+)?",
    re.M)
START_RE = re.compile(
    r"^(@\[|private |protected |noncomputable |theorem |lemma |def |abbrev |structure |class |"
    r"inductive |axiom |opaque |instance |namespace |end |section |open |set_option |variable |"
    r"example |#|attribute |macro|syntax|elab|local |scoped |notation|infix|prefix |postfix |universe |omit |include |public |"
    r"noncomputable section|mutual)", re.M)


CTX_RE = re.compile(r"^(variable|include|omit|universe|set_option|(?:local\s+|scoped\s+)?(?:notation|infixl?|infixr|prefix|postfix|macro_rules|macro|syntax)\b)")


def theorem_stmt(block):
    depth, pend = 0, 0
    for i, c in enumerate(block):
        if c in "([{⟨":
            depth += 1
        elif c in ")]}⟩":
            depth -= 1
        elif c in "lh" and depth == 0 and (i == 0 or not (block[i - 1].isalnum() or block[i - 1] in "_.'")):
            if block.startswith("let ", i) or block.startswith("have ", i):
                pend += 1
        elif c == ":" and block.startswith(":=", i) and depth == 0:
            if pend > 0:
                pend -= 1
                continue
            return block[:i]
    j = block.find("\n  |")
    return block if j < 0 else block[:j]


def parse_file(path, raw):
    out = []
    s = strip_comments(raw)
    lines = s.split("\n")
    ns = []
    # Section context: one frame per enclosing namespace/section (plus the file level). Each frame
    # collects the normalized `variable` / `include` / `omit` / `universe` / `set_option` commands seen
    # so far in it; `... in` commands apply to the next declaration only.
    frames = [[]]
    pending = []
    starts = [i for i, l in enumerate(lines) if START_RE.match(l)] + [len(lines)]
    for k in range(len(starts) - 1):
        a, b = starts[k], starts[k + 1]
        l = lines[a]
        m = re.match(r"namespace\s+(\S+)", l)
        if m:
            ns.append(m.group(1))
            frames.append([])
            continue
        m = re.match(r"(?:noncomputable\s+)?section\b\s*(\S*)", l)
        if m:
            ns.append(("S", m.group(1)))
            frames.append([])
            continue
        if re.match(r"end\b", l):
            if ns:
                ns.pop()
            if len(frames) > 1:
                frames.pop()
            continue
        block = "\n".join(lines[a:b])
        if CTX_RE.match(block):
            cmd = re.sub(r"\s+", " ", block).strip()
            if re.match(r"(?:local\s+|scoped\s+)?(?:macro|syntax|macro_rules)\b", cmd) and re.search(r":\s*tactic\b|\(tactic\|", cmd):
                pending = []
                continue  # tactic-only macros cannot change a statement
            if re.search(r"\sin$", cmd):
                pending.append(cmd)
            else:
                frames[-1].append(cmd)
            continue
        m = DECL_RE.match(block)
        if not m:
            pending = []
            continue
        ctx = " ;; ".join(c for f in frames for c in f) + ("" if not pending else " ;; " + " ;; ".join(pending))
        pending = []
        kind, name = m.group(3), m.group(4) or "<anon>"
        priv = "private" in (m.group(2) or "") or "private" in block[:m.start(3)]
        nsname = ".".join(x for x in ns if isinstance(x, str))
        if name.startswith("_root_."):
            full = name[len("_root_."):]
        else:
            full = f"{nsname}.{name}" if nsname else name
        stmt = theorem_stmt(block) if kind in ("theorem", "lemma") else block
        stmt = re.sub(r"\s+", " ", stmt).strip()
        out.append({"name": full, "kind": kind, "file": path, "line": a + 1, "priv": priv, "stmt": stmt,
                    "ctx": ctx.strip(" ;")})
    return out


def lean_files(rev):
    names = git("ls-tree", "-r", "--name-only", rev).decode().split("\n")
    return [f for f in names if f.endswith(".lean") and f.startswith("Percolator")]


def read_blobs(rev, files):
    """Batch-read many blobs through one git cat-file process."""
    inp = "".join(f"{rev}:{f}\n" for f in files).encode()
    data = git("cat-file", "--batch", inp=inp)
    out, pos = {}, 0
    for f in files:
        nl = data.index(b"\n", pos)
        hdr = data[pos:nl].decode()
        if hdr.endswith("missing"):
            pos = nl + 1
            continue
        size = int(hdr.split()[2])
        out[f] = data[nl + 1:nl + 1 + size].decode(errors="replace")
        pos = nl + 1 + size + 1
    return out


_index_cache = {}

DEF_KINDS = ("def", "abbrev", "structure", "class", "inductive", "opaque", "axiom")
LEAN_KW = set("""theorem lemma def fun let have show from by at with match if then else do return
Type Prop Sort forall exists in where calc this true false True False Nat Int UInt8 UInt16 UInt32 UInt64
Bool List Option Array ByteArray String some none ok error id""".split())


class Index:
    def __init__(self, rev):
        self.rev = rev
        blobs = read_blobs(rev, lean_files(rev))
        self.decls = []
        self.imports = {}
        self.opens = {}
        for f, raw in blobs.items():
            self.decls.extend(parse_file(f, raw))
            imps = re.findall(r"^import\s+(\S+)", raw, re.M)
            self.imports[f] = [i.replace(".", "/") + ".lean" for i in imps]
            opens = []
            # `open` commands may continue on indented lines; `hiding`/`renaming`/`(..)`/`in` end the
            # namespace list of the command.
            for m in re.finditer(r"^[ \t]*open[ \t]+((?:[^\n]*)(?:\n[ \t]+[^\n]*)*)", strip_comments(raw), re.M):
                for tok in m.group(1).split():
                    if tok in ("in", "hiding", "renaming") or tok.startswith("("):
                        break
                    if re.match(r"^[A-Za-z_][\w.']*$", tok):
                        opens.append(tok)
            self.opens[f] = opens
        self.full, self.short, self.dfull, self.dshort = {}, {}, {}, {}
        for d in self.decls:
            if d["kind"] in ("theorem", "lemma"):
                if d["priv"]:
                    continue
                self.full.setdefault(d["name"], d)
                self.short.setdefault(d["name"].split(".")[-1], []).append(d)
            elif d["kind"] in DEF_KINDS:
                # private defs are file-local in Lean: key them by file so same-named privates
                # in different files never collide
                d["key"] = d["name"] + (f"#{d['file']}" if d["priv"] else "")
                self.dfull.setdefault(d["key"], d)
                self.dshort.setdefault(d["name"].split(".")[-1], []).append(d)
        self._clos = {}
        self._ddeps = {}

    def closure(self, f):
        if f in self._clos:
            return self._clos[f]
        seen, stack = {f}, [f]
        while stack:
            for g in self.imports.get(stack.pop(), []):
                if g not in seen and g in self.imports:
                    seen.add(g)
                    stack.append(g)
        self._clos[f] = seen
        return seen

    def resolve_def(self, tok, ctx_name, ctx_file):
        """Definition a statement token refers to, by Lean's lookup order: the theorem's namespace
        chain, then namespaces `open`ed in its file (each relative to the chain). Only definitions
        from the file's import closure count. Unresolvable tokens (binders, fields, external
        lean-svm / Mathlib names, layout-macro accessors) are ignored."""
        clos = self.closure(ctx_file)
        parts = ctx_name.split(".")[:-1]
        chain = [".".join(parts[:k]) for k in range(len(parts), -1, -1)]
        prefixes = list(chain)
        for o in self.opens.get(ctx_file, []):
            prefixes.extend(f"{c}.{o}" if c else o for c in chain)
        for pre in prefixes:
            full = f"{pre}.{tok}" if pre else tok
            d = self.dfull.get(full) or self.dfull.get(f"{full}#{ctx_file}")
            if d is not None and d["file"] in clos:
                return [d]
        return []

    def deps(self, d):
        """Direct definition dependencies of a theorem statement: {def full name: sha12(normalized def text)}."""
        out = {}
        for tok in set(re.findall(r"[A-Za-z_][A-Za-z0-9_'!?]*(?:\.[A-Za-z_][A-Za-z0-9_'!?]*)*",
                                  d["stmt"] + " " + d.get("ctx", ""))):
            if tok in LEAN_KW or len(tok) < 2:
                continue
            found = self.resolve_def(tok, d["name"], d["file"])
            # Dotted method / field access on a local def (`closeAction.run`, `cancelAction.runEntry`):
            # fall back to the longest resolvable prefix so the def itself is fingerprinted.
            parts = tok.split(".")
            k = len(parts) - 1
            while not found and k >= 1:
                pre = ".".join(parts[:k])
                if pre not in LEAN_KW and len(pre) >= 2:
                    found = self.resolve_def(pre, d["name"], d["file"])
                k -= 1
            for x in found:
                out[x["key"]] = sha12(x["stmt"])
        return out

    def def_deps(self, x):
        """Direct definition dependencies (names) of a definition's full text, memoized."""
        k = x["name"]
        if k not in self._ddeps:
            self._ddeps[k] = sorted(self.deps(x).keys())  # keys of dfull
        return self._ddeps[k]

    def tclosure(self, d):
        """All definitions reachable from a theorem statement through definition bodies:
        {def full name: sha12(normalized text)}."""
        out, stack = {}, list(self.deps(d).keys())
        while stack:
            n = stack.pop()
            if n in out:
                continue
            x = self.dfull[n]
            out[n] = sha12(strip_ns(x["stmt"]))
            stack.extend(m for m in self.def_deps(x) if m not in out)
        return out

    def tfp(self, d):
        """Transitive-dependency fingerprint keyed by short def name (namespace moves are not changes)."""
        c = self.tclosure(d)
        return sha12(",".join(sorted(f"{short_of(k)}@{v}" for k, v in c.items())))

    def find_def(self, name, ctx_file):
        d = self.dfull.get(name)
        if d is not None:
            return d
        cands = [x for x in self.dshort.get(name.split(".")[-1], []) if x["file"] in self.closure(ctx_file)]
        return cands[0] if len(cands) == 1 else None


def index(rev):
    if rev not in _index_cache:
        _index_cache[rev] = Index(rev)
    return _index_cache[rev]


_NS_RE = re.compile(r"(?<![\w'.])(?:(?:Percolator|LeanSVM|Verify)\.)*(?:(?:Typed|Abstract|Pure)[\w']*\.)+(?=[A-Za-z_])")


def strip_ns(text):
    """Definition text with proof-module namespace qualifiers (Typed*/Abstract*/Pure* modules) dropped (`TypedFoo.Bar x` -> `Bar x`), so a definition
    whose referenced names merely moved namespace hashes the same; the referenced definitions are hashed themselves
    (by short name) in the closure, so a real change in them is still caught."""
    return _NS_RE.sub("", text)


def short_of(key):
    """Short name of a definition key (`A.B.name` or `A.B.name#file` for private defs)."""
    return key.split("#")[0].split(".")[-1]


def sha12(s):
    return hashlib.sha256(s.encode()).hexdigest()[:12]


def split_for_diff(stmt):
    # break the one-line statement at binder / connective boundaries so diffs are readable
    t = re.sub(r" (?=[(\[{⦃](?:[A-Za-z_]))", "\n", stmt)
    t = re.sub(r" (?=∧ |→ |↔ |∀ |∃ )", "\n", t)
    return t.split("\n")


def grep_count(rev, short):
    out = git("grep", "-c", "-w", "-F", short, rev, "--").decode()
    total = 0
    for line in out.splitlines():
        last = line.rsplit(":", 1)[-1]
        if last.isdigit():
            total += int(last)
    return total


def read_tsv(path):
    rows = []
    if not os.path.exists(path):
        return rows
    with open(path, encoding="utf-8") as fh:
        header = None
        for line in fh:
            line = line.rstrip("\n")
            if not line or line.startswith("#"):
                continue
            cols = line.split("\t")
            if header is None:
                header = cols
                continue
            cols += [""] * (len(header) - len(cols))
            rows.append(dict(zip(header, cols)))
    return rows


def strip_name(stmt, name):
    """Statement with the declared name removed (for detecting pure moves/renames of namespace)."""
    return stmt.replace(" " + name.split(".")[-1] + " ", " _ ", 1)


def lookup(ix, name, base_stmt=None):
    """Return (decl, how, hint). how: FULL (same full name), MOVED (same short name, different
    namespace, statement identical modulo the name), or None. A same-short-name declaration whose
    statement differs is NOT accepted (avoids collisions such as `classic`, `trans`); it is
    returned as a hint only."""
    if name in ix.full:
        return ix.full[name], "FULL", ""
    cands = ix.short.get(name.split(".")[-1], [])
    if base_stmt is not None:
        same = [d for d in cands if strip_name(d["stmt"], d["name"]) == strip_name(base_stmt, name)]
        if len(same) >= 1:
            return same[0], "MOVED", ""
    elif len(cands) == 1:
        return cands[0], "MOVED", ""
    hint = ", ".join(f"{d['name']} @ {d['file'].split('/')[-1]}:{d['line']}" for d in cands[:3])
    return None, None, hint


def parse_deps(s):
    out = {}
    for x in s.split(","):
        if "@" in x:
            n, h = x.rsplit("@", 1)
            out[n] = h
    return out


def fmt_deps(d):
    return ",".join(f"{k}@{v}" for k, v in sorted(d.items()))


def fingerprint(ix, d):
    """sha12 over the statement, its in-scope section context and the transitive definition fingerprint."""
    return sha12(d["stmt"] + "|" + ctx_fp(d) + "|" + ix.tfp(d))


def ctx_fp(d):
    """Hash of the in-scope section context (`variable`/`include`/`omit`/`universe`/`set_option` and notation/macro/syntax commands),
    taken whole: any edit to it flags the theorem (false positives are reviewed away)."""
    return sha12(d.get("ctx", ""))


def explain_tdeps(base_ix, base_d, ix, d, limit=10):
    """Which reachable definitions changed between the baseline and now (by short name)."""
    def by_short(c):
        out = {}
        for k, v in c.items():
            out.setdefault(short_of(k), set()).add(v)
        return out
    a, b = by_short(base_ix.tclosure(base_d)), by_short(ix.tclosure(d))
    rows = []
    for k in sorted(set(a) | set(b)):
        if a.get(k) != b.get(k):
            rows.append(f"{k}: {'/'.join(sorted(a.get(k, {'-'})))} -> {'/'.join(sorted(b.get(k, {'GONE'})))}")
    more = f" (+{len(rows) - limit} more)" if len(rows) > limit else ""
    return rows[:limit], more


def cmd_check(rev):
    sha = git("rev-parse", "--short=7", rev).decode().strip()
    ledger = read_tsv(os.path.join(LEDGER_DIR, "ledger.tsv"))
    repl = {r["old_name"]: r for r in read_tsv(os.path.join(LEDGER_DIR, "replacements.tsv"))}
    ix = index(rev)
    verbose = os.environ.get("LEDGER_VERBOSE") == "1"
    parked = any(r["verdict"] == "PARKED" for r in repl.values())
    built = set(re.findall(r"-o build/(\w+)\.so", git("show", f"{rev}:scripts/build-and-test.sh").decode())) if parked else set()
    if parked and not built:
        sys.exit(f"no programs found in scripts/build-and-test.sh at {rev}")
    counts = dict(same=0, changed=0, missing=0, ok=0, weaker=0, parked=0)
    for e in ledger:
        name, base = e["name"], e["stmt"]
        d, how, hint = lookup(ix, name, base)
        fp = None
        deps_changed = False
        ctx_changed = False
        if d is not None:
            cur = d["stmt"]
            fp = fingerprint(ix, d)
            deps_changed = e.get("tdeps_fp", "") not in ("", ix.tfp(d))
            ctx_changed = e.get("ctx_fp", "") not in ("", ctx_fp(d))
            stmt_same = cur == base or (how == "MOVED")
            status = "FOUND-SAME" if stmt_same and not deps_changed and not ctx_changed else "FOUND-CHANGED"
            loc = f"{d['file']}:{d['line']}" + (f" (moved: {d['name']})" if how == "MOVED" else "")
        else:
            status, cur, loc = "MISSING", None, "-"
        if status == "FOUND-SAME":
            counts["same"] += 1
            if verbose:
                print(f"FOUND-SAME      {name}  {loc}")
            continue
        r = repl.get(name)
        reviewed, note = None, ""
        if r is not None and r["verdict"] == "PARKED":
            # the program was taken out for a while; new_names is "program:NAME". Once upstream builds that program
            # again, every row of it needs a review, also if its theorems have other names by then.
            if status == "MISSING" and r["new_names"].split(":")[1] not in built:
                counts["parked"] += 1
                print(f"PARKED          {name} :: {r['reason'][:240]}")
                continue
            note = "parked, but its program is back: compare it with the revision before it was taken out"
        elif r is not None:
            stale = []
            if status == "FOUND-CHANGED":
                want = r.get("reviewed_fp", "-") or "-"
                if want != "-" and want != fp:
                    stale.append(f"{name} fingerprint {fp} != reviewed {want}")
            for x in [x for x in r.get("new_names", "").split(",") if x and x != "-"]:
                n, _, want = x.partition("@")
                nd = ix.dfull.get(n[4:]) if n.startswith("def:") else lookup(ix, n)[0]
                if nd is None:
                    stale.append(f"replacement {n} missing")
                elif want and want != fingerprint(ix, nd):
                    stale.append(f"replacement {n} changed since review ({fingerprint(ix, nd)} != {want})")
            if stale:
                note = "; ".join(stale)
            else:
                reviewed, note = r["verdict"], r.get("reason", "")
        if reviewed in OK_VERDICTS:
            counts["ok"] += 1
            print(f"REPLACED-OK     {name} [{status}] ({reviewed})")
            continue
        if reviewed in BAD_VERDICTS:
            counts["weaker"] += 1
            print(f"REPLACED-{reviewed:<6} {name} [{status}] :: {note[:240]}")
            continue
        if status == "FOUND-CHANGED":
            counts["changed"] += 1
            print(f"FOUND-CHANGED   {name}  {loc}  base={e['baseline_rev']}:{e['baseline_loc']}  fp={fp}")
            if r is not None:
                print(f"    (review stale: {note})")
            if cur != base and how != "MOVED":
                for l in difflib.unified_diff(split_for_diff(base), split_for_diff(cur),
                                              f"{e['baseline_rev']}:{name}", f"{sha}:{name}", n=1, lineterm=""):
                    print("    " + l)
            if ctx_changed:
                bd0 = index(e["baseline_rev"]).full.get(name)
                print("    section context (variable/include/omit/universe/set_option) changed:")
                for l in difflib.unified_diff((bd0 or {}).get("ctx", "").split(" ;; "), d.get("ctx", "").split(" ;; "),
                                              "baseline ctx", f"{sha} ctx", n=0, lineterm=""):
                    print("      " + l[:300])
            if deps_changed:
                bix = index(e["baseline_rev"])
                bd = bix.full.get(name)
                if bd is None:
                    print("    reachable definitions changed (baseline decl not re-indexable)")
                else:
                    rows, more = explain_tdeps(bix, bd, ix, d)
                    print("    reachable definitions changed" + more + ":")
                    for r_ in rows:
                        print("      " + r_)
        else:
            counts["missing"] += 1
            refs = grep_count(rev, name.split(".")[-1])
            print(f"MISSING         {name}  base={e['baseline_rev']}:{e['baseline_loc']}  refs@{sha}={refs}"
                  + (f"  same-short-name candidates (statement differs): {hint}" if hint else ""))
            if r is not None:
                print(f"    (review stale: {note})")
    print(f"LEDGER {sha}: {counts['same']} same, {counts['changed']} changed, "
          f"{counts['missing']} missing-unreviewed, {counts['ok']} replaced-ok, {counts['weaker']} replaced-WEAKER, {counts['parked']} parked")
    return 1 if (counts["changed"] or counts["missing"] or counts["weaker"] or counts["parked"]) else 0


def cmd_stmt(rev, names):
    """Print statement + fingerprint (use the fingerprint in replacements.tsv)."""
    ix = index(rev)
    for n in names:
        d, how, hint = lookup(ix, n)
        if d is None:
            print(f"{n}: MISSING {hint}")
            continue
        fp = fingerprint(ix, d)
        print(f"{d['name']} {d['file']}:{d['line']} fp={fp} tdeps={len(ix.tclosure(d))}\n  {d['stmt']}")


def cmd_refresh_ledger():
    """Recompute deps / tdeps_fp / ctx_fp of every ledger row at its own baseline rev (statements untouched)."""
    path = os.path.join(LEDGER_DIR, "ledger.tsv")
    head, rows = [], []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            (head if line.startswith("#") else rows).append(line.rstrip("\n"))
    hdr = rows[0].split("\t")
    for col in ("deps", "tdeps_fp", "ctx_fp"):
        if col not in hdr:
            hdr.append(col)
    out = []
    for line in rows[1:]:
        cols = line.split("\t")
        cols += [""] * (len(hdr) - len(cols))
        e = dict(zip(hdr, cols))
        bix = index(e["baseline_rev"])
        d = bix.full.get(e["name"])
        if d is None:
            raise SystemExit(f"baseline decl not found: {e['name']} @ {e['baseline_rev']}")
        if d["stmt"] != e["stmt"]:
            raise SystemExit(f"baseline statement mismatch: {e['name']}")
        e["deps"], e["tdeps_fp"], e["ctx_fp"] = fmt_deps(bix.deps(d)), bix.tfp(d), ctx_fp(d)
        out.append("\t".join(e[h] for h in hdr))
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(head + ["\t".join(hdr)] + out) + "\n")
    print(f"refreshed {len(out)} rows")
    return 0


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    cmd, rev = sys.argv[1], sys.argv[2]
    if cmd == "check":
        return cmd_check(rev)
    if cmd == "stmt":
        cmd_stmt(rev, sys.argv[3:])
        return 0
    if cmd == "refresh-ledger":
        return cmd_refresh_ledger()
    if cmd == "index":
        decls = index(rev).decls
        json.dump(decls, open(sys.argv[3], "w"))
        print(f"{rev}: {len(decls)} decls")
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main())
