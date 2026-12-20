#!/usr/bin/env python3
"""Generate per-node kernel probe files: one theorem per node. usage: gennodes.py OUT.lean START COUNT MODE
MODE=data: tables/outs/facts supplied as reified data; MODE=kernel: tables built in the kernel."""
import sys
out, start, count, mode = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
tbl = 'insTbl' if mode == 'data' else '(LowerABIEndToEnd.buildABITables insCtx)'
outs = 'insOutsD' if mode == 'data' else '(helperOutSummaries insP insNF)'
L = ['import Probe.InsTbl',
     'open LeanSVM LeanSVM.Compiler LeanSVM.Compiler.LowerTrace LeanSVM.Compiler.LowerRegFacts',
     'open LeanSVM.Compiler.LowerNarrowMask LeanSVM.Compiler.LowerABIEndToEnd',
     'set_option maxHeartbeats 0', 'set_option maxRecDepth 400000',
     'set_option profiler true', 'set_option Elab.async false', 'set_option profiler.threshold 50']
stride = int(sys.argv[5]) if len(sys.argv) > 5 else 1
for k in range(start, start + count * stride, stride):
    L.append(f'theorem node_{k} : ((insNodes.drop {k}).take 1).all '
             f'(checkCursorScratchNodeCertWithTbl {tbl} {outs} insRF insNF insCtx) = true := by decide +kernel')
open(out, 'w').write('\n'.join(L) + '\n')
