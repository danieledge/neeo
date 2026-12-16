"""Gate A: rebuild the stock ROMFS and the whole stock image from parsed parts; must be byte-identical."""
import sys, hashlib, subprocess
from neeofw import Image, Romfs, cksum
ok = True
for name in sys.argv[1:]:
    raw = open(name, 'rb').read()
    img = Image(raw)
    rom = img.romfs()
    stock_rom = raw[img.rom_off:img.rom_off + img.rom_used]
    # forget every parsed offset and size so nothing can be copied by accident
    for nd in rom.nodes:
        nd.offset = nd.size = -1
    rom.canonical()  # mkromfs numbering recomputed too: must change nothing on a stock image
    rebuilt = rom.build()
    out = img.with_romfs(rebuilt) if len(rebuilt) == img.rom_used else b''
    sys_ck = int(subprocess.run(['cksum', name], capture_output=True, text=True).stdout.split()[0])
    r = dict(file=name.split('/')[-1], version=img.version_str(), header_ok=img.header_ok(), nodes=len(rom.nodes), files=len(rom.files()),
             romfs_identical=rebuilt == stock_rom and rom.size == img.rom_size, image_identical=out == raw,
             cksum_py=hex(cksum(out)), cksum_cmd=hex(sys_ck), sha_same=hashlib.sha256(out).hexdigest() == hashlib.sha256(raw).hexdigest())
    print(r)
    ok &= r['romfs_identical'] and r['image_identical'] and r['header_ok'] and cksum(out) == sys_ck
print('GATE A', 'PASS' if ok else 'FAIL')
sys.exit(0 if ok else 1)
