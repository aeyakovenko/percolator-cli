"""limit30.py <in> <out> <999|1001|ge>: the new check with another constant, or with >= in place of >"""
import struct, sys
b = bytearray(open(sys.argv[1], 'rb').read()); po, = struct.unpack_from('<Q', b, 32); n, = struct.unpack_from('<H', b, 56)
for i in range(n):
    t, fl, off, *_ = struct.unpack_from('<IIQQQQQQ', b, po + 56 * i)
    if fl & 1: lo = off
o = lo + 8 * 4608
assert b[o + 8] == 0x37 and struct.unpack_from('<i', b, o + 12)[0] == 1000 and b[o + 24] == 0x2d
if sys.argv[3] == 'ge': b[o + 24] = 0x3d
else: struct.pack_into('<i', b, o + 12, int(sys.argv[3]))
open(sys.argv[2], 'wb').write(b)
