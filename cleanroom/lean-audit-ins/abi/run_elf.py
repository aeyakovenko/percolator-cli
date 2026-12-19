#!/usr/bin/env python3
"""run_elf.py: run the AnTT ABI case sets on the real (frozen) InsuranceModule ELFs in the local LiteSVM harness and
save each case's input and outcome (status, error, post accounts, resolved keys) to raw/<set>.json."""
import json, os, subprocess, sys, tempfile
H = "/home/ubuntu/build-tree/svm-antt-sbf/tools/sbpf/harness/target/release/sbpf-harness"
C = "/home/ubuntu/build-tree/perc-showcase/tools/sbpf/cases/"
SETS = {"ins-cpi-r16": "frozen-85709e4", "ins-cpi-up": "frozen-5803a0d", "ins-cpi-032604b": "frozen-032604b",
        "ins-subset": "frozen-85709e4", "ins-subset@032604b": "frozen-032604b"}
for name, fz in SETS.items():
    spec = json.load(open(C + name.split("@")[0] + ".json"))
    out = []
    for case in spec["cases"]:
        fx = dict(case, features=spec.get("features", "mainnet"), program=f"/home/ubuntu/build-tree/{fz}/insurance_module.so")
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
            json.dump(fx, f); p = f.name
        r = subprocess.run(["nice", H, p], capture_output=True, text=True); os.unlink(p)
        if r.returncode: sys.exit(f"{name}/{case['name']}: harness failed {r.stderr[-400:]}")
        o = json.loads(r.stdout)
        out.append({"case": case, "out": {k: o[k] for k in ("status", "err", "accounts", "keys", "program_id", "clock")}})
    json.dump(out, open(f"raw/{name}.json", "w"))
    print(name, len(out), sum(1 for x in out if x["out"]["status"] == "ok"), "ok")
