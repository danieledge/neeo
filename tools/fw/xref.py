import sys,struct,re
BASE=0x080E0000
d=open(__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin'),'rb').read()
for name in sys.argv[1:]:
    for m in re.finditer(re.escape(name.encode())+b'\0',d):
        o=m.start()
        if o>0 and d[o-1]!=0: continue
        a=BASE+o
        refs=[BASE+i for i in range(0,len(d)-3,2) if d[i:i+4]==struct.pack('<I',a)]
        print(name,hex(a),[hex(r) for r in refs])
