#!/usr/bin/env python3
"""run_elf.py: run the AnTT Core case set's RefreshLeg (op 10) cases on the frozen Lean Core ELFs in the local LiteSVM
harness; save each case's input and outcome to raw/<elf>.json (copied from lean-audit-ins/abi/run_elf.py)."""
import json, os, subprocess, sys, tempfile
H = "/home/ubuntu/build-tree/svm-antt-sbf/tools/sbpf/harness/target/release/sbpf-harness"
ELFS = {"85709e4": "frozen-85709e4", "5803a0d": "frozen-5803a0d", "032604b": "frozen-032604b"}
spec = json.load(open("cases-tr.json"))
cases = [c for c in spec["cases"] if c["name"].startswith("tr-")]
for name, fz in ELFS.items():
    out = []
    for case in cases:
        fx = dict(case, features=spec.get("features", "mainnet"), program=f"/home/ubuntu/build-tree/{fz}/percolator.so")
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
            json.dump(fx, f); p = f.name
        r = subprocess.run(["nice", H, p], capture_output=True, text=True); os.unlink(p)
        if r.returncode: sys.exit(f"{name}/{case['name']}: harness failed {r.stderr[-400:]}")
        o = json.loads(r.stdout)
        out.append({"case": case, "out": {k: o[k] for k in ("status", "err", "accounts", "keys", "program_id", "clock")}})
    json.dump(out, open(f"raw/tr-{name}.json", "w"))
    print(name, len(out), sum(1 for x in out if x["out"]["status"] == "ok"), "ok")
