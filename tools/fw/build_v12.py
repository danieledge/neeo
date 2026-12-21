"""Build the v12 app image into data/firmware/v12/. Offline; serves, installs and writes nothing else.

v12 = v11 (build_v11.py, crc 0x88d44fdd) plus the picture and drawing patches of docs/FIRMWARE-V12.md:
  P24   the picture threads (CCollector_0..2) sleep 1 ms, not 300, before they wait for work (0x080EDF9E). A wake-up
        sent during that sleep is lost (the thread is not yet marked waiting, and a condition signal without a waiter
        does nothing), so the window shrinks from 300 ms to at most 1 ms
  P25   the slide (scroll) animation pauses the picture queue 50 ms, not 300, at each step (0x08116FE6): the GUILib
        callback +0x38 is SetPause(ms) of the ContentCollectorQueue, so pictures resume 50 ms after the last step
  P26   the StateManager no longer sets tr2.wifi_rssi every tick (0x080EB4C4: the SetVariable call becomes nop.w); the
        icon variables tr2.wifi_icon_hidden and tr2.wifi_rssi_state are still set. The About row reading
        [[tr2.wifi_rssi]] goes blank
  P27   the drawing thread's vsync wait (GUILib callback +0x1c, 0x08108ECC) branches to P28 instead of busy-polling
  P28   new code in the dead soft-float block after v8's cave (0x0815B3CC, 60 bytes): if LTDC CDSR.VSYNCS is set,
        return at once (as stock); else, while the current line (LTDC CPSR.CYPOS) is more than 95 lines (2.0 ms)
        before the end of the frame (LTDC TWCR.TOTALH), cyg_thread_delay(1) (1 tick = 1 ms) and look again; then poll
        CDSR.VSYNCS with sched_yield exactly as stock
  P21   the app version string "0.54.11" -> "0.54.12" (0x081653D4, the 8-byte slot v10 introduced)
Everything else is v11's byte for byte; only the 4-byte header cksum is recomputed. The recovery and bootloader images
are never read or written. Every site's stock and v11 bytes are asserted, and the new bytes must disassemble (capstone)
to exactly the intended instructions, before anything is written.

usage: python3 tools/fw/build_v12.py           build data/firmware/v12/
       python3 tools/fw/build_v12.py --show    list the sites, old and new instructions (writes nothing)
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v12')
BASE = 0x080E0000
STOCK_SHA = '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78'
BASE_DIR, BASE_SHA, BASE_CRC = 'v11', 'be2dd0e464f57ab1f318680ab49f98ea18fd68f9d1f294f5278db8793b7139e8', 0x88d44fdd
VERSION = '0.54.12'
VSLOT = 0x081653D4
V11_VERSION = b'0.54.11\0'
NEW_VERSION = VERSION.encode('ascii') + b'\0' * (8 - len(VERSION))

# the stock functions the new code calls, and the hardware it reads
DELAY = 0x0813B774          # cyg_thread_delay(cyg_tick_count_t ticks in r0:r1); 1 tick = 1 ms (SysTick LOAD = HCLK/1000 - 1)
YIELD = 0x08146D80          # sched_yield(): Cyg_Scheduler yield to an EQUAL priority only (0x0813C4CC)
VSYNC_FN = 0x08108ECC       # the stock vsync wait (GUILib callback table +0x1c, word 0x080F22C8 = 0x08108ECD)
VSYNC_PTR = 0x080F22C8
LTDC = 0x40016800           # TWCR +0x14 (TOTALH [10:0]), CPSR +0x44 (CYPOS [15:0]), CDSR +0x48 (VSYNCS bit 2)
CAVE = 0x0815B3CC           # right after v8's cave (0x0815B374..0x0815B3CB), inside the dead __aeabi_fadd body
DEAD_LO, DEAD_END = 0x0815B374, 0x0815B504   # the soft-float block v8 proved dead (__aeabi_ul2f at 0x0815B504 is live)
MARGIN_LINES = 95           # sleep only while TOTALH - CYPOS > 95, i.e. at least 97 lines (2.04 ms) before the next vsync

# the LTDC timing the app programs (0x08108D7C) and its pixel clock (PLLSAI, 0x08111348), see docs/FIRMWARE-V12.md §4
PCLK_HZ = 24_000_000        # 1 MHz VCO input (HSE 16 MHz or HSI 16 MHz, PLLM 16) x PLLSAIN 240 / PLLSAIR 5 / DIVR 2
TOTALW, TOTALH, VSH = 0x1F8, 0x328, 0  # TWCR 0x01F80328: 505 clocks a line, 809 lines a frame; SSCR: 1 vsync line


# ---- tiny Thumb-2 encoders (every result is checked against capstone) ----
def _t4(at, target, link):
    off = target - (at + 4)
    assert -(1 << 24) <= off < (1 << 24) and off % 2 == 0
    S = (off >> 24) & 1; I1 = (off >> 23) & 1; I2 = (off >> 22) & 1
    J1 = (1 ^ I1) ^ S; J2 = (1 ^ I2) ^ S
    return struct.pack('<HH', 0xF000 | (S << 10) | ((off >> 12) & 0x3FF),
                       (0xD000 if link else 0x9000) | (J1 << 13) | (J2 << 11) | ((off >> 1) & 0x7FF))


def bcond(at, target, cond):
    off = target - (at + 4)
    assert off % 2 == 0 and -256 <= off <= 254
    return struct.pack('<H', 0xD000 | (cond << 8) | ((off >> 1) & 0xFF))


def b_t2(at, target):
    off = target - (at + 4)
    assert off % 2 == 0 and -2048 <= off <= 2046
    return struct.pack('<H', 0xE000 | ((off >> 1) & 0x7FF))


def ldr_lit(at, target, rt):
    off = target - ((at + 4) & ~3)
    assert off % 4 == 0 and 0 <= off < 1024 and rt < 8
    return struct.pack('<H', 0x4800 | (rt << 8) | (off >> 2))


def ldr_imm(rt, rn, imm):
    assert imm % 4 == 0 and imm < 128
    return struct.pack('<H', 0x6800 | ((imm >> 2) << 6) | (rn << 3) | rt)


MI, PL, HS = 0x4, 0x5, 0x2
H = lambda *hw: struct.pack('<' + 'H' * len(hw), *hw)


def cave():
    """(bytes, [(address, instruction text, what)]) of P28. Labels: SLEEP 0x0815B3D6, DONE 0x0815B3F4, POLL 0x0815B3F6."""
    A = CAVE
    SLEEP, DONE, POLL, LIT = A + 0x0A, A + 0x28, A + 0x2A, A + 0x38
    prog = [
        (H(0xB570), 'push {r4, r5, r6, lr}', 'r4..r6 are callee-saved; 16 bytes keep the stack 8-aligned'),
        (ldr_lit(A + 0x02, LIT, 4), 'ldr r4, [pc, #0x34]', 'r4 = 0x40016800, the LTDC'),
        (ldr_imm(3, 4, 0x48), 'ldr r3, [r4, #0x48]', 'CDSR'),
        (H(0x075B), 'lsls r3, r3, #0x1d', 'VSYNCS (bit 2) into N'),
        (bcond(A + 0x08, DONE, MI), 'bmi #0x815b3f4', 'in vsync now: return at once, as stock'),
        # SLEEP:
        (ldr_imm(5, 4, 0x14), 'ldr r5, [r4, #0x14]', 'SLEEP: TWCR'),
        (H(0xF3C5, 0x050A), 'ubfx r5, r5, #0, #0xb', 'r5 = TOTALH, the last line of the frame (808)'),
        (ldr_imm(6, 4, 0x44), 'ldr r6, [r4, #0x44]', 'CPSR'),
        (H(0xB2B6), 'uxth r6, r6', 'r6 = CYPOS, the current line'),
        (H(0x3600 | MARGIN_LINES), 'adds r6, #0x5f', 'r6 = CYPOS + 95 (no overflow: CYPOS < 65536)'),
        (H(0x42AE), 'cmp r6, r5', ''),
        (bcond(A + 0x18, POLL, HS), 'bhs #0x815b3f6', 'TOTALH - CYPOS <= 95 (2.0 ms or less left), or CYPOS past TOTALH: poll'),
        (H(0x2001), 'movs r0, #1', ''),
        (H(0x2100), 'movs r1, #0', 'ticks = 1 (64-bit)'),
        (_t4(A + 0x1E, DELAY, True), 'bl #0x813b774', 'cyg_thread_delay(1): sleep to the next 1 ms tick'),
        (ldr_imm(3, 4, 0x48), 'ldr r3, [r4, #0x48]', 'CDSR again'),
        (H(0x075B), 'lsls r3, r3, #0x1d', ''),
        (bcond(A + 0x26, SLEEP, PL), 'bpl #0x815b3d6', 'not in vsync: look at the line again'),
        (H(0xBD70), 'pop {r4, r5, r6, pc}', 'DONE: return'),
        # POLL: the stock loop (check, sched_yield, check again)
        (ldr_imm(3, 4, 0x48), 'ldr r3, [r4, #0x48]', 'POLL: CDSR'),
        (H(0x075B), 'lsls r3, r3, #0x1d', ''),
        (bcond(A + 0x2E, DONE, MI), 'bmi #0x815b3f4', 'in vsync: return'),
        (_t4(A + 0x30, YIELD, True), 'bl #0x8146d80', 'sched_yield(), as stock'),
        (b_t2(A + 0x34, POLL), 'b #0x815b3f6', ''),
        (H(0xBF00), 'nop', 'pad to the literal'),
    ]
    code, listing, at = b'', [], A
    for b, text, what in prog:
        listing.append((at, text, what))
        code += b
        at += len(b)
    assert at == LIT
    code += struct.pack('<I', LTDC)
    return code, listing


CAVE_BYTES, CAVE_LISTING = cave()
CAVE_END = CAVE + len(CAVE_BYTES)
CAVE_CODE_END = CAVE_END - 4             # the literal word 0x40016800 is the last 4 bytes
HOOK = _t4(VSYNC_FN, CAVE, False)        # b.w 0x0815B3CC over the stock "push {r4, lr}; ldr r4, [pc, #0x14]"

# (id, address, stock hex, v11 hex, v12 hex, v11 instruction(s), v12 instruction(s), what)
EDITS = [
    ('P26', 0x080EB4C4, '34f0ccf8', '34f0ccf8', 'aff30080', 'bl #0x811f660', 'nop.w',
     'no SetVariable("tr2.wifi_rssi", rssi) each StateManager tick; its string is still built and freed'),
    ('P24', 0x080EDF9E, '4ff49670', '4ff49670', '4ff00100', 'mov.w r0, #0x12c', 'mov.w r0, #1',
     'picture threads: cyg_thread_delay(1) (was 300) before they lock the queue and wait for work'),
    ('P27', VSYNC_FN, '10b5054c', '10b5054c', HOOK.hex(), 'push {r4, lr}; ldr r4, [pc, #0x14]', 'b.w #0x815b3cc',
     'the vsync wait (GUILib callback +0x1c) goes to P28'),
    ('P25', 0x08116FE6, '4ff49670', '4ff49670', '4ff03200', 'mov.w r0, #0x12c', 'mov.w r0, #0x32',
     'slide animation step: SetPause(50) on the picture queue (was 300)'),
    ('P28', CAVE, None, None, CAVE_BYTES.hex(), '(dead __aeabi_fadd body)', 'the vsync wait, below',
     'sleep in 1 ms ticks until 2 ms before the vsync, then poll as stock'),
    ('P21', VSLOT, b'0.53.8\0\0'.hex(), V11_VERSION.hex(), NEW_VERSION.hex(), '"0.54.11"', '"0.54.12"',
     'the app version string (compared with manifest <v> and guidata tr2version, sent as appversion)'),
]


def stock_bytes(stock, addr, n):
    return stock[addr - BASE:addr - BASE + n].hex()


def resolve(stock):
    """EDITS with the cave's stock / v11 bytes filled in from stock (the block is v11 = stock there; checked)."""
    out = []
    for pid, a, s, b, n, oi, ni, what in EDITS:
        if s is None:
            s = b = stock_bytes(stock, a, len(bytes.fromhex(n)))
        out.append((pid, a, s, b, n, oi, ni, what))
    return out


def lines(b, at):
    from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB, CS_MODE_MCLASS
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB | CS_MODE_MCLASS)
    return [(i.address, f'{i.mnemonic} {i.op_str}'.strip(), i.size) for i in md.disasm(b, at)]


def reads_as(addr, b, text):
    """The bytes at addr read as `text`: the instruction(s) ('; ' between) filling all of them, the string, or the cave."""
    if addr == VSLOT:
        return b.split(b'\0')[0].decode('ascii', 'replace') == text.strip('"') and b.endswith(b'\0')
    if addr == CAVE:
        if text.startswith('(dead'):
            return True
        got = lines(b[:-4], addr)
        return [(a, t) for a, t, _ in got] == [(a, t) for a, t, _ in CAVE_LISTING] and \
            sum(s for *_, s in got) == len(b) - 4 and struct.unpack('<I', b[-4:])[0] == LTDC
    got = lines(b, addr)
    return '; '.join(t for _, t, _ in got) == text and sum(s for *_, s in got) == len(b)


def edits(stock=None):
    """[(id, addr, v11 bytes, v12 bytes)] in address order; sites never overlap."""
    stock = stock or open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    out = [(pid, a, bytes.fromhex(b), bytes.fromhex(n)) for pid, a, _, b, n, *_ in resolve(stock)]
    for x, y in zip(out, out[1:]):
        assert x[1] + len(x[2]) <= y[1], f'{x[0]} and {y[0]} overlap or are out of order'
    return out


def check_table(stock, base):
    """Every site: stock and v11 bytes as listed, old and new bytes read as listed. Raises on any difference."""
    for pid, a, s, b, n, oi, ni, _ in resolve(stock):
        o = a - BASE
        s, b, n = bytes.fromhex(s), bytes.fromhex(b), bytes.fromhex(n)
        assert len(s) == len(b) == len(n), f'{pid} @{a:#x}: lengths'
        assert stock[o:o + len(s)] == s, f'{pid} @{a:#x}: stock is {stock[o:o + len(s)].hex()}, not {s.hex()}'
        assert base[o:o + len(b)] == b, f'{pid} @{a:#x}: {BASE_DIR} is {base[o:o + len(b)].hex()}, not {b.hex()}'
        assert reads_as(a, b, oi), f'{pid} @{a:#x}: {BASE_DIR} bytes do not read as {oi}'
        assert reads_as(a, n, ni), f'{pid} @{a:#x}: new bytes do not read as {ni} ({lines(n, a)})'
    assert DEAD_LO < CAVE and CAVE_END <= DEAD_END and CAVE % 4 == 0


def main():
    assert len(NEW_VERSION) == 8 and NEW_VERSION.endswith(b'\0') and all(0 <= int(x) <= 127 for x in VERSION.split('.'))
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA, 'stock app image is not the brain\'s'
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v11 image is not the built v11'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v11 verify.json does not vouch for this v11'
    img = Image(base)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])
    check_table(stock, base)

    out = bytearray(base)
    applied = []
    rows = {r[1]: r for r in resolve(stock)}
    for pid, addr, old, new in edits(stock):
        o = addr - BASE
        assert 0x1000 <= o and o + len(old) <= img.rom_off, f'{pid} @{addr:#x}: not in the code area'
        out[o:o + len(new)] = new
        row = rows[addr]
        applied.append(dict(id=pid, addr='0x%08x' % addr, file_offset='0x%05x' % o, length=len(new), stock=row[2],
                            old=old.hex(), new=new.hex(), old_insn=row[5], new_insn=row[6], what=row[7]))
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))    # header: cksum of the payload, payload length; version kept
    out = bytes(out)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == base[8:12] and len(out) == len(base)
    assert out[img.rom_off:] == base[img.rom_off:], f'ROMFS (and everything after it) must be {BASE_DIR}\'s'
    assert BASE + len(out) <= 0x08200000
    sites = [(a - BASE, a - BASE + len(o)) for _, a, o, _ in edits(stock)]
    diff = [i for i in range(8, len(out)) if out[i] != base[i]]
    assert all(any(lo <= i < hi for lo, hi in sites) for i in diff), [hex(i) for i in diff[:8]]

    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    line_us = (TOTALW + 1) / PCLK_HZ * 1e6
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                app_version=VERSION, base=dict(build=BASE_DIR, crc='0x%08x' % BASE_CRC, sha256=BASE_SHA),
                stock=dict(crc='0x%08x' % cksum(stock), sha256=STOCK_SHA, size=len(stock)),
                ltdc=dict(pixel_clock_hz=PCLK_HZ, clocks_per_line=TOTALW + 1, lines_per_frame=TOTALH + 1, vsync_lines=VSH + 1,
                          line_us=round(line_us, 4), frame_ms=round(line_us * (TOTALH + 1) / 1000, 4),
                          margin_lines=MARGIN_LINES, margin_ms=round(line_us * (MARGIN_LINES + 2) / 1000, 4), tick_ms=1),
                cave=dict(start='0x%08x' % CAVE, end='0x%08x' % CAVE_END, bytes=len(CAVE_BYTES),
                          listing=[['0x%08x' % a, t, w] for a, t, w in CAVE_LISTING]),
                bytes_changed=len(diff), patches=applied)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v12', meta['crc'], meta['size'], 'bytes; app version', VERSION, ';', len(applied), 'sites,', len(diff),
          'bytes changed against', BASE_DIR, '(header cksum aside)')
    return meta


def show():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    check_table(stock, base)
    for pid, a, s, b, n, oi, ni, what in resolve(stock):
        if a == CAVE:
            print(f'{pid:5s} {a:08x} (file 0x{a - BASE:05x})  {len(n) // 2} bytes of the dead __aeabi_fadd body -> {what}')
            for at, t, w in CAVE_LISTING:
                print(f'          {at:08x}: {t:24s} {w}')
            print(f'          {CAVE_CODE_END:08x}: .word 0x{LTDC:08x}')
            continue
        print(f'{pid:5s} {a:08x} (file 0x{a - BASE:05x})  {b:>16s} -> {n:<16s}  {oi:34s} -> {ni:18s}  {what}')
    print('all stock and v11 bytes found; every new site reads as intended')


if __name__ == '__main__':
    show() if '--show' in sys.argv else main()
