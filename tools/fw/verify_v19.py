"""Offline verification of data/firmware/v19/neeo_release.bin (build_v19.py). Exit code 0 only if every check passes;
writes data/firmware/v19/verify.json.

  1. against v18: same length and header; the ROMFS and everything after the stock ROMFS end are v18's; the differing
     bytes are all inside the four sites; v18's bytes put back give v18.
  2. the sites and what they take for granted: checkForError's layout and literals (the underrun line becomes the
     transfer-error line's level, tag and module), its ISR (LTDC error interrupt: ISR copied, flags 1 and 2 cleared)
     and the LTDC's IER = 6 (FUIE, TERRIE); the uploaded level (6, as DrawIco's errors); no stock code touches DMA2D
     AMTCR; the new code reached only from P40; v17's MOVE and v18's P42 untouched.
  3. emulation (unicorn): UpdateFromGuiXml's reads (v19 adds dma2dGap -> 0x23 after v18's three); GAP with dma2dGap
     absent, empty, letters, 0, 1, 8, 255, 256, 999, four digits, and the DMA2D clock off: AMTCR written exactly when it
     should be, with the right value; r4..r11 and sp kept; no other write outside its frame and AMTCR.
  4. "0.54.19"; src/fwpatch.js pins (CODE_PATCHES.v19, ROM_CODE.v19 = P39 + P42 + P44); stock + pins = v19 up to the
     ROMFS.
  5. stock recovery and bootloader unchanged; the folder holds only the image and its json.

usage: python3 tools/fw/verify_v19.py
"""
import sys, os, json, struct, hashlib, subprocess
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v19 as B
import build_v18 as B18
import build_v17 as B17
import verify_v4 as V4
import verify_v17 as V17

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V19 = os.path.join(FW, 'v19')
BASE = B.BASE
results = []
check = V17.check
V17.results = results
lines, texts, word, cstr = V17.lines, V17.texts, V17.word, V17.cstr
SP0, HEAP = 0x20008000, 0x20040000
STRVT = 0x081E0B30


def run_reads(img, keys=None, clock=True, amtcr0=0xDEAD0000):
    """UpdateFromGuiXml's appConfig reads (0x080F913A..0x080F9194) with ATTR stubbed and the config vector holding `keys`:
    (attribute calls, AMTCR writes, AMTCR after, other addresses, registers kept, foreign writes)."""
    from unicorn import UC_HOOK_CODE, UC_HOOK_MEM_WRITE
    from unicorn import arm_const as A
    uc = V17.machine(img)
    uc.mem_map(0x40023000, 0x1000)
    uc.mem_map(0x4002B000, 0x1000)
    uc.mem_write(B.RCC_AHB1ENR, struct.pack('<I', (1 << B.DMA2DEN_BIT | 0x7) if clock else 0x7))
    uc.mem_write(B.DMA2D_AMTCR, struct.pack('<I', amtcr0))
    keys = {0: b'Edge', 7: b'192.0.2.10', **(keys or {})}
    vec, heap = HEAP, HEAP + 0x1000
    for i, kk in enumerate(sorted(keys)):
        e = vec + 0x14 * i
        uc.mem_write(heap, keys[kk] + b'\0')
        uc.mem_write(e, bytes([kk, 0, 0, 0]) + struct.pack('<IIII', STRVT, heap, len(keys[kk]), len(keys[kk]) + 1))
        heap += 0x40
    uc.mem_write(B17.MAPVEC, struct.pack('<IIII', 0x081E05E4, vec, 0x14 * len(keys), 0x14 * len(keys)))
    init = dict(r0=0x20005000, r4=0x20005000, r5=B.MAP, r6=0x66666666, r7=0x77777777, r8=0x88888888, r9=0x99999999,
                r10=0xAAAAAAAA, r11=0xBBBBBBBB, sp=SP0)
    for n, v in init.items():
        uc.reg_write(getattr(A, 'UC_ARM_REG_' + n.upper()), v)
    calls, other, amtcr, foreign = [], [], [], []

    def hook(u, addr, size, _):
        if addr == B.ATTR:
            r = [u.reg_read(x) for x in (A.UC_ARM_REG_R0, A.UC_ARM_REG_R1, A.UC_ARM_REG_R2, A.UC_ARM_REG_R3)]
            calls.append((r[1], cstr(img, r[3]), r[0] == B.MAP and r[2] == 0x20005000))
            u.reg_write(A.UC_ARM_REG_PC, u.reg_read(A.UC_ARM_REG_LR) | 1)
        elif addr == 0x080F9194:
            u.emu_stop()
        elif not (0x080F913A <= addr < 0x080F9194 or B18.CODE <= addr < B18.CODE_CODE_END or B.CODE <= addr < B.CODE_CODE_END):
            other.append(hex(addr))
            u.emu_stop()

    def wr(u, access, addr, size, value, _):
        if addr == B.DMA2D_AMTCR:
            amtcr.append(value & 0xFFFFFFFF)
        elif not (SP0 - 64 <= addr < SP0):
            foreign.append((hex(addr), size))
    uc.hook_add(UC_HOOK_CODE, hook)
    uc.hook_add(UC_HOOK_MEM_WRITE, wr)
    uc.emu_start(0x080F913A | 1, 0x08000100, count=5000)
    kept = all(uc.reg_read(getattr(A, 'UC_ARM_REG_' + n.upper())) == init[n] for n in ('r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'sp'))
    after = struct.unpack('<I', bytes(uc.mem_read(B.DMA2D_AMTCR, 4)))[0]
    return calls, amtcr, after, other, kept, foreign


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v18 = open(os.path.join(FW, 'v18', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V19, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V19, 'build.json')))
    v18v = json.load(open(os.path.join(FW, 'v18', 'verify.json')))
    print('1. against v18')
    check('v19: base is the built and verified v18', hashlib.sha256(v18).hexdigest() == B.BASE_SHA and cksum(v18) == B.BASE_CRC
          and v18v['passed'] and v18v['sha256'] == B.BASE_SHA)
    check('v19: sha256 and cksum = build.json; differs from v18', hashlib.sha256(new).hexdigest() == meta['sha256']
          and '0x%08x' % cksum(new) == meta['crc'] and new != v18)
    a, b = Image(v18), Image(new)
    check('v19: header cksum and length; version bytes 0.53.8; same length', b.header_ok() and new[8:12] == v18[8:12] and len(new) == len(v18))
    check('v19: the ROMFS is v18\'s (table and every file); everything after the stock ROMFS end too',
          new[a.rom_off:a.rom_off + a.rom_used] == v18[a.rom_off:a.rom_off + a.rom_used] and a.romfs().files() == b.romfs().files()
          and new[B.SLACK_END - BASE:] == v18[B.SLACK_END - BASE:])
    check('v19: v17\'s MOVE (P39) and v18\'s P42 unchanged',
          new[B17.CODE - BASE:B17.CODE_END - BASE] == v18[B17.CODE - BASE:B17.CODE_END - BASE]
          and new[B18.CODE - BASE:B18.CODE_END - BASE] == v18[B18.CODE - BASE:B18.CODE_END - BASE])
    ed = B.edits(stock)
    sites = [(x - BASE, x - BASE + len(o)) for _, x, o, _ in ed] + [(B.CODE - BASE, B.CODE_END - BASE)]
    diff = [i for i in range(8, len(new)) if new[i] != v18[i]]
    check(f'v19: the {len(diff)} differing bytes are all inside the four sites', diff and all(any(lo <= i < hi for lo, hi in sites) for i in diff))
    back = bytearray(new)
    for _, x, o, _ in ed:
        back[x - BASE:x - BASE + len(o)] = o
    back[B.CODE - BASE:B.CODE_END - BASE] = b'\0' * (B.CODE_END - B.CODE)
    check('v19: v18\'s bytes put back give v18', bytes(back[8:]) == v18[8:])

    print('2. the sites')
    try:
        B.check_table(stock, v18); tab = True
    except AssertionError as e:
        tab = str(e)
    check('v19: every site\'s stock, v18 and new bytes as listed; the new code, literals and string read as listed', tab is True, str(tab))
    t = texts(v18, 0x08108EE8, 0x08108F2C)
    check('v19 P43: checkForError (0x08108EE8) reads the word the LTDC error ISR left at 0x20001E30: bit 1 (FIFO underrun) '
          'logs (3, "INF", 0x22), bit 2 (transfer error) logs (5, "ERR", 0x5B), then clears the word',
          t[:8] == ['push {r4, lr}', 'ldr r4, [pc, #0x40]', 'ldr r3, [r4]', 'sub sp, #8', 'cbz r3, #0x8108efe', 'lsls r2, r3, #0x1e',
                    'bmi #0x8108f14', 'lsls r3, r3, #0x1d'] and word(v18, 0x08108F2C) == 0x20001E30
          and 'movs r0, #5' in t and 'movs r0, #3' in t and 'bl #0x80f984c' in t, str(t))
    check('v19 P43: the literals: function "LTDC_checkForError", message "LTDC FIFO Underrun Interrupt", tags "INF" / "ERR"',
          cstr(v18, word(v18, 0x08108F38)) == 'LTDC_checkForError' and cstr(v18, word(v18, 0x08108F3C)) == 'LTDC FIFO Underrun Interrupt'
          and cstr(v18, word(v18, B.LIT_INF)) == 'INF' and cstr(v18, word(v18, B.LIT_ERR)) == 'ERR')
    t2 = texts(new, 0x08108F14, 0x08108F24)
    check('v19 P43: the underrun line now (6, "ERR", 0x23, "LTDC_checkForError", "LTDC FIFO Underrun Interrupt")',
          t2 == ['ldr r3, [pc, #0x24]', 'str r3, [sp]', 'ldr r1, [pc, #0x18]', 'ldr r3, [pc, #0x1c]', 'movs r2, #0x23', 'movs r0, #6', 'bl #0x80f984c'], str(t2))
    t3 = texts(v18, 0x080F956C, 0x080F9600)
    check('v19: the logger (0x080F956C) drops levels below 3; levels 6 and 7 go to the error report (0x080EA5B0), the '
          'path of DrawIco\'s level-6 errors that reach /guilogger/tr2/error',
          'cmp r0, #2' in t3 or any(x.startswith('cmp r0, #2') for x in t3), str(t3[:6]))
    ti = texts(v18, 0x08108CA0, 0x08108CBC)
    check('v19: the LTDC error ISR (0x08108CA0) copies LTDC_ISR (0x40016838) to 0x20001E30 and clears FUIF and TERRIF '
          '(ICR = 6); init attaches it to vector 0x5A (IRQ 89, LTDC_ER) and sets IER (0x40016834) = 6',
          word(v18, 0x08108CC0) == 0x40016838 and word(v18, 0x08108CC4) == 0x20001E30 and word(v18, 0x08108CC8) == 0x4001683C
          and word(v18, 0x08108E30) == 0x40016834 and word(v18, 0x08108E28) == 0x08108C9D and word(v18, 0x08108E2C) == 0x08108CA1, str(ti))
    amtcr_refs = [BASE + i for i in range(0, B18.CODE_END - BASE, 4) if struct.unpack_from('<I', v18, i)[0] == B.DMA2D_AMTCR]
    check('v19: no stock code holds the DMA2D AMTCR address (0x4002B04C) as a literal: the stock never sets a dead time', not amtcr_refs, str(amtcr_refs))
    check('v19: the DMA2D clock is AHB1ENR bit 23 (0x00800000), set with the display (0x08111348) and cleared on suspend (0x170030)',
          word(v18, 0x0811140C) == 0x40023800 and word(v18, 0x0810AB5C) == 0x170030)
    br, ptr, mw = V4.refs_into(new, B.CODE, B.CODE_END)
    code_br = sorted(x for x in br if x[1] < B.CODE_CODE_END and not (B.CODE <= x[0] < B.CODE_END))
    check('v19: the new code is reached only from P40 (GAP); no pointer or MOVW into it',
          code_br == [(B.READ_SITE, B.GAP)] and not ptr and not mw, f'{code_br} {ptr} {mw}')
    check('v19: v18\'s READS is called from GAP (its second instruction) and no longer from the P40 site',
          texts(new, B.GAP + 2, B.GAP + 6) == [f'bl #{B18.READS:#x}'] and texts(new, B.READ_SITE, B.READ_SITE + 4) == [f'bl #{B.GAP:#x}']
          and not V4.refs_into(new, B18.READS, B18.READS + 2)[0])
    check('v19: the string is dma2dGap', cstr(new, B.STR_ADDR['S_GAP']) == 'dma2dGap')

    print('3. emulation')
    want18 = [(0x20, 'wifiMove'), (11, 'dockLcdOff'), (0x21, 'dockMin'), (0x22, 'dockMax'), (3, 'guiLoc'), (4, 'guiDataLoc'), (7, 'cp6Ipv4'), (10, 'powerSaveTimeout'), (9, 'neeolink')]
    c18, w18, *_ = run_reads(v18)
    c19, w19, _, o19, kept, foreign = run_reads(new)
    want19 = want18[:4] + [(0x23, 'dma2dGap')] + want18[4:]
    check('v19 emulated UpdateFromGuiXml: v18\'s reads (wifiMove, dockLcdOff, dockMin, dockMax), then dma2dGap -> 0x23, then '
          'guiLoc ... neeolink; never the Wi-Fi name or password', [c[:2] for c in c18] == want18 and not w18
          and [c[:2] for c in c19] == want19 and all(c[2] for c in c19) and not o19 and kept and not foreign, f'{c19} {o19} {foreign}')
    cases = [(None, True, []), (b'', True, []), (b'ab', True, []), (b'8 ', True, []), (b'-1', True, []), (b'1000', True, []),
             (b'0', True, [0]), (b'1', True, [0x101]), (b'8', True, [0x801]), (b'16', True, [0x1001]), (b'255', True, [0xFF01]),
             (b'256', True, [0xFF01]), (b'999', True, [0xFF01]), (b'8', False, [])]
    res = []
    for val, clock, want in cases:
        c, w, after, other, kept, foreign = run_reads(new, keys=None if val is None else {0x23: val}, clock=clock)
        ok = w == want and after == (want[-1] if want else 0xDEAD0000) and not other and kept and not foreign
        res.append(ok)
        if not ok:
            print('    ', val, clock, w, hex(after), other, kept, foreign)
    check('v19 emulated GAP: dma2dGap absent, empty, letters, a space, a sign, four digits, or the DMA2D clock off: AMTCR '
          'untouched; 0 -> 0 (off); 1, 8, 16 -> DT << 8 | EN; 255 and above (to 999) -> 0xFF01; registers and sp kept, '
          'no write but its own stack and AMTCR', all(res))

    print('4. version and pins')
    vs = B.VSLOT - BASE
    check('v19: the version slot reads "0.54.19"', new[vs:vs + 8] == B.NEW_VERSION and v18[vs:vs + 8] == B.OLD_VERSION)
    js = subprocess.run(['node', '-e', "import('./src/fwpatch.js').then(m => console.log(JSON.stringify({p: m.CODE_PATCHES, r: m.ROM_CODE, "
                         "v: m.FW_VERSIONS, b: m.FW_BUILDS})))"], cwd=ROOT, capture_output=True, text=True)
    try:
        J = json.loads(js.stdout)
    except ValueError:
        J = None
    if check('v19: src/fwpatch.js loads', J is not None, js.stderr[-300:]):
        p18, p19 = J['p'].get('v18', []), J['p'].get('v19', [])
        mine = {x - BASE for _, x, _, _ in ed}
        want = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p18 if p['at'] not in mine] + \
            [dict(at=x - BASE, old=stock[x - BASE:x - BASE + len(n)].hex(), new=n.hex()) for _, x, _, n in ed]
        want.sort(key=lambda p: p['at'])
        got = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p19]
        check('v19: CODE_PATCHES.v19 = v18\'s pins with P43, P40 and P21\'s new bytes', got == want)
        rc = [(p['at'], p['new']) for p in (J.get('r') or {}).get('v19', [])]
        check('v19: ROM_CODE.v19 = v17\'s P39, v18\'s P42 and P44, every byte',
              rc == [(B17.CODE - BASE, B17.CODE_BYTES.hex()), (B18.CODE - BASE, B18.CODE_BYTES.hex()), (B.CODE - BASE, B.CODE_BYTES.hex())])
        check('v19: FW_BUILDS.v19 = \'v19\', FW_VERSIONS.v19 = \'0.54.19\'', J['b'].get('v19') == 'v19' and J['v'].get('v19') == B.VERSION)
        img = bytearray(stock[:a.rom_off])
        for p in p19:
            img[p['at']:p['at'] + len(p['old']) // 2] = bytes.fromhex(p['new'])
        check('v19: stock with the v19 pins equals v19 from byte 4 to the ROMFS', bytes(img[4:]) == new[4:a.rom_off])

    print('5. the rest')
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v19: stock recovery and bootloader unchanged', sh('recovery_release.bin') == V17.RECOVERY_SHA and sh('bootloader_release.bin') == V17.BOOT_SHA)
    check('v19: the folder holds only the image and its json', set(os.listdir(V19)) <= {'neeo_release.bin', 'build.json', 'verify.json'})
    bad = [x for x, ok in results if not ok]
    print(f'v19: {len(results) - len(bad)} of {len(results)} checks passed' + (f'; FAILED: {bad}' if bad else ''))
    json.dump(dict(passed=not bad, checks=results, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V19, 'verify.json'), 'w'), indent=1)
    return not bad


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
