#!/usr/bin/env python3
"""Rebuild proof-ledger/ledger.tsv (baseline 1fe22d9 + post-1fe22d9 issue closures).

  python3 proof-ledger/build_ledger.py [<head-rev-for-deletion-scan>]   (default origin/main)

(a) sources/headline-1fe22d9.tsv: the NO-REGRESSION.md (gate-1fe22d9) headline set; baseline 1fe22d9.
(b) closing-commit headline theorems of #162-#168 (B_ENTRIES below), baseline = last closing/fix commit;
    #116-#161 headline theorems are already in (a) (issue-map column).
(c) public theorems present at 1fe22d9 and gone (by full name) at <head>, from files deleted or trimmed
    since 1fe22d9, kept when they state a user-flow fact (name regex USERFLOW) or are referenced by name
    at 1fe22d9 from a file that holds an (a)/(b) theorem, or come from a compiled-level (non-Pure*) file
    (all of those are kept). Others (Pure* model helpers) go to ledger-excluded.tsv.
"""
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts"))
import proof_ledger as pl  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
BASE = "1fe22d9"
HEAD = sys.argv[1] if len(sys.argv) > 1 else "origin/main"

ISSUE_STORY = {
    "#162": "winner closes vs AMM on a fronting-enabled market and withdraws profit to wallet (Op23->Op10->Op7)",
    "#163": "insurance LP queued before wind-down withdraws after ResolveMarket (delayed exit on RESOLVED market)",
    "#166": "winner claims after wind-down: ClaimResolved pays in full with zero bad debt; haircut <= recorded bad debt",
    "#167": "buffer LP (kind=1) queues withdrawal, others act during delay, LP withdraws to wallet",
    "#168": "cross-portfolio winner closes one leg vs AMM and withdraws profit while other legs stay open",
}
P = "Percolator.Verify."
B_ENTRIES = {
    ("#166", "2a912a9"): """TypedResolveWinnerClaim.claimResolvedTrace_summary
TypedResolveWinnerClaim.genesis_resolveMarket_claimResolved_zero_debt_full_payout
TypedResolveWinnerClaim.genesis_resolveMarket_claimTrace_winner_haircut_bound
TypedResolveWinnerClaimStep.compiled_claimResolved_payout_effect
TypedResolveWinnerGenesisWitness.concrete_genesis_zero_debt_resolve_witness
TypedResolveWinnerHaircut.resolve_winner_haircut_bound
TypedResolveWinnerHaircut.compiled_sweep_resolved_fields
TypedResolveWinnerHaircut.resolveMarket_winner_haircut_le_uncovered_debt
TypedResolveWinnerHaircut.dispatch_resolveMarket_winner_haircut_le_uncovered_debt
TypedResolveWinnerHaircut.genesis_dispatch_resolveMarket_winner_haircut_le_trace_debt
TypedResolveWinnerMath.single_winner_haircut_le
TypedResolveWinnerMath.multi_winner_haircut_sum_bound
TypedResolveWinnerWitness.concrete_zero_debt_full_payout_witness
TypedResolveWinnerWitness.concrete_nonzero_debt_haircut_witness""",
    ("#167", "dbeb8a9"): """TypedBufDelayedExitEndToEnd.compiled_ins_buf_queue_cumCharged_eq_of_end
TypedBufDelayedExitEndToEnd.buf_delayed_exit_end_to_end
TypedBufDelayedExitGenesis.buf_delayed_exit_from_genesis_other_users
TypedBufDelayedExitWitness.buf_delayed_exit_multi_user_witness
TypedBufDelayedExitWdCore.bufWd_coreCpi
TypedBufDelayedExitWdEnd.bufWd_endToEnd""",
    ("#163", "dcd6e13"): """TypedInsResolvedExitCommitReadback.commitTx_withdraw_spl_vault_debit
TypedInsResolvedExitCommitReadback.commitTx_withdraw_spl_settlement
TypedInsResolvedExitCommitReadback.commitTx_withdraw_spl_pay_lift
TypedInsResolvedExitWitnessDep.stage2_lpB_deposit
TypedInsResolvedExitWitnessSteps3a.stage3a_refresh_winner
TypedInsResolvedExitWitnessSteps3b.stage3b_liquidate_bankrupt""",
    ("#168", "bd627d7"): """TypedWinnerFrontedMultiLegChain.winner_fronted_multiLeg_op23_op10_op7_chain
TypedWinnerFrontedMultiLegDirectChain.winner_fronted_multiLeg_op23_op7_direct_chain
TypedWinnerFrontedMultiLegOp23.op23_oracleAmm_close_both_sides_commit_step
TypedWinnerFrontedMultiLegOp23Core.op23_dispatch_both_sides
TypedWinnerFrontedMultiLegSetup.op7_multiLeg_step_from_realized
TypedWinnerFrontedMultiLegShortWitness.winner_fronted_multiLeg_short_partial_withdraw_witness
TypedWinnerFrontedMultiLegWitness.winner_fronted_multiLeg_long_partial_withdraw_witness""",
}
# 1fe22d9 files of #162/#163 whose every public theorem is a headline row of (b)
B_FILES_AT_BASE = {
    "#162": ["TypedWinnerFrontedChain.lean", "TypedWinnerFrontedWitness.lean"],
    "#163": ["TypedInsResolvedExitEndToEnd.lean", "TypedInsResolvedExitGenesis.lean",
             "TypedInsResolvedExitWitness.lean", "TypedInsResolvedExitWitnessWd.lean"],
}
USERFLOW = re.compile(
    r"custod|owner|payout|pay_|_pay|withdraw|exit|charge|liquidat|liq_|_liq|fee|fresh|buffer|insur|"
    r"_ins|ins_|shortfall|bankrupt|provenance|conserv|transfer|deposit|claim|settle|winddown|resolve|"
    r"adl|firewall|counter|capital|solven|haircut|debt|takeover|close|trade|vault|spl|realize|realise",
    re.I)


def docstring(raw_lines, line):
    """First sentence of the /-- -/ docstring right above `line` (1-based)."""
    i = line - 2
    while i >= 0 and (raw_lines[i].startswith("@[") or not raw_lines[i].strip()):
        i -= 1
    if i < 0 or not raw_lines[i].rstrip().endswith("-/"):
        return ""
    j = i
    while j >= 0 and "/--" not in raw_lines[j]:
        j -= 1
        if i - j > 60:
            return ""
    if j < 0:
        return ""
    txt = " ".join(raw_lines[j:i + 1])
    txt = txt.split("/--", 1)[1].rsplit("-/", 1)[0]
    txt = re.sub(r"\s+", " ", txt).strip()
    m = re.match(r"(.+?[.:])(\s|$)", txt)
    s = (m.group(1) if m else txt)
    return s[:220]


_raw = {}


def raw_lines(rev, path):
    k = (rev, path)
    if k not in _raw:
        _raw[k] = pl.git("show", f"{rev}:{path}").decode(errors="replace").split("\n")
    return _raw[k]


def mk(name, rev, cat, tag, story_hint):
    ix = pl.index(rev)
    d = ix.full.get(name)
    if d is None:
        raise SystemExit(f"not found at {rev}: {name}")
    doc = docstring(raw_lines(rev, d["file"]), d["line"])
    story = "; ".join(x for x in (story_hint, doc) if x) or name.split(".")[-1].replace("_", " ")
    story = story.replace("\t", " ")
    return {"name": name, "category": cat, "issue": tag, "baseline_rev": rev,
            "baseline_loc": f"{d['file'].split('/')[-1]}:{d['line']}", "story": story, "stmt": d["stmt"],
            "deps": pl.fmt_deps(ix.deps(d)), "tdeps_fp": ix.tfp(d), "ctx_fp": pl.ctx_fp(d)}


def main():
    rows, seen = [], set()
    srcs = pl.read_tsv(os.path.join(HERE, "sources", "headline-1fe22d9.tsv"))
    for s in srcs:
        if s["loc_1fe22d9"] == "-":
            continue  # moved before 1fe22d9 (gate report: ABSENT -> TypedMode4BothImDispatch.*, in set)
        tag = s["issues"] if s["issues"] != "-" else "-"
        hint = f"cited by {s['cited_by']}" if s["cited_by"] != "-" else ""
        rows.append(mk(s["name"], BASE, "a", tag, hint))
        seen.add(s["name"])
    bfull = pl.index(BASE).full
    for tag, files in B_FILES_AT_BASE.items():
        for n, d in sorted(bfull.items(), key=lambda kv: (kv[1]["file"], kv[1]["line"])):
            if d["file"].split("/")[-1] in files and n not in seen:
                rows.append(mk(n, BASE, "b", tag, ISSUE_STORY[tag]))
                seen.add(n)
    for (tag, rev), names in B_ENTRIES.items():
        for s in names.split():
            n = P + s
            if n not in seen:
                rows.append(mk(n, rev, "b", tag, ISSUE_STORY[tag]))
                seen.add(n)
    # (c)
    hfull = pl.index(HEAD).full
    head_files = set(pl.lean_files(HEAD))
    ab_files = {f for f in (bfull[r["name"]]["file"] for r in rows if r["name"] in bfull)}
    gone = [(n, d) for n, d in bfull.items() if n not in hfull]
    deleted_files = sorted({d["file"] for _, d in gone if d["file"] not in head_files})
    gone_short = {n.split(".")[-1] for n, _ in gone}
    # references to each gone short name from (a)/(b) files at BASE
    refs = {}
    blobs = pl.read_blobs(BASE, sorted(ab_files))
    tok = re.compile(r"[A-Za-z_][A-Za-z0-9_'.]*")
    for f, raw in blobs.items():
        for t in set(tok.findall(pl.strip_comments(raw))):
            s = t.split(".")[-1]
            if s in gone_short:
                refs.setdefault(s, set()).add(f.split("/")[-1])
    excl = []
    for n, d in sorted(gone, key=lambda kv: (kv[1]["file"], kv[1]["line"])):
        if n in seen:
            continue
        s = n.split(".")[-1]
        own = d["file"].split("/")[-1]
        users = sorted(x for x in refs.get(s, ()) if x != own)
        why = []
        if USERFLOW.search(s):
            why.append("user-flow name")
        if users:
            why.append("used by (a)/(b) files: " + ",".join(users[:4]) + ("..." if len(users) > 4 else ""))
        status = "deleted file" if d["file"] not in head_files else "trimmed file"
        if not own.startswith("Pure"):
            why.append("compiled-level (Typed*) file")
        if why:
            r = mk(n, BASE, "c", "-", f"[{status}; {'; '.join(why)}]")
            rows.append(r)
            seen.add(n)
        else:
            excl.append((n, f"{own}:{d['line']}", status))
    hdr = ["name", "category", "issue", "baseline_rev", "baseline_loc", "story", "stmt", "deps", "tdeps_fp", "ctx_fp"]
    with open(os.path.join(HERE, "ledger.tsv"), "w", encoding="utf-8") as fh:
        fh.write(f"# proof ledger, built by proof-ledger/build_ledger.py against deletion head {pl.git('rev-parse', '--short=7', HEAD).decode().strip()}\n")
        fh.write(f"# deleted files since {BASE}: {' '.join(x.split('/')[-1] for x in deleted_files)}\n")
        fh.write("\t".join(hdr) + "\n")
        for r in rows:
            fh.write("\t".join(r[h] for h in hdr) + "\n")
    with open(os.path.join(HERE, "ledger-excluded.tsv"), "w", encoding="utf-8") as fh:
        fh.write("# public theorems gone since 1fe22d9 that are NOT in the ledger: no user-flow name and not referenced by an (a)/(b) file\n")
        fh.write("name\tbaseline_loc\tfile_status\n")
        for e in excl:
            fh.write("\t".join(e) + "\n")
    from collections import Counter
    print(Counter(r["category"] for r in rows), "excluded", len(excl))


if __name__ == "__main__":
    main()
