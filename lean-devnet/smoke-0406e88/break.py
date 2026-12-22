#!/usr/bin/env python3
"""break.py <new.so> <out.so> <old imm> <new imm>: controls for diff.rs. Changes every 32-bit immediate <old imm> in a COPY of the file."""
import struct, sys
b = bytearray(open(sys.argv[1], "rb").read()); a, c = (struct.pack("<I", int(x, 0)) for x in sys.argv[3:5])
h = [i for i in range(0, len(b) - 8, 8) if b[i + 4:i + 8] == a]
for i in h: b[i + 4:i + 8] = c
open(sys.argv[2], "wb").write(b); print(len(h), "sites changed")
