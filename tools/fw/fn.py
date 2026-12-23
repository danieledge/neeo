# find function start (push {..., lr}) before a literal pool address, and disassemble through
import sys,struct
sys.argv_keep=sys.argv
exec(open(__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'tools/fw/thumbdis.py')).read().rsplit('dis(int',1)[0])
def refs_code(lit):
    # find ldr pc-relative instructions loading literal at addr lit
    out=[]
    for a in range(max(BASE,lit-4096)&~1, lit, 2):
        o=a-BASE; w=struct.unpack_from('<H',d,o)[0]
        if w>>11==0b01001:
            t=((a+4)&~3)+(w&0xff)*4
            if t==lit: out.append(a)
        elif w==0xf8df:
            w2=struct.unpack_from('<H',d,o+2)[0]
            if ((a+4)&~3)+(w2&0xfff)==lit: out.append(a)
    return out
if __name__=='__main__':
    for x in sys.argv[1:]:
        print(hex(int(x,16)),[hex(r) for r in refs_code(int(x,16))])
