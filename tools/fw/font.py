import struct,sys
from PIL import Image,ImageDraw,ImageFont
def load(path):
    d=open(path,'rb').read()
    n,h,asc,sp,idx=struct.unpack_from('>HHHHH',d,0)
    woff,koff=struct.unpack_from('>II',d,10); kn=struct.unpack_from('>H',d,18)[0]
    base=koff+2*n
    g={}
    ents=[struct.unpack_from('>HI',d,idx+6*i) for i in range(n)]
    for i,(cp,off) in enumerate(ents):
        w=d[woff+i]
        g[cp]=(w,d[base+off:base+off+w*h])
    return dict(n=n,h=h,asc=asc,sp=sp,kn=kn,glyphs=g,size=len(d),woff=woff,base=base,ents=ents)
def glyph_img(f,cp,colmajor=False):
    w,b=f['glyphs'][cp]; h=f['h']
    if w==0 or len(b)<w*h: return Image.new('L',(max(w,1),h),0)
    if colmajor: return Image.frombytes('L',(h,w),b).transpose(Image.TRANSPOSE)
    return Image.frombytes('L',(w,h),b)
if __name__=='__main__':
    f=load(sys.argv[1]); out=sys.argv[2]; cols=int(sys.argv[3]) if len(sys.argv)>3 else 10
    cps=sorted(f['glyphs']); print(sys.argv[1],'glyphs',f['n'],'height',f['h'],'f4',f['asc'],'spacing',f['sp'],'kern',f['kn'])
    print(' '.join('%04x'%c for c in cps))
    mw=max(w for w,_ in f['glyphs'].values()); cw=max(mw,48)+16; ch=f['h']+30
    rows=(len(cps)+cols-1)//cols
    im=Image.new('RGB',(cols*cw,rows*ch),(24,24,28)); dr=ImageDraw.Draw(im)
    font=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',13)
    for i,cp in enumerate(cps):
        x=(i%cols)*cw; y=(i//cols)*ch
        gi=glyph_img(f,cp); w=gi.size[0]
        im.paste(Image.merge('RGB',(gi,gi,gi)),(x+(cw-w)//2,y+4))
        lab=('#%04x'%cp) if cp>0x7e else ('%04x %s'%(cp,chr(cp)))
        dr.text((x+cw//2,y+f['h']+8),lab,fill=(255,190,80),font=font,anchor='mt')
        dr.rectangle((x,y,x+cw-1,y+ch-1),outline=(50,50,58))
    im.save(out); print('saved',out,im.size)
