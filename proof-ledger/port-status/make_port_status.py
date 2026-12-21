#!/usr/bin/env python3
"""Regenerate the #200 port checklist (STATUS.md) for the #247 Impl / Audit / Proofs port.

  python3 proof-ledger/port-status/make_port_status.py [REV] [--no-check] [-o OUT] [--uncited]

REV       percolator-lean rev to check against (default origin/main; pass a sha to pin it).
--no-check  skip `scripts/proof_ledger.py check REV`; per-story ledger counts then come from the
            reviewed verdicts in replacements.tsv only (no stale detection).
--uncited   print the bundled Audit promises at REV that no annotation row cites, and exit.
-o OUT    write the markdown there (default: stdout).

Env: LEAN_REPO (default /home/ubuntu/build-tree/read-bec5e1c). Read-only on it: git rev-parse /
ls-tree / show / diff only. No network, no gh.

Inputs (all in this repo):
  port-status/annotations.tsv  hand-judged rows: kind=meta|story|item|seen (see its header comment)
  ledger.tsv, replacements.tsv, COVERAGE-PLAN-200.rows.tsv  (proof ledger)
Story of a ledger row: first `story Sxx` tag in its replacements.tsv reason, else its
COVERAGE-PLAN-200.rows.tsv cluster story, else "untagged" (never guessed).
Story status is derived from its items: all restored -> restored; all lost -> lost; else partial.
"""
import os
import re
import subprocess
import sys
from collections import Counter, OrderedDict, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
LEDGER_DIR = os.path.dirname(HERE)
REPO_ROOT = os.path.dirname(LEDGER_DIR)
LEAN_REPO = os.environ.get("LEAN_REPO", "/home/ubuntu/build-tree/read-bec5e1c")
MAX_LINES = 120
TABLE_STORIES = [f"S{i:02d}" for i in range(1, 15)]
OUTSIDE_STORIES = ["S15", "S16", "S99"]
STATUSES = ("restored", "partial", "lost")
PROGRAMS = ("Core", "Vault", "Insurance", "Governance", "Incentives", "Matchers", "Oracles", "Reward")


def git(*args):
    r = subprocess.run(["git", "-C", LEAN_REPO, *args], capture_output=True)
    if r.returncode != 0:
        raise SystemExit(f"git {' '.join(args)} failed: {r.stderr.decode(errors='replace').strip()}")
    return r.stdout.decode(errors="replace")


_show_cache = {}


def show(rev, path):
    key = (rev, path)
    if key not in _show_cache:
        r = subprocess.run(["git", "-C", LEAN_REPO, "show", f"{rev}:{path}"], capture_output=True)
        _show_cache[key] = r.stdout.decode(errors="replace") if r.returncode == 0 else None
    return _show_cache[key]


def read_tsv(path):
    rows, header = [], None
    with open(path, encoding="utf-8") as fh:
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


def split_list(s):
    return [x.strip() for x in s.split(",") if x.strip() and x.strip() != "-"]


# ---------------------------------------------------------------- annotations
def load_annotations():
    meta, stories, items, seen = {}, OrderedDict(), [], set()
    for r in read_tsv(os.path.join(HERE, "annotations.tsv")):
        k = r["kind"]
        if k == "meta":
            meta[r["id"]] = r["old"]
        elif k == "story":
            stories[r["id"]] = r
        elif k == "item":
            if r["status"] not in STATUSES:
                raise SystemExit(f"bad status {r['status']!r} in {r['id']}")
            r["story"] = r["id"].split(".")[0]
            items.append(r)
        elif k == "seen":
            seen.update(split_list(r["audit"]))
        else:
            raise SystemExit(f"bad kind {k!r}")
    for it in items:
        if it["story"] not in stories:
            raise SystemExit(f"item {it['id']} has no story row")
    return meta, stories, items, seen


def story_status(its):
    st = {i["status"] for i in its}
    if st == {"restored"}:
        return "restored"
    if st == {"lost"} or not st:
        return "lost"
    return "partial"


# ---------------------------------------------------------------- ledger
def story_of_rows(items):
    """Ledger row -> story: `story Sxx` tag in replacements.tsv, else COVERAGE-PLAN story, else an exact match of the
    row's short name against a backticked name in some item's `old` cell, else "untagged"."""
    tag = {}
    for r in read_tsv(os.path.join(LEDGER_DIR, "replacements.tsv")):
        m = re.search(r"\bstory (S\d\d)\b", r.get("reason", ""))
        if m:
            tag[r["old_name"]] = m.group(1)
    cov = {}
    p = os.path.join(LEDGER_DIR, "COVERAGE-PLAN-200.rows.tsv")
    if os.path.exists(p):
        for r in read_tsv(p):
            cov[r["row"]] = r["story"]
    cited = {}
    for it in items:
        for tok in re.findall(r"`([A-Za-z0-9_.']+)`", it["old"]):
            cited.setdefault(tok.split(".")[-1], it["story"])
    names = [r["name"] for r in read_tsv(os.path.join(LEDGER_DIR, "ledger.tsv"))]
    return {n: tag.get(n) or cov.get(n) or cited.get(n.split(".")[-1]) or "untagged" for n in names}


def ledger_status(rev, run_check):
    """name -> ok | weaker | stale ; plus the summary totals."""
    names = [r["name"] for r in read_tsv(os.path.join(LEDGER_DIR, "ledger.tsv"))]
    repl = {r["old_name"]: r for r in read_tsv(os.path.join(LEDGER_DIR, "replacements.tsv"))}
    if not run_check:
        st = {}
        for n in names:
            v = repl.get(n, {}).get("verdict")
            st[n] = "weaker" if v in ("WEAKER", "LOST") else "ok"
        return st, None
    env = dict(os.environ, LEAN_REPO=LEAN_REPO, LEDGER_VERBOSE="1")
    r = subprocess.run(["nice", sys.executable, os.path.join(REPO_ROOT, "scripts", "proof_ledger.py"), "check", rev],
                       capture_output=True, env=env)
    out = r.stdout.decode(errors="replace")
    if r.returncode not in (0, 1):  # 1 = some row not SAME (always true while WEAKER rows exist)
        raise SystemExit(f"proof_ledger.py check failed:\n{r.stderr.decode(errors='replace')}")
    st = {}
    for line in out.splitlines():
        tok = line.split()
        if len(tok) < 2:
            continue
        if tok[0] in ("FOUND-SAME", "REPLACED-OK"):
            st[tok[1]] = "ok"
        elif tok[0].startswith("REPLACED-"):
            st[tok[1]] = "weaker"
        elif tok[0] in ("FOUND-CHANGED", "MISSING"):
            st[tok[1]] = "stale"
    m = re.search(r"LEDGER (\w+): (\d+) same, (\d+) changed, (\d+) missing-unreviewed, (\d+) replaced-ok, "
                  r"(\d+) replaced-WEAKER", out)
    if not m:
        raise SystemExit("could not parse the LEDGER summary line of proof_ledger.py check")
    same, changed, missing, ok, weak = map(int, m.groups()[1:])
    tot = dict(ok=same + ok, weaker=weak, stale=changed + missing, same=same)
    got = Counter(st.values())
    if any(got[k] != tot[k] for k in ("ok", "weaker", "stale")) or len(st) != len(names):
        raise SystemExit(f"ledger reconcile failed: parsed {dict(got)} vs summary {tot}, {len(st)} vs {len(names)} rows")
    return st, tot


# ---------------------------------------------------------------- Audit promises at REV
DEF_RE = re.compile(r"^(?:@\[[^\]]*\]\s*)?(?:def|abbrev)\s+([A-Z][A-Za-z0-9_']*)\s*:\s*Prop\s*:=", re.M)
TOP_RE = re.compile(r"^(?:@\[|def |abbrev |theorem |lemma |structure |inductive |namespace |end |section |/-|--|open )", re.M)


def audit_promises(rev, files):
    """-> {program: {name: body}}, bundled set (closure of the *Promises roots), file of each name."""
    defs, where = defaultdict(dict), {}
    for path in files:
        prog = path.split("/")[1]
        src = show(rev, path) or ""
        for m in DEF_RE.finditer(src):
            nxt = TOP_RE.search(src, m.end())
            defs[prog][m.group(1)] = src[m.end(): nxt.start() if nxt else len(src)]
            where[(prog, m.group(1))] = path
    bundled = set()
    for prog, d in defs.items():
        bundles = {n for n in d if n.endswith("Promises")}
        refd = {b2 for b in bundles for b2 in bundles if b2 != b and re.search(rf"\b{b2}\b", d[b])}
        todo = sorted(bundles - refd)
        seen_b = set()
        while todo:
            b = todo.pop()
            if b in seen_b:
                continue
            seen_b.add(b)
            for tok in set(re.findall(r"\b[A-Z][A-Za-z0-9_']*\b", d[b])):
                if tok in d:
                    if tok.endswith("Promises"):
                        todo.append(tok)
                    else:
                        bundled.add((prog, tok))
    return defs, bundled, where


def lift_path(ref):
    f, _, name = ref.partition(":")
    path = f"Percolator/{f}.lean" if "/" in f else f"Percolator/Verify/{f}.lean"
    return path, name


def lift_exists(rev, ref):
    path, name = lift_path(ref)
    src = show(rev, path)
    if src is None:
        return False
    return re.search(rf"^\s*(?:@\[[^\]]*\]\s*)?(?:private |protected )?(?:theorem|lemma)\s+{re.escape(name)}\b",
                     src, re.M) is not None


# ---------------------------------------------------------------- render helpers
def short_audit(names, missing):
    """Program: success promises; reject promises are collapsed into a count (they are still name-checked)."""
    by, rej = OrderedDict(), Counter()
    for n in names:
        prog, _, nm = n.partition(".")
        by.setdefault(prog, [])
        if "Rejects" in nm and n not in missing:
            rej[prog] += 1
            continue
        by[prog].append(f"~~{nm}~~ (MISSING)" if n in missing else nm)
    return "; ".join(f"{p}: " + ", ".join(v + ([f"+{rej[p]} reject"] if rej[p] else [])) for p, v in by.items()) \
        or "**none**"


def short_old(its, cap=4):
    """First backticked name of each item (or its text), capped."""
    out = []
    for it in its:
        m = re.search(r"`[^`]+`", it["old"])
        out.append(m.group(0) if m else it["old"])
    return "; ".join(out[:cap]) + (f" (+{len(out) - cap})" if len(out) > cap else "")


def uniq(seq):
    out = []
    for x in seq:
        if x not in out:
            out.append(x)
    return out


def uniq_refs(seq):
    """Dedupe gap refs by their leading id ("C8" and "C8 (landed ...)"), keeping the annotated form."""
    best = OrderedDict()
    for x in seq:
        k = x.split()[0]
        if len(x) > len(best.get(k, "")):
            best[k] = x
    return list(best.values())


def main(argv):
    rev, run_check, out_path, uncited_only = "origin/main", True, None, False
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--no-check":
            run_check = False
        elif a == "--uncited":
            uncited_only = True
        elif a == "-o":
            i += 1
            out_path = argv[i]
        else:
            rev = a
        i += 1
    sha = git("rev-parse", "--short=7", f"{rev}^{{commit}}").strip()
    meta, stories, items, seen = load_annotations()
    judged = meta.get("judged_at", "?")

    all_files = git("ls-tree", "-r", "--name-only", sha, "--", "Percolator").split()
    audit_files = [p for p in all_files if re.match(rf"Percolator/({'|'.join(PROGRAMS)})/Audit/[^/]+\.lean$", p)]
    defs, bundled, _ = audit_promises(sha, audit_files)

    cited = uniq(n for it in items for n in split_list(it["audit"]))
    missing_audit, unbundled = set(), set()
    for n in cited:
        prog, _, nm = n.partition(".")
        if prog not in PROGRAMS:
            raise SystemExit(f"audit name {n!r}: unknown program prefix")
        if nm not in defs.get(prog, {}):
            missing_audit.add(n)
        elif (prog, nm) not in bundled:
            unbundled.add(n)
    uncited = sorted(f"{p}.{n}" for (p, n) in bundled
                     if not n.endswith("NV") and f"{p}.{n}" not in cited and f"{p}.{n}" not in seen)
    if uncited_only:
        print("\n".join(uncited))
        return 0

    lifts = uniq(x for it in items for x in split_list(it["lift"]))
    missing_lift = {x for x in lifts if not lift_exists(sha, x)}

    story_of = story_of_rows(items)
    st, tot = ledger_status(sha, run_check)
    per = defaultdict(Counter)
    for n, s in st.items():
        per[story_of.get(n, "untagged")][s] += 1

    by_story = defaultdict(list)
    for it in items:
        by_story[it["story"]].append(it)
    sstat = {s: story_status(by_story[s]) for s in stories}

    # Verify files protected by the purge rule: lift targets + ledger replacements of non-restored stories.
    file_set = set(all_files)
    protected = Counter()
    for x in lifts:
        p, _ = lift_path(x)
        if p.startswith("Percolator/Verify/") and p in file_set:
            protected[p] += 0
    def resolve(full):
        parts = full.split(".")
        for k in range(len(parts) - 1, 1, -1):
            p = "/".join(parts[:k]) + ".lean"
            if p in file_set:
                return p, ".".join(parts[k:])
        return None, None

    for n in st:  # ledger rows whose own theorem still lives in place (same rows, re-pinned rows)
        if sstat.get(story_of.get(n, "untagged"), "lost") == "restored":
            continue
        p, short = resolve(n)
        if p and p.startswith("Percolator/Verify/") and lift_exists(sha, p[len("Percolator/"):-5] + ":" + short):
            protected[p] += 1
    for r in read_tsv(os.path.join(LEDGER_DIR, "replacements.tsv")):
        s = story_of.get(r["old_name"], "untagged")
        if sstat.get(s, "lost") == "restored":
            continue
        for x in split_list(r.get("new_names", "")):
            parts = x.split("@")[0].split(".")
            for k in range(len(parts) - 1, 1, -1):
                p = "/".join(parts[:k]) + ".lean"
                if p in file_set:
                    if p.startswith("Percolator/Verify/"):
                        protected[p] += 1
                    break

    # ---------------------------------------------------------------- render
    L = []
    icnt = Counter(it["status"] for it in items if it["story"] in TABLE_STORIES)
    scnt = Counter(sstat[s] for s in TABLE_STORIES if s in sstat)
    t_ok = sum(per[s]["ok"] for s in TABLE_STORIES)
    t_wk = sum(per[s]["weaker"] for s in TABLE_STORIES)
    g = Counter(st.values())
    adiff = ""
    if judged != "?":
        ch = git("diff", "--name-only", judged, sha, "--", *[f"Percolator/{p}/Audit" for p in PROGRAMS]).split()
        adiff = (f"Audit files that differ from the judged rev ({judged}): **{len(ch)}**"
                 + (f" ({', '.join(os.path.basename(c) for c in ch[:6])}{', ...' if len(ch) > 6 else ''}): re-judge them."
                    if ch else "."))
    L.append(f"### #200 port checklist @ `{sha}` (#247 Impl / Audit / Proofs)")
    L.append("")
    L.append("This tracks #200 against the per-program Audit promises (`Percolator/*/Audit/*.lean`, the `*Promises` bundles). "
             "For each story it lists the compiled guarantees from 3cd058e and asks whether an Audit promise now states "
             "equal-or-stronger content: forward where the old theorem was forward, exact amounts, from pre-state facts.")
    L.append(f"Generated by `proof-ledger/port-status/make_port_status.py {sha}` from `annotations.tsv` "
             f"(hand-judged at `{judged}`) and the proof ledger. {adiff}")
    L.append("")
    L.append(f"- **Stories S01–S14:** {scnt['restored']} restored / {scnt['partial']} partial / {scnt['lost']} lost. "
             f"**Items:** {icnt['restored']} restored / {icnt['partial']} partial / {icnt['lost']} lost. "
             "A story is restored only if all its items are, and lost if none are even partly stated.")
    led = (f"{g['ok']} ok" + (f" ({tot['same']} same + {g['ok'] - tot['same']} replaced-ok)" if tot else "")
           + f" / {g['weaker']} WEAKER" + (f" / **{g['stale']} stale**" if g["stale"] else "")
           + (f" (`proof_ledger.py check {sha}`)" if run_check else " (reviewed verdicts only, `--no-check`)"))
    L.append(f"- **Ledger rows:** {led}. Rows in S01–S14: {t_ok} ok / {t_wk} WEAKER. A row's story comes from its "
             "`story Sxx` tag, the COVERAGE-PLAN row, or an exact name in the item cells. Untagged rows (mostly ok "
             "re-pins) are not counted per story, so the per-story ok column is a lower bound.")
    L.append("- **≈BND** = the same content, but stated only at chain level under the tx-boundary premise (`LocalTxSetup` or "
             "`AgaveTxBounds` + `*Live`). Earlier reviews (33d2566, 41b111c) refused a strict restore on that premise, so "
             "these count as partial; ask 0 decides it.")
    L.append("- **Rule:** no Verify file may be deleted (#247 C4 or any purge) while a row it backs is `lost` or `partial` "
             "and has no equal-or-stronger Audit promise. The protected files are listed at the end.")
    L.append("")
    L.append("| Story | Old compiled guarantee (3cd058e) | New Audit promise(s) | Status | Ledger ok / WEAKER | DSL gap | Issue |")
    L.append("|---|---|---|---|---|---|---|")
    for s in TABLE_STORIES:
        if s not in stories:
            L.append(f"| {s} | (no annotation) | | | | | |")
            continue
        its = by_story[s]
        old = short_old(its)
        aud = short_audit(uniq(n for it in its for n in split_list(it["audit"])), missing_audit)
        c = Counter(it["status"] for it in its)
        status = (f"**{sstat[s]}** ({c['restored']}r/{c['partial']}p/{c['lost']}l): {stories[s]['reason']}")
        lc = per[s]
        ledger = f"{lc['ok']} / {lc['weaker']}" + (f" (+{lc['stale']} stale)" if lc["stale"] else "")
        gaps = ", ".join(uniq_refs(x for it in its for x in split_list(it["gap"]))) or "-"
        iss = ", ".join(uniq(split_list(stories[s]["issue"]) + [x for it in its for x in split_list(it["issue"])])) or "-"
        L.append(f"| **{s}** {stories[s]['old']} | {old} | {aud} | {status} | {ledger} | {gaps} | {iss} |")
    L.append("")
    outs = []
    for s in OUTSIDE_STORIES:
        if s in stories:
            lc = per[s]
            iss = ", ".join(split_list(stories[s]["issue"]))
            outs.append(f"{s} {stories[s]['old']}: **{sstat[s]}**, {stories[s]['reason']}"
                        f" ({lc['ok']} / {lc['weaker']}{', ' + iss if iss else ''})")
    lu = per["untagged"]
    outs.append(f"untagged rows: {lu['ok']} / {lu['weaker']}" + (f" (+{lu['stale']} stale)" if lu["stale"] else ""))
    L.append("**Outside the table:** " + "; ".join(outs) + ".")
    L.append("")
    L.append("**Asks, ranked by money at risk.** Each gives the target Audit statement and the existing Verify theorem to lift.")
    L.append("")
    if "ask0" in meta:
        n_lts = sum(1 for it in items if it["reason"].startswith("≈BND:"))
        L.append(f"0. **Cross-cutting (≈BND items):** {meta['ask0'].replace('{n}', str(n_lts))}")
    ranked = sorted((it for it in items if it["rank"].strip() not in ("", "-")), key=lambda it: int(it["rank"]))
    for k, it in enumerate(ranked, 1):
        lf = ", ".join(f"`{lift_path(x)[1]}` ({x.partition(':')[0].split('/')[-1]})"
                       + (" **MISSING**" if x in missing_lift else "") for x in split_list(it["lift"])) or "none in Verify"
        tags = ", ".join(uniq([it["status"]] + split_list(it["gap"]) + split_list(it["issue"])))
        L.append(f"{k}. **{it['id']} {it['old']}** ({tags}). Target: {it['ask']} Lift: {lf}.")
    L.append("")
    prot = sorted(protected)
    L.append(f"**Protected Verify files ({len(prot)}):** they back a `partial` / `lost` story or an untagged row, through "
             "a lift target or a ledger `new_names` replacement (Verify names cited only in a reason are not tracked). " + ", ".join(f"`{os.path.basename(p)[:-5]}`" for p in prot) + ".")
    L.append("")
    chk = [f"Audit names cited {len(cited)}, missing at `{sha}` {len(missing_audit)}"
           + (f" ({', '.join(sorted(missing_audit))})" if missing_audit else "")
           + f", not in a `*Promises` bundle {len(unbundled)}" + (f" ({', '.join(sorted(unbundled))})" if unbundled else ""),
           f"Verify lift targets {len(lifts)}, missing {len(missing_lift)}"
           + (f" ({', '.join(sorted(missing_lift))})" if missing_lift else ""),
           f"bundled promises not yet judged {len(uncited)}" + (f" (**{', '.join(uncited)}**)" if uncited else "")]
    L.append("**Checks:** " + "; ".join(chk) + ".")
    text = "\n".join(L) + "\n"
    n = text.count("\n")
    if n > MAX_LINES:
        raise SystemExit(f"STATUS would be {n} lines (> {MAX_LINES})")
    if out_path:
        with open(out_path, "w", encoding="utf-8") as fh:
            fh.write(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
