# sum22.py <files>: the tallies of one run each. Every test thread prints the tally of the whole process, so the largest count of a line is the total; adding them up would count up to three times
import sys,re
t={}
for f in sys.argv[1:]:
    u={}
    for l in open(f,errors='replace'):
        m=re.search(r'E12T\t(\d+)\t(\d+)\t(\d+)\t(.*)',l)
        if m: n,a,b,k=m.groups(); u[k]=max(u.get(k,(0,0,0)),(int(n),int(a),int(b)))
    for k,(n,a,b) in u.items(): e=t.setdefault(k,[0,1<<64,0]); e[0]+=n; e[1]=min(e[1],a); e[2]=max(e[2],b)
for k in sorted(t): n,a,b=t[k]; print(f'{n:>9}  {str(a)+".."+str(b) if b else "":14} {k}')
