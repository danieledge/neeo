"""Offline verification of data/firmware/v3/neeo_release.bin (build_v3.py). Exit code 0 only if every check passes;
writes data/firmware/v3/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. v3 against v2: same length, version and ROMFS; the only differing bytes are the five patch sites and the header
     cksum; undoing the patches (and the header) gives v2 byte for byte.
  2. every v2 check (verify_v2.py) run on v3, in a scratch folder. The one v2 check that v3 must fail by design
     ("every byte before the ROMFS is stock") is replaced by "before the ROMFS: stock except the pinned patch sites".
  3. each patch disassembles (capstone) to exactly the intended instructions, and the stock bytes were the expected ones.
  4. the pins in src/fwpatch.js CODE_PATCHES.v3 are the same sites and bytes as tools/fw/v3_patches.py.
  5. image end <= 0x08200000; recovery and bootloader files are the stock ones and v3 holds no other file.
"""
import sys, os, json, struct, hashlib, subprocess, tempfile, shutil, io, contextlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB, CS_MODE_MCLASS
import build_v3 as B

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V3 = os.path.join(FW, 'v3')
BASE, FLASH_END = 0x080E0000, 0x08200000
RECOVERY_SHA = 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4'
BOOT_SHA = '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47'
V2_ONLY_STOCK_CHECK = 'every byte before the ROMFS is stock, bar the 4-byte header cksum'
# what each patch must read as (capstone mnemonic + operands), at its own address
INTENDED = {
    0x080EE16C: ['mov.w r0, #0x14'],
    0x080EB9EA: ['nop'],
    0x080EDC40: ['mov.w r2, #0xc8'],
    0x0810198E: ['cmp r6, #0', 'beq #0x81019a2', 'mov.w r0, #0x3e8', 'movs r1, #0', 'bl #0x813b774', 'uxtb r4, r4', 'cmp r4, #0', 'bne #0x810196a'],
    0x080EEA16: ['mov.w r0, #0x32'],
}
results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v2 = open(os.path.join(FW, 'v2', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V3, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V3, 'build.json')))
    si, ni = Image(stock), Image(new)
    a = si.rom_off
    E = B.edits()
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB | CS_MODE_MCLASS)

    # ── 1. v3 against v2 ────────────────────────────────────────────────
    check('v2 base is the installed v2 (sha256, crc 0xce2af7cf)', hashlib.sha256(v2).hexdigest() == B.V2_SHA and cksum(v2) == B.V2_CRC)
    sys_ck = int(subprocess.run(['cksum', os.path.join(V3, 'neeo_release.bin')], capture_output=True, text=True).stdout.split()[0])
    check('file cksum: own code = cksum(1) = build.json', cksum(new) == sys_ck == int(meta['crc'], 16), f'0x{sys_ck:08x}')
    check('file cksum differs from stock and v2 (the remote sees a new image)', sys_ck not in (0x1e6eea06, B.V2_CRC))
    check('header: cksum of the payload and payload length', ni.header_ok(), f'0x{ni.hcrc:08x} len {ni.hlen}')
    check('version bytes 0.53.8, same as stock and v2', new[8:12] == v2[8:12] == stock[8:12] == bytes([0, 53, 8, 0]))
    check('same length as v2 and stock', len(new) == len(v2) == len(stock), str(len(new)))
    check('ROMFS and everything after it byte-identical to v2', new[a:] == v2[a:], f'{len(new) - a} bytes from file 0x{a:x}')
    sites = set()
    for _, addr, old, _n in E:
        sites |= set(range(addr - BASE, addr - BASE + len(old)))
    diff = [i for i in range(len(new)) if new[i] != v2[i]]
    check('bytes differing from v2: only inside the patch sites and the 4-byte header cksum',
          all(i in sites or i < 4 for i in diff) and any(i < 4 for i in diff), f'{len(diff)} bytes differ, {len(sites)} site bytes')
    back = bytearray(new)
    for _, addr, old, _n in E:
        back[addr - BASE:addr - BASE + len(old)] = old
    back[0:4] = struct.pack('<I', cksum(bytes(back[12:])))
    check('undoing the five patches and the header gives v2 byte for byte', bytes(back) == v2)
    check('vector table (stack pointer, reset) untouched', new[12:12 + 0x1f0] == stock[12:12 + 0x1f0])
    check('fits the flash slot: image end <= 0x08200000', BASE + len(new) <= FLASH_END, f'end 0x{BASE + len(new):08x}, {FLASH_END - BASE - len(new)} bytes spare')
    check('before the ROMFS: stock except the pinned patch sites (and the header cksum)',
          all(new[i] == stock[i] or i in sites for i in range(4, a)))

    # ── 3. disassembly ──────────────────────────────────────────────────
    for pid, addr, old, nw in E:
        o = addr - BASE
        got = [f'{i.mnemonic} {i.op_str}'.strip() for i in md.disasm(new[o:o + len(nw)], addr)]
        size = sum(i.size for i in md.disasm(new[o:o + len(nw)], addr))
        check(f'{pid} @0x{addr:08x}: stock bytes {old.hex()}, new bytes disassemble as intended',
              stock[o:o + len(old)] == old and new[o:o + len(nw)] == nw and got == INTENDED[addr] and size == len(nw), ' ; '.join(got))

    # ── 4. pins in src/fwpatch.js ───────────────────────────────────────
    js = subprocess.run(['node', '--input-type=module', '-e',
                         "import { CODE_PATCHES, FW_BUILDS } from './src/fwpatch.js'; console.log(JSON.stringify({ p: CODE_PATCHES.v3, b: FW_BUILDS.v3 }))"],
                        cwd=ROOT, capture_output=True, text=True)
    pins = json.loads(js.stdout) if js.returncode == 0 else {'p': [], 'b': None}
    check('src/fwpatch.js pins exactly these sites and bytes (CODE_PATCHES.v3) and FW_BUILDS.v3 = v3',
          [(p['at'], p['old'], p['new']) for p in pins['p']] == [(addr - BASE, old.hex(), nw.hex()) for _, addr, old, nw in E] and pins['b'] == 'v3',
          f"{len(pins['p'])} pins")

    # ── 5. recovery / bootloader / folder ───────────────────────────────
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check('data/firmware/v3 holds only the app image and its json (no recovery or bootloader)',
          set(os.listdir(V3)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    # ── 2. every v2 check on v3 ─────────────────────────────────────────
    import verify_v2 as VV
    tmp = tempfile.mkdtemp(prefix='verify-v3-')
    try:
        shutil.copy(os.path.join(V3, 'neeo_release.bin'), os.path.join(tmp, 'neeo_release.bin'))
        m2 = json.load(open(os.path.join(FW, 'v2', 'poc.json')))
        m2['crc'] = meta['crc']
        json.dump(m2, open(os.path.join(tmp, 'poc.json'), 'w'))
        VV.POC, VV.PREV, VV.results = tmp, [os.path.join(tmp, 'previews')], []
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            try:
                VV.main()
            except SystemExit:
                pass
        r2 = VV.results
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    v2names = [n for n, _ in json.load(open(os.path.join(FW, 'v2', 'verify.json')))['checks']]
    others = [(n, ok) for n, ok in r2 if n != V2_ONLY_STOCK_CHECK]
    check(f'all {len(v2names)} verify_v2 checks ran on v3 (same list as v2\'s verify.json)', [n for n, _ in r2] == v2names, f'{len(r2)} ran')
    check(f'the {len(others)} v2 checks that do not compare code with stock all pass on v3', all(ok for _, ok in others),
          ' '.join(n for n, ok in others if not ok) or 'all pass')
    check('the one v2 check that compares code with stock fails on v3, as it must (replaced by the patch-site check above)',
          dict(r2).get(V2_ONLY_STOCK_CHECK) is False)

    bad = [n for n, ok in results if not ok]
    print(f'\n{len(results) - len(bad)} of {len(results)} checks passed' + (f'; FAILED: {bad}' if bad else ''))
    json.dump(dict(passed=not bad, checks=results, v2_checks_on_v3=r2, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V3, 'verify.json'), 'w'), indent=1)
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
