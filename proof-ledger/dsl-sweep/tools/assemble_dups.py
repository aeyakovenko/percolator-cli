import sys
head, summ, body, small, out = sys.argv[1:6]
h = open(head).read()
s = open(small).read()
tbl, _, drafts = s.partition('\n\n')
h = h.replace('SUMMARY_TABLE', open(summ).read().strip()).replace('SMALL_TABLE', tbl.strip())
h = h.replace('Each draft: copies (cluster id from `data/clusters.tsv`)',
              'Issue title = `[dup] ` + the heading text (without the id). Each draft: copies (cluster id from `data/clusters.tsv`)')
b = open(body).read()
open(out, 'w').write(h + b + '\n## Small-dup drafts (one per program)\n\n' + drafts)
