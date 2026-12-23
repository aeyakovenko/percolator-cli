import sys
d={}
for f in sys.argv[1:]:
    for l in open(f,errors='replace'):
        if 'E12T\t' not in l: continue
        _,n,a,b,k=l[l.index('E12T'):].rstrip('\n').split('\t'); e=d.setdefault((f,k),[0,1<<70,0]); e[0]=max(e[0],int(n)); e[1]=min(e[1],int(a)); e[2]=max(e[2],int(b))
# every test of a run prints the tallies of the whole process, so within a file the largest count is the total; files are added
t={}
for (f,k),(n,a,b) in d.items(): e=t.setdefault(k,[0,1<<70,0]); e[0]+=n; e[1]=min(e[1],a); e[2]=max(e[2],b)
for k in sorted(t): print(f'{t[k][0]:>9}  {t[k][1]}..{t[k][2]}  {k}')
