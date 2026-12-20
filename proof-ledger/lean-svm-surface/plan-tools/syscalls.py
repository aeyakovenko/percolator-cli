#!/usr/bin/env python3
"""List the syscalls (call imm with src=0, murmur3 hash of the name) used by sBPF .so files."""
import struct, glob, collections, sys


def murmur(data, seed=0):
    c1, c2 = 0xcc9e2d51, 0x1b873593
    h = seed
    n = len(data)
    M = 0xffffffff
    for i in range(0, n // 4 * 4, 4):
        k = struct.unpack_from('<I', data, i)[0]
        k = (k * c1) & M; k = ((k << 15) | (k >> 17)) & M; k = (k * c2) & M
        h ^= k; h = ((h << 13) | (h >> 19)) & M; h = (h * 5 + 0xe6546b64) & M
    t = data[n // 4 * 4:]
    k = 0
    for j, b in enumerate(t):
        k |= b << (8 * j)
    if t:
        k = (k * c1) & M; k = ((k << 15) | (k >> 17)) & M; k = (k * c2) & M; h ^= k
    h ^= n; h ^= h >> 16; h = (h * 0x85ebca6b) & M; h ^= h >> 13; h = (h * 0xc2b2ae35) & M; h ^= h >> 16
    return h


names = ("sol_log_ sol_log_64_ sol_log_compute_units_ sol_log_pubkey sol_memcpy_ sol_memset_ sol_memcmp_ "
         "sol_memmove_ sol_sha256 sol_keccak256 sol_blake3 sol_secp256k1_recover sol_get_clock_sysvar "
         "sol_get_rent_sysvar sol_set_return_data sol_get_return_data sol_create_program_address "
         "sol_try_find_program_address sol_invoke_signed_c sol_invoke_signed_rust abort sol_panic_ "
         "sol_get_stack_height sol_remaining_compute_units").split()
tab = {murmur(n.encode()): n for n in names}
used = collections.defaultdict(set)
files = sorted(glob.glob(sys.argv[1] + '/*.so'))
for f in files:
    b = open(f, 'rb').read()
    t, fl, off, va, pa, fs, ms, al = struct.unpack_from('<IIQQQQQQ', b, 64)
    text = b[off:off + fs]
    for i in range(0, len(text), 8):
        op, regs = text[i], text[i + 1]
        imm = struct.unpack_from('<I', text, i + 4)[0]
        if op == 0x85 and (regs >> 4) == 0:
            used[tab.get(imm, hex(imm))].add(f.split('/')[-1].replace('.so', ''))
print(len(files), 'files')
for k, v in sorted(used.items()):
    print(k, len(v), ','.join(sorted(v)))
