"""Which unreachable theorems in Compiler/SBPF are soundness/spec theorems of LIVE certify-path code?"""
import json, os, re, collections
D = os.path.dirname(os.path.abspath(__file__))
G = json.load(open(os.path.join(D, 'out/graph.json')))
ch = G['chunks']; M = G['modules']
chain = set(json.load(open(os.path.join(D, 'out/final-cons.json')))['chain'])
by_file = collections.defaultdict(list)
for i, c in enumerate(ch):
    by_file[c['file']].append(i)
src_cache = {}
def stmt(i):
    c = ch[i]
    p = M[c['file']]['path']
    if p not in src_cache:
        src_cache[p] = open(p, encoding='utf-8', errors='replace').read().split('\n')
    L = src_cache[p]
    ids = sorted(by_file[c['file']], key=lambda j: ch[j]['line'])
    k = ids.index(i)
    end = ch[ids[k + 1]]['line'] - 1 if k + 1 < len(ids) else len(L)
    text = '\n'.join(L[c['line'] - 1:end])
    m = re.search(r':=\s*(by\b|$)|:= by|\bwhere\b', text)
    return text[:m.start()] if m else text[:600]
def svmcomp(f):
    return f.startswith('LeanSVM.Compiler.') or f.startswith('LeanSVM.SBPF.')
live_code = {}
for i in chain:
    c = ch[i]
    if svmcomp(c['file']) and c['kind'] in ('def', 'abbrev', 'opaque') and c['names']:
        live_code[c['names'][0].split('.')[-1]] = i
STAGE = re.compile(r'^(validate|check|emit|assemble|lower|encode|build|regAlloc|codegen|optimize|compile|link|layout|elf|mkElf|writeElf)', re.I)
hits = []
for i, c in enumerate(ch):
    if i in chain or not svmcomp(c['file']) or c['kind'] not in ('theorem', 'lemma') or not c['names']:
        continue
    nm = c['names'][0].split('.')[-1]
    why = None
    m = re.match(r'(.+?)_(sound|correct|spec|refines\w*|complete|ok|exact|faithful|preserves\w*)$', nm)
    if m and m.group(1) in live_code:
        why = 'name:' + m.group(1)
    else:
        s = stmt(i)
        toks = set(re.findall(r"[A-Za-z_][\w']*", s))
        stage_live = sorted(t for t in toks if t in live_code and STAGE.match(t))
        if stage_live:
            why = 'stmt:' + ','.join(stage_live[:4])
    if why:
        hits.append((c['loc'], c['file'], c['line'], c['names'][0], why))
prev = os.path.join(D, 'out/stage-soundness-unreached.tsv')
if os.path.exists(prev):
    seen = {(h[1], h[2]) for h in hits}
    for line in list(open(prev))[1:]:
        a = line.rstrip('\n').split('\t')
        if (a[1], int(a[2])) not in seen:
            hits.append((int(a[0]), a[1], int(a[2]), a[3], a[4]))
hits.sort(key=lambda t: -t[0])
by = collections.Counter(); byn = collections.Counter()
for h in hits:
    by[h[1]] += h[0]; byn[h[1]] += 1
print('hits', len(hits), 'loc', sum(h[0] for h in hits))
for f, l in by.most_common(25):
    print('  %-50s %5d LOC %4d thms' % (f, l, byn[f]))
with open(os.path.join(D, 'out/stage-soundness-unreached.tsv'), 'w') as f:
    f.write('loc\tmodule\tline\tname\twhy\n')
    for h in hits:
        f.write('%d\t%s\t%d\t%s\t%s\n' % h)
for h in hits[:30]:
    print(h)
