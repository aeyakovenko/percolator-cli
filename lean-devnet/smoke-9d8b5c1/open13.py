"""open13.py <files>: make structs W, H, S, their fields and methods visible to the sibling modules (in the copies only)"""
import re,sys
for f in sys.argv[1:]:
    s=open(f).read(); s=re.sub(r"(?m)^(pub )?struct (\w+) \{(.*?)\}$",lambda m:"pub(super) struct %s {%s}"%(m[2],re.sub(r"(^|, |,\n *)\s*(\w+): ",r"\1 pub(super) \2: ",m[3],flags=0)),s,flags=re.S|re.M)
    s=re.sub(r"(?m)^enum ","pub(super) enum ",s); s=re.sub(r"(?m)^    fn ","    pub(super) fn ",s); s=re.sub(r" fn o\(&self, h"," pub(super) fn o(&self, h",s); open(f,"w").write(s)
