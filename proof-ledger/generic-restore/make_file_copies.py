#!/usr/bin/env python3
"""Build filing copies under file/ (ready for `gh issue create -t TITLE -F file/Bk.md` / `gh issue comment -F`):
strip the <!-- … --> marker lines and the `## ` title line (titles go to file/TITLES.tsv), and check
sizes (body < 60,000 chars, title < 250). Usage: python3 make_file_copies.py
"""
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'file')
BODY_MAX, TITLE_MAX = 60000, 250


def strip_markers(text):
    lines = [l for l in text.split('\n') if not re.match(r'^\s*<!--.*-->\s*$', l)]
    return re.sub(r'\n{3,}', '\n\n', '\n'.join(lines)).strip() + '\n'


def split_title(text):
    first, rest = text.split('\n', 1)
    assert first.startswith('## '), first
    return first[3:].strip(), rest.lstrip('\n')


def main():
    os.makedirs(OUT, exist_ok=True)
    titles, ok = [], True
    sources = [(f'B{i}', f'B{i}.md') for i in range(1, 7)] + [('LSVM', 'LSVM-composed-step.md')]
    for name, src in sources:
        title, body = split_title(open(os.path.join(HERE, src)).read())
        body = strip_markers(body)
        open(os.path.join(OUT, name + '.md'), 'w').write(body)
        titles.append((name, title))
        print(f'{name}: body {len(body)} chars, title {len(title)} chars')
        ok &= len(body) < BODY_MAX and len(title) < TITLE_MAX
    com = open(os.path.join(HERE, 'COMMENTS.md')).read()
    i200 = com.index('## 1. Umbrella comment')
    i247 = com.index('## 2. Comment on')
    for name, part in (('COMMENT200', com[i200:i247]), ('COMMENT247', com[i247:])):
        body = strip_markers(part.split('\n', 1)[1])
        open(os.path.join(OUT, name + '.md'), 'w').write(body)
        print(f'{name}: body {len(body)} chars')
        ok &= len(body) < BODY_MAX
    with open(os.path.join(OUT, 'TITLES.tsv'), 'w') as fh:
        fh.write('file\ttitle\n')
        for n, t in titles:
            fh.write(f'{n}.md\t{t}\n')
    for fn in os.listdir(OUT):
        if fn.endswith('.md'):
            assert '<!--' not in open(os.path.join(OUT, fn)).read(), fn
    if not ok:
        sys.exit('size check failed')
    print('size checks ok')


if __name__ == '__main__':
    main()
