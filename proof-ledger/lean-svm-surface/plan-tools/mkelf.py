#!/usr/bin/env python3
"""Build valid lean-svm-profile sBPF v3 ELFs (no rodata) from a prefix of a real .text, and emit Lean
ByteArray array literals for a kernel readback scaling probe. Usage: mkelf.py SRC.so OUTDIR SIZES..."""
import struct, sys

src, outdir, sizes = sys.argv[1], sys.argv[2], [int(s) for s in sys.argv[3:]]
b = open(src, 'rb').read()
t, fl, off, va, pa, fs, ms, al = struct.unpack_from('<IIQQQQQQ', b, 64)
text_all = b[off:off + fs]
shoff0 = struct.unpack_from('<Q', b, 40)[0]
shdrs0 = bytearray(b[shoff0:shoff0 + 192])
shstr = b'\x00.text\x00.shstrtab\x00'
al8 = lambda x: (x + 7) // 8 * 8
for n in sizes:
    n = n // 8 * 8
    text = text_all[:n]
    shstr_off = al8(120 + n)
    shoff = al8(shstr_off + len(shstr))
    ehdr = bytearray(b[:64]); struct.pack_into('<Q', ehdr, 40, shoff)
    phdr = bytearray(b[64:120]); struct.pack_into('<QQ', phdr, 32, n, n)
    sh = bytearray(shdrs0)
    struct.pack_into('<Q', sh, 64 + 32, n)              # .text sh_size
    struct.pack_into('<Q', sh, 128 + 24, shstr_off)     # .shstrtab sh_offset
    struct.pack_into('<Q', sh, 128 + 32, len(shstr))    # .shstrtab sh_size
    elf = bytes(ehdr + phdr) + text + bytes(shstr_off - 120 - n) + shstr + bytes(shoff - shstr_off - len(shstr)) + bytes(sh)
    assert len(elf) == shoff + 192
    k = n // 1024
    lit = lambda bs: '⟨#[' + ','.join(str(x) for x in bs) + ']⟩'
    open(f'{outdir}/Rb{k}.lean', 'w').write(
        'import Proto.Elf\nset_option maxRecDepth 200000\nset_option maxHeartbeats 0\nnamespace Proto.Rb%d\n'
        'def ELF : ByteArray := %s\ndef TEXT : ByteArray := %s\n'
        'theorem readback : (verifyCertifiedElfBytes ELF TEXT ByteArray.empty).isOk = true := by decide +kernel\n'
        'end Proto.Rb%d\n' % (k, lit(elf), lit(text), k))
    print(n, len(elf))
