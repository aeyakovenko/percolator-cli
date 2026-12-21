#!/usr/bin/env python3
"""Make cross-repo references unambiguous in the generic-restore drafts (they are filed in percolator-lean,
where a bare #N links to percolator-lean):
  lean-svm issues            -> aeyakovenko/lean-svm#N
  lean-svm#128 items         -> "aeyakovenko/lean-svm#128 item N" / bare "item N" (no # on the item number)
  bare #N                    -> left alone (percolator-lean issues only)
Idempotent. Usage: python3 normalize_refs.py FILE...
"""
import re
import sys

ITEMS = '3|6|10|11|12|15|17|19|22|24|34|35|37|38'
LSVM_ISSUES = '124|127|137|138|139|140|141|143|144|149|150|151|152|160|166'

RULES = [
    (re.compile(r'Items? #(\d+) \+ #(\d+)'), r'aeyakovenko/lean-svm#128 items \1 + \2'),
    (re.compile(r'(?<![\w/#-])#128 \**#(\d+)\**'), r'aeyakovenko/lean-svm#128 item \1'),
    (re.compile(r'(?<![\w/])lean-svm#'), 'aeyakovenko/lean-svm#'),
    (re.compile(r'aeyakovenko/lean-svm#128 (?:item )?\*\*#(\d+)\*\*'), r'aeyakovenko/lean-svm#128 item \1'),
    (re.compile(r'aeyakovenko/lean-svm#128 (?:item )?#(\d+)'), r'aeyakovenko/lean-svm#128 item \1'),
    (re.compile(r'(?<![\w/#-])\*\*#(' + ITEMS + r')\*\*'), r'**item \1**'),
    (re.compile(r'(?<![\w/#-])#(' + ITEMS + r')\b'), r'item \1'),
    (re.compile(r'(?<![\w/#-])\*\*#(' + LSVM_ISSUES + r')\*\*'), r'**aeyakovenko/lean-svm#\1**'),
    (re.compile(r'(?<![\w/#-])#(' + LSVM_ISSUES + r')\b'), r'aeyakovenko/lean-svm#\1'),
    (re.compile(r'(aeyakovenko/)+lean-svm#'), 'aeyakovenko/lean-svm#'),
]


def normalize(text):
    for rx, sub in RULES:
        text = rx.sub(sub, text)
    return text


if __name__ == '__main__':
    for fn in sys.argv[1:]:
        s = open(fn).read()
        t = normalize(s)
        if t != s:
            open(fn, 'w').write(t)
            print('normalized', fn)
