import sys
t={}
for f in sys.argv[1:]:
    for l in open(f,errors='replace'):
        if l.startswith('G20T\t'): _,n,a,b,k=l.rstrip('\n').split('\t'); e=t.setdefault(k,[0,1<<64,0]); e[0]+=int(n); e[1]=min(e[1],int(a)); e[2]=max(e[2],int(b))
for k in sorted(t): n,a,b=t[k]; print(f'{n:>9}  {str(a)+".."+str(b) if b else "":14} {k}')
