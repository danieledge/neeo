"""Build the v15 app image into data/firmware/v15/. Offline; serves, installs and writes nothing else.

v15 = v14 (build_v14.py, crc 0xf000b3ef) plus a LIVE PICTURE (docs/FIRMWARE-V15.md):
  P32   the picture thread's loop (CCollector, 0x080EDEB8), at the point where a downloaded picture has been decoded and
        stored (0x080EE150, the call that marks the queue item done, 0x080E9138), calls P33 instead
  P33   new code in the dead soft-float block after v14's cave (0x0815B41C): if the picture's address ends in "live"
        (a normal picture: straight on to the stock "done", nothing else differs), the thread stays on it:
          - each round: SWWatchdog ImAlive and SuspendOnRequest (as the stock loop does between pictures), then the
            same address downloaded again (0x080F06B8; the server holds the answer until it has a new frame) and
            identified / decoded (0x080EDDEC);
          - no picture (the server's 204, any HTTP error, a broken connection, a picture that does not decode): stop;
          - else, under the ContentManager mutex (0x200022F0): the stored picture of that address (the cache map at
            ContentManager + 0x24, the same lookup AddExternalImageContent makes); if it is gone (evicted) or its
            byte size (width x height x planes x format) differs from the new one: stop; else the new pixels are copied over the stored
            ones (the holder's CopyTo, +0x2c), so the screen's picture keeps its object, its slot and its cache entry;
            unlock, the new picture freed, the GUI's redraw flag set (0x08117DFC, as after a stored picture);
          - on stop: the stock "done" for the queue item, and back to the stock loop.
        Fixed memory: one stored picture, plus per round one download buffer and one decode buffer, freed in the round.
  P21   the app version string "0.54.14" -> "0.54.15" (0x081653D4)
Everything else is v14's byte for byte (the ROMFS too). The recovery and bootloader images are never read or written.

usage: python3 tools/fw/build_v15.py           build data/firmware/v15/
       python3 tools/fw/build_v15.py --show    list the sites and the cave (writes nothing)
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
from build_v12 import _t4, H, lines, ldr_imm

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v15')
BASE = 0x080E0000
STOCK_SHA = '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78'
BASE_DIR, BASE_SHA, BASE_CRC = 'v14', '615d39362437d5ec5d35f85a24bb087b3327af42229a2e86566411683e1affb4', 0xf000b3ef
VERSION = '0.54.15'
VSLOT = 0x081653D4
OLD_VERSION = b'0.54.14\0'
NEW_VERSION = VERSION.encode('ascii') + b'\0' * (8 - len(VERSION))

# the stock functions and data the new code uses (docs/FIRMWARE-V15.md §2)
HOOK = 0x080EE150             # P32: bl 0x080E9138 (queue item done) after the stored picture, in the picture loop
DONE = 0x080E9138             # ContentCollectorQueue: item done (r0 queue, r1 item)
DOWNLOAD = 0x080F06B8         # (network 0x20001460, &address string, &holder)
IDENTIFY = 0x080EDDEC         # IdentifyAndCreateImageContent (collector, &holder) -> ImageContent or 0
IM_ALIVE = 0x080F0414         # SWWatchdog::ImAlive (*0x200015F4)
SUSPEND = 0x080F0CEC          # SuspendOnRequest (0x20001574)
DELAY = 0x0813B774            # cyg_thread_delay(ticks r0:r1), 1 tick = 1 ms
LOCK, UNLOCK = 0x08146C98, 0x08146CC4   # mutex lock (0 = locked) / unlock
FIND = 0x08129178             # sorted-map lower_bound + equal (map, key) -> entry or end
MAP_END = 0x081121C2          # map end
SIZE = 0x08129000             # ImageContent byte size (w * h * planes * bytes of its format)
REDRAW = 0x08117DFC           # the GUI's redraw flag (+0x9C8 = 1)
NET, WATCHDOG, SUSPENDER, CM_MUTEX, GUI = 0x20001460, 0x200015F4, 0x20001574, 0x200022F0, 0x20001510
CM_OFF = 0x8D0                # the ContentManager inside the GUI object (*(GUI)+4)+0x8D0, as 0x0811F5D4 passes it
LIVE_WORD = struct.unpack('<I', b'live')[0]
CAVE = 0x0815B41C             # P33: right after v14's cave (0x0815B408..0x0815B41B)
DEAD_LO, DEAD_END = 0x0815B374, 0x0815B504

EQ, NE, LO = 0x0, 0x1, 0x3


# ── a small two-pass Thumb assembler for the cave; every line is checked against capstone ─────────────────────────
def mov_hi(rd, rm):
    return H(0x4600 | ((rd >> 3) << 7) | (rm << 3) | (rd & 7))


def add_imm_t3(rd, rn, imm):
    assert 0 <= imm < 256
    return H(0xF100 | rn, (rd << 8) | imm)


def addw(rd, rn, imm):
    assert 0 <= imm < 4096
    return H(0xF200 | ((imm >> 11) << 10) | rn, (((imm >> 8) & 7) << 12) | (rd << 8) | (imm & 0xFF))


def ldr_w(rt, rn, imm):
    assert 0 <= imm < 4096
    return H(0xF8D0 | rn, (rt << 12) | imm)


def program():
    """[(label or None, size, encode(at, L) -> bytes, text(at, L) -> str, what)]."""
    P = []

    def op(b, text, what=''):
        P.append((None, len(b), lambda at, L, b=b: b, lambda at, L, t=text: t, what))

    def lab(name):
        P.append((name, 0, lambda at, L: b'', lambda at, L: '', ''))

    def bl(target, name='', what=''):
        P.append((None, 4, lambda at, L: _t4(at, target, True), lambda at, L: f'bl #{target:#x}', what or name))

    def bc(cond, label, mn, what=''):
        def enc(at, L):
            off = L[label] - (at + 4)
            assert off % 2 == 0 and -256 <= off <= 254, (label, off)
            return H(0xD000 | (cond << 8) | ((off >> 1) & 0xFF))
        P.append((None, 2, enc, lambda at, L: f'{mn} #{L[label]:#x}', what))

    def b(label, what=''):
        def enc(at, L):
            off = L[label] - (at + 4)
            assert off % 2 == 0 and -2048 <= off <= 2046
            return H(0xE000 | ((off >> 1) & 0x7FF))
        P.append((None, 2, enc, lambda at, L: f'b #{L[label]:#x}', what))

    def cbz(rn, label, what=''):
        def enc(at, L):
            off = L[label] - (at + 4)
            assert off % 2 == 0 and 0 <= off <= 126, (label, off)
            return H(0xB100 | ((off >> 6) << 9) | (((off >> 1) & 0x1F) << 3) | rn)
        P.append((None, 2, enc, lambda at, L: f'cbz r{rn}, #{L[label]:#x}', what))

    def lit(rt, name, what=''):
        def enc(at, L):
            off = L[name] - ((at + 4) & ~3)
            assert off % 4 == 0 and 0 <= off < 1024
            return H(0x4800 | (rt << 8) | (off >> 2))
        P.append((None, 2, enc, lambda at, L: f'ldr r{rt}, [pc, #{L[name] - ((at + 4) & ~3):#x}]', what))

    def ldr(rt, rn, imm, what=''):
        op(ldr_imm(rt, rn, imm), f'ldr r{rt}, [r{rn}' + ((f', #{imm}]' if imm < 10 else f', #{imm:#x}]') if imm else ']'), what)

    def ldrw(rt, rn, imm, what=''):
        op(ldr_w(rt, rn, imm), f'ldr.w r{rt}, [r{rn}, #{imm:#x}]', what)

    def vcall(r, what):
        if r:
            op(H(0x4600 | (r << 3)), f'mov r0, r{r}')
        ldr(3, 0, 0)
        ldr(3, 3, 4)
        op(H(0x4798), 'blx r3', what)

    op(H(0xE92D, 0x41FF), 'push.w {r0, r1, r2, r3, r4, r5, r6, r7, r8, lr}',
       '40 bytes, sp stays 8-aligned; the r0..r3 slots are the work slots: [sp] holder, [sp+4] its split byte, [sp+8] size')
    op(mov_hi(8, 1), 'mov r8, r1', 'r8 = the queue item (its address string at +0xc: data +0x10, length +0x14); r4 = the collector')
    lit(7, 'L_NET', 'r7 = 0x20001460, the network; the watchdog, suspender and GUI pointers are near it')
    ldr(2, 1, 0x14, 'length')
    op(H(0x2A04), 'cmp r2, #4')
    bc(LO, 'DONE', 'blo', 'shorter than "live": a normal picture')
    ldr(3, 1, 0x10, 'data')
    op(H(0x4413), 'add r3, r2')
    op(H(0xF853, 0x3C04), 'ldr r3, [r3, #-0x4]', 'its last 4 bytes')
    lit(2, 'L_LIVE')
    op(H(0x4293), 'cmp r3, r2')
    bc(NE, 'DONE', 'bne', 'not "...live": a normal picture, the stock done')
    lab('LOOP')
    ldrw(0, 7, WATCHDOG - NET, '*0x200015F4')
    bl(IM_ALIVE, 'SWWatchdog ImAlive, as the stock loop after each picture')
    op(add_imm_t3(0, 7, SUSPENDER - NET) if SUSPENDER - NET < 256 else addw(0, 7, SUSPENDER - NET), f'addw r0, r7, #{SUSPENDER - NET:#x}', '0x20001574')
    bl(SUSPEND, 'SuspendOnRequest: sleep / the update service can hold this thread here, as in the stock loop')
    op(H(0x2000), 'movs r0, #0')
    op(H(0x9000), 'str r0, [sp]', 'holder: none')
    op(H(0x9001), 'str r0, [sp, #4]', 'split 0 (as the stock loop\'s holder)')
    op(H(0x4638), 'mov r0, r7', 'the network')
    op(add_imm_t3(1, 8, 0xC), 'add.w r1, r8, #0xc', '&address')
    op(H(0x466A), 'mov r2, sp', '&holder')
    bl(DOWNLOAD, 'download the same address again (the server holds it until a new frame)')
    op(H(0x4620), 'mov r0, r4')
    op(H(0x4669), 'mov r1, sp')
    bl(IDENTIFY, 'identify and decode: ImageContent or 0 (no data, 204, not a picture)')
    op(H(0x4605), 'mov r5, r0', 'r5 = the new picture')
    op(H(0x9800), 'ldr r0, [sp]')
    cbz(0, 'NOHOLD')
    vcall(0, 'the download buffer freed (holder +4: delete)')
    lab('NOHOLD')
    op(H(0x2D00), 'cmp r5, #0')
    bc(EQ, 'DONE', 'beq', 'no picture: stop')
    lit(0, 'L_MUTEX')
    bl(LOCK, 'the ContentManager mutex (as AddExternalImageContent)')
    ldrw(0, 7, GUI - NET, '*0x20001510, the GUI')
    ldr(0, 0, 4)
    op(addw(6, 0, CM_OFF), 'addw r6, r0, #0x8d0', 'r6 = the ContentManager')
    op(add_imm_t3(0, 6, 0x24), 'add.w r0, r6, #0x24', 'its map of stored pictures')
    op(add_imm_t3(1, 8, 0xC), 'add.w r1, r8, #0xc')
    bl(FIND, 'the entry of this address, or the map end')
    ldr(1, 6, 0x28)
    ldr(2, 6, 0x2C)
    op(H(0x4411), 'add r1, r2', 'the map end (data + size, as 0x081121C2)')
    op(H(0x4288), 'cmp r0, r1')
    bc(EQ, 'UNLOCK', 'beq', 'gone from the cache: stop')
    ldr(6, 0, 0x10, 'r6 = the stored picture')
    op(H(0x4628), 'mov r0, r5')
    bl(SIZE, 'byte size of the new one (width x height x planes x format bytes)')
    op(H(0x9002), 'str r0, [sp, #8]')
    op(H(0x4630), 'mov r0, r6')
    bl(SIZE, 'byte size of the stored one')
    op(H(0x9902), 'ldr r1, [sp, #8]')
    op(H(0x4288), 'cmp r0, r1')
    bc(NE, 'UNLOCK', 'bne', 'another size: stop')
    ldr(0, 6, 4, 'the stored picture\'s holder')
    ldr(3, 0, 0); ldr(3, 3, 8)
    op(H(0x4798), 'blx r3', 'its data pointer (GetDataPtr, holder +8)')
    op(H(0x4601), 'mov r1, r0', 'r1 = destination')
    ldr(0, 5, 4, 'the new picture\'s holder')
    ldr(6, 0, 0); ldr(6, 6, 0x2C)
    op(H(0x2200), 'movs r2, #0', 'from offset 0')
    op(H(0x9B02), 'ldr r3, [sp, #8]', 'its byte size')
    op(H(0x47B0), 'blx r6', 'CopyTo(holder, destination, 0, size): the new pixels over the stored ones')
    lit(0, 'L_MUTEX')
    bl(UNLOCK)
    vcall(5, 'the new picture freed (its decode buffer with it)')
    ldrw(0, 7, GUI - NET, '*0x20001510, the GUI')
    ldr(0, 0, 4)
    bl(REDRAW, 'redraw, as after a stored picture')
    b('LOOP')
    lab('UNLOCK')
    lit(0, 'L_MUTEX')
    bl(UNLOCK)
    vcall(5, 'the new picture freed')
    lab('DONE')
    ldr(0, 4, 0, 'the queue (collector +0), as the stock call')
    op(mov_hi(1, 8), 'mov r1, r8')
    bl(DONE, 'the stock "done" for the queue item')
    op(H(0xE8BD, 0x81FF), 'pop.w {r0, r1, r2, r3, r4, r5, r6, r7, r8, pc}', 'back to the picture loop (0x080EE154; r0..r3 are not read there)')
    return P


LITS = [('L_LIVE', LIVE_WORD, '"live"'), ('L_NET', NET, 'the network (and the base for 0x200015F4, 0x20001574, 0x20001510)'),
        ('L_MUTEX', CM_MUTEX, 'ContentManager mutex')]


def assemble(A=CAVE):
    P = program()
    L, at = {}, A
    for name, size, *_ in P:
        if name:
            L[name] = at
        at += size
    code_end = at
    pad = (-at) % 4
    at += pad
    for name, _, _ in LITS:
        L[name] = at
        at += 4
    code, listing, at = b'', [], A
    for name, size, enc, text, what in P:
        if name:
            continue
        b = enc(at, L)
        assert len(b) == size
        listing.append((at, text(at, L), what))
        code += b
        at += size
    code += b'\0\xbf' * (pad // 2)          # nop
    for name, v, what in LITS:
        code += struct.pack('<I', v)
    return code, listing, L, code_end


CAVE_BYTES, CAVE_LISTING, LABELS, CAVE_CODE_END = assemble()
CAVE_END = CAVE + len(CAVE_BYTES)
P32 = _t4(HOOK, CAVE, True)

EDITS = [
    ('P32', HOOK, None, None, P32.hex(), f'bl #{DONE:#x}', f'bl #{CAVE:#x}', 'the picture loop\'s "done" goes through P33'),
    ('P33', CAVE, None, None, CAVE_BYTES.hex(), '(dead __aeabi_fadd body)', 'the live picture, below', 'the live picture loop'),
    ('P21', VSLOT, b'0.53.8\0\0'.hex(), OLD_VERSION.hex(), NEW_VERSION.hex(), '"0.54.14"', '"0.54.15"', 'the app version string'),
]


def resolve(stock):
    out = []
    for pid, a, s, b, n, oi, ni, what in EDITS:
        if s is None:
            s = b = stock[a - BASE:a - BASE + len(bytes.fromhex(n))].hex()
        out.append((pid, a, s, b, n, oi, ni, what))
    return out


def reads_as(addr, b, text):
    if addr == VSLOT:
        return b.split(b'\0')[0].decode('ascii', 'replace') == text.strip('"') and b.endswith(b'\0')
    if addr == CAVE:
        if text.startswith('(dead'):
            return True
        n = CAVE_CODE_END - CAVE
        got = lines(b[:n], addr)
        lits = [struct.unpack_from('<I', b, LABELS[k] - CAVE)[0] for k, _, _ in LITS]
        return [(a, t) for a, t, _ in got] == [(a, t) for a, t, _ in CAVE_LISTING] and sum(s for *_, s in got) == n \
            and lits == [v for _, v, _ in LITS]
    got = lines(b, addr)
    return '; '.join(t for _, t, _ in got) == text and sum(s for *_, s in got) == len(b)


def edits(stock=None):
    stock = stock or open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    out = sorted([(pid, a, bytes.fromhex(b), bytes.fromhex(n)) for pid, a, _, b, n, *_ in resolve(stock)], key=lambda x: x[1])
    for x, y in zip(out, out[1:]):
        assert x[1] + len(x[2]) <= y[1], f'{x[0]} and {y[0]} overlap'
    return out


def check_table(stock, base):
    for pid, a, s, b, n, oi, ni, _ in resolve(stock):
        o = a - BASE
        s, b, n = bytes.fromhex(s), bytes.fromhex(b), bytes.fromhex(n)
        assert len(s) == len(b) == len(n), f'{pid}: lengths'
        assert stock[o:o + len(s)] == s, f'{pid} @{a:#x}: stock differs'
        assert base[o:o + len(b)] == b, f'{pid} @{a:#x}: {BASE_DIR} is {base[o:o + len(b)].hex()}, not {b.hex()}'
        assert reads_as(a, b, oi), f'{pid} @{a:#x}: {BASE_DIR} bytes do not read as {oi}: {lines(b, a)}'
        assert reads_as(a, n, ni), f'{pid} @{a:#x}: new bytes do not read as {ni}: {lines(n[:CAVE_CODE_END - CAVE] if a == CAVE else n, a)}'
    assert DEAD_LO < CAVE and CAVE_END <= DEAD_END and CAVE % 4 == 0, hex(CAVE_END)


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v14 image is not the built v14'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v14 verify.json does not vouch for this v14'
    img = Image(base)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])
    check_table(stock, base)
    out = bytearray(base)
    applied, rows = [], {r[1]: r for r in resolve(stock)}
    for pid, addr, old, new in edits(stock):
        o = addr - BASE
        assert 0x1000 <= o and o + len(old) <= img.rom_off
        out[o:o + len(new)] = new
        r = rows[addr]
        applied.append(dict(id=pid, addr='0x%08x' % addr, file_offset='0x%05x' % o, length=len(new), stock=r[2],
                            old=old.hex(), new=new.hex(), old_insn=r[5], new_insn=r[6], what=r[7]))
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))
    out = bytes(out)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == base[8:12] and len(out) == len(base)
    assert out[img.rom_off:] == base[img.rom_off:]
    sites = [(a - BASE, a - BASE + len(o)) for _, a, o, _ in edits(stock)]
    diff = [i for i in range(8, len(out)) if out[i] != base[i]]
    assert all(any(lo <= i < hi for lo, hi in sites) for i in diff)
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                app_version=VERSION, base=dict(build=BASE_DIR, crc='0x%08x' % BASE_CRC, sha256=BASE_SHA),
                cave=dict(start='0x%08x' % CAVE, end='0x%08x' % CAVE_END, bytes=len(CAVE_BYTES), code_end='0x%08x' % CAVE_CODE_END,
                          room_left=DEAD_END - CAVE_END, listing=[['0x%08x' % a, t, w] for a, t, w in CAVE_LISTING],
                          literals={k: '0x%08x' % v for k, v, _ in LITS}),
                bytes_changed=len(diff), patches=applied)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v15', meta['crc'], len(out), 'bytes; app version', VERSION, ';', len(applied), 'sites,', len(diff),
          f'bytes changed against {BASE_DIR}; cave {len(CAVE_BYTES)} B, {DEAD_END - CAVE_END} B of the dead block left')
    return meta


def show():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    check_table(stock, base)
    for pid, a, s, b, n, oi, ni, what in resolve(stock):
        print(f'{pid:5s} {a:08x}  {what}')
        if a == CAVE:
            for at, t, w in CAVE_LISTING:
                print(f'          {at:08x}: {t:34s} {w}')
            for k, v, w in LITS:
                print(f'          {LABELS[k]:08x}: .word 0x{v:08x}  {w}')
        else:
            print(f'          {oi} -> {ni}')


if __name__ == '__main__':
    show() if '--show' in sys.argv else main()
