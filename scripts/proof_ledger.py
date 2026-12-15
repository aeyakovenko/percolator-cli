#!/usr/bin/env python3
"""Proof ledger: track user-story theorems of percolator-lean across refactors.

Read-only on the Lean repo (git show / git grep / git cat-file only).

  python3 scripts/proof_ledger.py check <rev>      # used by scripts/proof-ledger-check.sh
  python3 scripts/proof_ledger.py stmt  <rev> <name>...   # print normalized statements
  python3 scripts/proof_ledger.py index <rev> <out.json>  # dump all decls at <rev>

Env:
  LEAN_REPO    path to a percolator-lean clone (default /home/ubuntu/build-tree/read-bec5e1c)
  LEDGER_DIR   directory holding ledger.tsv / replacements.tsv (default <repo root>/proof-ledger)
  LEDGER_VERBOSE=1  also list FOUND-SAME entries

Statement normalization: comments stripped, the text from the `theorem` keyword
(attributes/modifiers included) up to the first top-level `:=` that is not bound by
a `let`/`have` in the statement, whitespace collapsed to single spaces.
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

OK_VERDICTS = {"SAME-CONTENT-MOVED", "STRONGER", "EQUIVALENT", "SUBSUMED-HELPER"}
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
    r"example |#|attribute |macro|syntax|elab|local |scoped |universe |omit |include |public |"
    r"noncomputable section|mutual)", re.M)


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
    starts = [i for i, l in enumerate(lines) if START_RE.match(l)] + [len(lines)]
    for k in range(len(starts) - 1):
        a, b = starts[k], starts[k + 1]
        l = lines[a]
        m = re.match(r"namespace\s+(\S+)", l)
        if m:
            ns.append(m.group(1))
            continue
        m = re.match(r"(?:noncomputable\s+)?section\b\s*(\S*)", l)
        if m:
            ns.append(("S", m.group(1)))
            continue
        if re.match(r"end\b", l):
            if ns:
                ns.pop()
            continue
        block = "\n".join(lines[a:b])
        m = DECL_RE.match(block)
        if not m:
            continue
        kind, name = m.group(3), m.group(4) or "<anon>"
        priv = "private" in (m.group(2) or "") or "private" in block[:m.start(3)]
        nsname = ".".join(x for x in ns if isinstance(x, str))
        if name.startswith("_root_."):
            full = name[len("_root_."):]
        else:
            full = f"{nsname}.{name}" if nsname else name
        stmt = theorem_stmt(block) if kind in ("theorem", "lemma") else block
        stmt = re.sub(r"\s+", " ", stmt).strip()
        out.append({"name": full, "kind": kind, "file": path, "line": a + 1, "priv": priv, "stmt": stmt})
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


def index(rev):
    if rev in _index_cache:
        return _index_cache[rev]
    blobs = read_blobs(rev, lean_files(rev))
    decls = []
    for f, raw in blobs.items():
        decls.extend(parse_file(f, raw))
    full, short = {}, {}
    for d in decls:
        if d["kind"] not in ("theorem", "lemma") or d["priv"]:
            continue
        full.setdefault(d["name"], d)
        short.setdefault(d["name"].split(".")[-1], []).append(d)
    _index_cache[rev] = (full, short, decls)
    return _index_cache[rev]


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


def lookup(full, short, name):
    """Return (decl, how) where how in FULL / MOVED / AMBIG / None."""
    if name in full:
        return full[name], "FULL"
    cands = short.get(name.split(".")[-1], [])
    if len(cands) == 1:
        return cands[0], "MOVED"
    if len(cands) > 1:
        return cands, "AMBIG"
    return None, None


def cmd_check(rev):
    sha = git("rev-parse", "--short=7", rev).decode().strip()
    ledger = read_tsv(os.path.join(LEDGER_DIR, "ledger.tsv"))
    repl = {r["old_name"]: r for r in read_tsv(os.path.join(LEDGER_DIR, "replacements.tsv"))}
    full, short, _ = index(rev)
    verbose = os.environ.get("LEDGER_VERBOSE") == "1"
    counts = dict(same=0, changed=0, missing=0, ok=0, weaker=0)
    for e in ledger:
        name, base = e["name"], e["stmt"]
        d, how = lookup(full, short, name)
        if how == "AMBIG":
            same = [x for x in d if x["stmt"] == base or x["stmt"].replace(x["name"].split(".")[-1], "") == base.replace(name.split(".")[-1], "")]
            d, how = (same[0], "MOVED") if len(same) == 1 else (None, None)
        if d is not None:
            cur = d["stmt"]
            if cur == base:
                status = "FOUND-SAME"
            elif how == "MOVED" and cur.split(" ", 2)[-1:] == base.split(" ", 2)[-1:]:
                status = "FOUND-SAME"  # same statement, only namespace/name prefix differs
            else:
                status = "FOUND-CHANGED"
            loc = f"{d['file']}:{d['line']}" + (f" (moved: {d['name']})" if how == "MOVED" else "")
        else:
            status, cur, loc = "MISSING", None, "-"
        if status == "FOUND-SAME":
            counts["same"] += 1
            if verbose:
                print(f"FOUND-SAME      {name}  {loc}")
            continue
        r = repl.get(name)
        reviewed = None
        if r is not None:
            news = [x for x in r.get("new_names", "").split(",") if x and x != "-"]
            exist = all(lookup(full, short, n)[0] is not None for n in news)
            want = r.get("reviewed_stmt_sha", "") or "-"
            fresh = True
            if status == "FOUND-CHANGED" and want != "-":
                fresh = sha12(cur) == want
            if not exist:
                reviewed = None
                note = f"replacement names missing at {sha}: {r.get('new_names')}"
            elif not fresh:
                reviewed = None
                note = f"statement changed again since review (sha {sha12(cur)} != {want})"
            else:
                reviewed = r["verdict"]
                note = r.get("reason", "")
        if reviewed in OK_VERDICTS:
            counts["ok"] += 1
            print(f"REPLACED-OK     {name} [{status}] -> {r.get('new_names')} ({reviewed})")
            continue
        if reviewed in BAD_VERDICTS:
            counts["weaker"] += 1
            print(f"REPLACED-{reviewed:<6} {name} [{status}] -> {r.get('new_names')} :: {note[:200]}")
            continue
        if status == "FOUND-CHANGED":
            counts["changed"] += 1
            print(f"FOUND-CHANGED   {name}  {loc}  base={e['baseline_rev']}:{e['baseline_loc']}  cur_sha={sha12(cur)}")
            if r is not None:
                print(f"    (review stale: {note})")
            for l in difflib.unified_diff(split_for_diff(base), split_for_diff(cur),
                                          f"{e['baseline_rev']}:{name}", f"{sha}:{name}", n=1, lineterm=""):
                print("    " + l)
        else:
            counts["missing"] += 1
            refs = grep_count(rev, name.split(".")[-1])
            print(f"MISSING         {name}  base={e['baseline_rev']}:{e['baseline_loc']}  refs@{sha}={refs}")
            if r is not None:
                print(f"    (review stale: {note})")
    print(f"LEDGER {sha}: {counts['same']} same, {counts['changed']} changed, "
          f"{counts['missing']} missing-unreviewed, {counts['ok']} replaced-ok, {counts['weaker']} replaced-WEAKER")
    return 1 if (counts["changed"] or counts["missing"] or counts["weaker"]) else 0


def cmd_stmt(rev, names):
    full, short, _ = index(rev)
    for n in names:
        d, how = lookup(full, short, n)
        if d is None:
            print(f"{n}: MISSING")
        elif how == "AMBIG":
            for x in d:
                print(f"{x['name']} {x['file']}:{x['line']} sha={sha12(x['stmt'])}\n  {x['stmt']}")
        else:
            print(f"{d['name']} {d['file']}:{d['line']} sha={sha12(d['stmt'])}\n  {d['stmt']}")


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
    if cmd == "index":
        _, _, decls = index(rev)
        json.dump(decls, open(sys.argv[3], "w"))
        print(f"{rev}: {len(decls)} decls")
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main())
