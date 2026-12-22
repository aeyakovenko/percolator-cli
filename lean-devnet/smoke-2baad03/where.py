"""where.py: distance of every missed broken jump to the nearest instruction that differs between old and new"""
import re,difflib,subprocess,struct
src=open('code.py').read().split("a,b=text(")[0]; exec(src)
F='/home/ubuntu/build-tree/'; miss={}
for l in open('ctl3.txt').read().split('RETRY')[1].split('\n'):
    m=re.match(r'(\S+) seed (\d+) .*instruction (\d+) .*different 0$',l)
    if m: miss.setdefault(m.group(1),[]).append(int(m.group(3)))
for p,ix in miss.items():
    d={'oracle_amm_matcher':'frozen-b998084','insurance_module':'frozen-531bc4d','limit_matcher':'frozen-2baad03'}.get(p,'frozen-f65956b')
    a,b=text(F+'frozen-0406e88/'+p+'.so'),text(F+d+'/'+p+'.so')
    s=difflib.SequenceMatcher(None,a,b,autojunk=False); ch=[(o[3],max(o[4],o[3]+1)) for o in s.get_opcodes() if o[0]!='equal']
    print(p,'changed blocks',len(ch),'new instr changed',sum(o[4]-o[3] for o in s.get_opcodes() if o[0]!='equal'),'of',len(b))
    for i in sorted(set(ix)):
        print('   missed',i,'nearest change',min(0 if x<=i<y else min(abs(i-x),abs(i-y+1)) for x,y in ch))
        for j in range(i-4,i+3): print('        ',j,hex(b[j][0]),'dst r%d src r%d'%(b[j][1]&15,b[j][1]>>4),b[j][2] and int.from_bytes(b[j][2],'little',signed=True), b[j][3] and int.from_bytes(b[j][3],'little',signed=True)) if min(0 if x<=i<y else min(abs(i-x),abs(i-y+1)) for x,y in ch)<40 else None
