/* fwd.c: stand-in for Percolator in the tests: sends data[20..] to the program at account 4, with the accounts and flags listed in data[2..]. Not a program for any network */
typedef unsigned char u8; typedef unsigned int u32; typedef unsigned long long u64;
typedef struct { u8 *key; u8 w, s; } Meta; typedef struct { u8 *prog; Meta *m; u64 n; u8 *d; u64 l; } Ix;
typedef struct { u8 *key; u64 *lam; u64 len; u8 *data; u8 *owner; u64 rent; u8 s, w, x; } Info;
extern u64 sol_invoke_signed_c(const Ix *, const Info *, int, const void *, int);
static __attribute__((always_inline)) void cp(Info *x, const Info *y) { volatile u64 *d = (u64 *)x; const u64 *s = (const u64 *)y; for (int i = 0; i < 7; i++) d[i] = s[i]; }
u64 entrypoint(u8 *p) {
  u64 n = *(u64 *)p; p += 8; Info a[12]; if (n > 12) return 1;
  for (u64 i = 0; i < n; i++) { if (p[0] != 255) { cp(&a[i], &a[p[0]]); p += 8; continue; } a[i].s = p[1]; a[i].w = p[2]; a[i].x = p[3]; a[i].key = p + 8; a[i].owner = p + 40; a[i].lam = (u64 *)(p + 72); a[i].len = *(u64 *)(p + 80); a[i].data = p + 88; u64 e = 88 + a[i].len + 10240; e = (e + 7) & ~7ull; a[i].rent = *(u64 *)(p + e); p += e + 8; }
  u64 l = *(u64 *)p; u8 *d = p + 8; if (l < 20 || n < 6) return 2; u64 k = d[1]; if (k > 8) return 3; Meta m[8]; Info in[9];
  for (u64 i = 0; i < k; i++) { u8 j = d[2 + 2 * i], f = d[3 + 2 * i]; if (j >= n) return 4; m[i].key = a[j].key; m[i].w = f & 1; m[i].s = f >> 1; cp(&in[i], &a[j]); }
  cp(&in[k], &a[4]); Ix x = { a[4].key, m, k, d + 20, l - 20 }; return sol_invoke_signed_c(&x, in, k + 1, 0, 0);
}
