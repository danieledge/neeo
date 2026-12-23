import struct,re,collections
d=open(__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin'),'rb').read()
BASE=0x080E0000
# all C strings identifier-like in GUI area
strs={}
for m in re.finditer(rb'(?<=\x00)([A-Za-z\[][A-Za-z0-9_.\-\[\]]{1,40})\x00',d):
    strs[BASE+m.start(1)]=m.group(1).decode()
# literal words -> string
lit={}
for i in range(0,len(d)-3,4):
    v=struct.unpack_from('<I',d,i)[0]
    if v in strs: lit[BASE+i]=v
# pc-relative loads
uses=collections.defaultdict(list)  # func -> [(addr,str)]
def fstart(a):
    o=a-BASE
    for k in range(o,max(o-6000,0),-2):
        w=struct.unpack_from('<H',d,k)[0]
        if (w&0xff00)==0xb500 or w==0xe92d: return BASE+k
    return 0
for a in range(BASE,BASE+0x8ce00,2):
    o=a-BASE; w=struct.unpack_from('<H',d,o)[0]; t=None
    if w>>11==0b01001: t=((a+4)&~3)+(w&0xff)*4
    elif w==0xf8df or (w&0xff7f)==0xf85f:
        w2=struct.unpack_from('<H',d,o+2)[0]
        if (w>>7)&1 or w==0xf8df: t=((a+4)&~3)+(w2&0xfff)
    if t in lit: uses[fstart(a)].append((a,strs[lit[t]]))
import sys
want=set(sys.argv[1:])
for f in sorted(uses):
    names=[s for _,s in uses[f]]
    if want and not (want&set(names)): continue
    seen=[];[seen.append(n) for n in names if n not in seen]
    if len(seen)>=3: print(hex(f),len(seen),' '.join(seen)); print()
