import re,collections,sys
S=collections.defaultdict(lambda:collections.defaultdict(set))
for l in open(sys.argv[1]):
    m=re.match(r"  \[(\w+)\] (.*?) \| (\d+) accounts, sub (\d+) \| (\d+) \| (.*?) \| (.*?)  x\d+",l)
    if m: p,lab,n,sub,i,who,res=m.groups(); S[(p,' '.join(lab.split()))][(int(i),re.sub(r'token \S*[^A-Za-z0-9 ]\S* ','token ',re.sub(r' +',' ',re.sub(r'\(@9;','unknown',who))))].add(res)
print("0 lamports on one account of a call that otherwise works. position:owner, first bytes, size. System-owned accounts are left out (all still accepted).")
for k,v in sorted(S.items()):
    f=lambda t:'; '.join(f"{i}:{w}" for (i,w),r in sorted(v.items()) if t(r) and not w.startswith('system'))
    new=f(lambda r:'OK -> AccountNotRentExempt' in r); late=f(lambda r:'OK -> AccountNotRentExempt' not in r and any(x.endswith('-> AccountNotRentExempt') for x in r)); ok=f(lambda r:'OK -> OK' in r)
    print(k[0],k[1]); 
    for t,x in (('refused now',new),('refused by a program it calls (the called programs are the new files on both sides), or refused before too',late),('still accepted',ok)):
        if x: print('   '+t+': '+x)
