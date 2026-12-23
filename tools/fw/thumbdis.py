import sys, struct
from capstone import *
BASE=0x080E0000
d=open(__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin'),'rb').read()
md=Cs(CS_ARCH_ARM,CS_MODE_THUMB|CS_MODE_MCLASS); md.skipdata=True
def cstr(a):
    o=a-BASE
    if 0<=o<len(d):
        e=d.find(b'\0',o)
        s=d[o:e]
        if 2<len(s)<120 and all(32<=c<127 for c in s): return s.decode()
def dis(start,end):
    for i in md.disasm(d[start-BASE:end-BASE],start):
        extra=''
        if 'pc' in i.op_str and i.mnemonic.startswith('ldr') and '#' in i.op_str:
            try:
                off=int(i.op_str.split('#')[1].rstrip(']'),0)
                a=((i.address+4)&~3)+off
                v=struct.unpack_from('<I',d,a-BASE)[0]
                extra=f'  ; =0x{v:08x}'
                s=cstr(v)
                if s: extra+=f' "{s}"'
            except Exception as e: pass
        print(f'{i.address:08x}: {i.mnemonic:8s} {i.op_str}{extra}')
dis(int(sys.argv[1],16),int(sys.argv[2],16))
