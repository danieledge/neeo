"""Offline verification of data/firmware/v17/neeo_release.bin (build_v17.py). Exit code 0 only if every check passes;
writes data/firmware/v17/verify.json in the form src/fwpatch.js loadPatched()/fwGate expect.

  1. against v16 (built and verified): same length and header version; the ROMFS (every file, its table: the memory at
     start) and everything after the stock ROMFS end are v16's; the differing bytes are all inside the six sites; v16's
     bytes put back give v16.
  2. the sites and what MOVE takes for granted, read from the code:
     - UpdateFromGuiXml's appConfig reads (0x080F913A..0x080F9194) and their attribute names; the literal P36 changes
       is loaded by that one instruction only;
     - 0x080F0738 (the StateManager's connection check) as the hook expects; P39 is reached only from P38;
     - every stock function MOVE calls is the one named (its own log strings), the strings it passes are where it
       says; P39 sits in the zero padding after v16's ROMFS, inside the region the gate lets differ from stock.
  3. emulation (unicorn):
     a. UpdateFromGuiXml's reads, v16 and v17: v16 reads keys 0 wifiSsid, 1 wifiPass, 3, 4, 7, 10, 9; v17 reads key 0x20
        "wifiMove", then 3, 4, 7, 10, 9: no gui_xml sets the Wi-Fi name or password;
     b. 0x080F0738 with MOVE, against a model of the config, the Wi-Fi and the server: no offer, an empty offer, Wi-Fi
        down, the server refusing, 11 malformed answers, a move that works (also an open network, the longest name
        and password), the new network not joining, the server not reachable there. Checked each time: the calls in
        order, the config keys 0/1 after, the file written only after both tests passed and only with the tested
        network, the old network back on any failure, the answer freed once, the log never carrying the password,
        the offer mark cleared before the request, MOVE writing only its own stack frame, CheckConnection reached
        with the same r0 and lr, the sleep counter taken and given back, r4..r11 and sp kept.
  4. the version slot "0.54.17"; src/fwpatch.js pins (CODE_PATCHES.v17 = v16's plus P36, P36L, P37, P38 and P21's
     new bytes; ROM_CODE.v17 = P39); stock with the v17 pins applied equals v17 from byte 4 to the ROMFS.
  5. stock recovery and bootloader unchanged (pinned sha256); the folder holds only the image and its json.

usage: python3 tools/fw/verify_v17.py
"""
import sys, os, json, struct, hashlib, subprocess, re
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v17 as B
import verify_v4 as V4

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
V17 = os.path.join(FW, 'v17')
BASE = B.BASE
RECOVERY_SHA = 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4'
BOOT_SHA = '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47'
results = []


def check(name, ok, detail=''):
    results.append([name, bool(ok)])
    print(('  ok   ' if ok else '  FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    return ok


def lines(img, lo, hi):
    return [(a, t) for a, t, _ in B.lines(img[lo - BASE:hi - BASE], lo)]


def texts(img, lo, hi):
    return [t for _, t in lines(img, lo, hi)]


def word(img, a):
    return struct.unpack_from('<I', img, a - BASE)[0]


def cstr(img, a):
    o = a - BASE
    return img[o:img.index(b'\0', o)].decode('latin-1')


def pool_strings(img, lo, hi):
    """The C strings a function's pc-relative loads (lo..hi) point at."""
    out = set()
    for a, t in lines(img, lo, hi):
        m = re.match(r'ldr r\d, \[pc, #(0x[0-9a-f]+|\d+)\]', t)
        if m:
            v = word(img, ((a + 4) & ~3) + int(m.group(1), 0))
            if BASE <= v < BASE + len(img):
                try:
                    out.add(cstr(img, v))
                except (ValueError, UnicodeDecodeError):
                    pass
    return out


def pc_loads_of(img, target):
    """Every 16-bit `ldr rX, [pc, #imm]` and 32-bit `ldr.w rX, [pc, #+-imm]` in the code area that loads `target`."""
    hits = []
    for o in range(0x1000, V4.CODE_END - BASE - 2, 2):
        a = BASE + o
        h1 = struct.unpack_from('<H', img, o)[0]
        if (h1 & 0xF800) == 0x4800 and ((a + 4) & ~3) + ((h1 & 0xFF) << 2) == target:
            hits.append(a)
        if (h1 & 0xFF7F) == 0xF85F:
            h2 = struct.unpack_from('<H', img, o + 2)[0]
            imm = h2 & 0xFFF
            if ((a + 4) & ~3) + (imm if h1 & 0x80 else -imm) == target:
                hits.append(a)
    return hits


# ── 3a. UpdateFromGuiXml's appConfig reads ──────────────────────────────────────────────────────────────────────────
RAM, RET, STUB = 0x20000000, 0x08000100, 0x08000200


def machine(img):
    from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS
    uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
    uc.mem_map(0x08000000, 0x00200000)
    uc.mem_write(BASE, img)
    uc.mem_map(RAM, 0x00100000)
    return uc


def reads(img):
    from unicorn import UC_HOOK_CODE
    from unicorn import arm_const as A
    uc = machine(img)
    calls, other = [], []
    for n, v in dict(r0=0x20005000, r4=0x20005000, r5=B.MAP, sp=0x20008000).items():
        uc.reg_write(getattr(A, 'UC_ARM_REG_' + n.upper()), v)

    def hook(u, addr, size, _):
        if addr == 0x080F86A4:
            r = [u.reg_read(x) for x in (A.UC_ARM_REG_R0, A.UC_ARM_REG_R1, A.UC_ARM_REG_R2, A.UC_ARM_REG_R3)]
            calls.append((r[1], cstr(img, r[3]), r[0] == B.MAP and r[2] == 0x20005000))
            u.reg_write(A.UC_ARM_REG_PC, u.reg_read(A.UC_ARM_REG_LR) | 1)
        elif addr == 0x080F9194:
            u.emu_stop()
        elif not 0x080F913A <= addr < 0x080F9194:
            other.append(addr)
            u.emu_stop()
    uc.hook_add(UC_HOOK_CODE, hook)
    uc.emu_start(0x080F913A | 1, RET, count=200)
    return calls, other


# ── 3b. the connection check with MOVE ──────────────────────────────────────────────────────────────────────────────
NET = 0x20001460
HEAP, SP0 = 0x20040000, 0x20008000
STRVT, MBVT = 0x081E0B30, 0x081E05E4
ANS_VT = 0x20030000
FN = {B.ASSIGN: 'assign', B.STR: 'str', B.DTOR: 'dtor', B.GETKEY: 'getkey', B.SETKEY: 'setkey', B.WSTATUS: 'wstatus',
      B.HTTP: 'http', B.LOG: 'log', B.DISCONNECT: 'disconnect', B.CONNECT: 'connect', B.REACH: 'reach', B.WRITE: 'write',
      B.CHECKCONN: 'checkconn', 0x080F07E4: 'busy', STUB: 'a_free', STUB + 0x10: 'a_data', STUB + 0x20: 'a_len'}
OLD = (b'Edge-Home', b'old-pass-123')


class World:
    """The config (keys 0..11 and maybe 0x20) as the firmware lays it out, the Wi-Fi, the server and the file."""

    def __init__(self, uc, mark=None, up=3, http=0, body=None, answer_on_error=False, joins=(OLD[0],), reach=0):
        self.uc, self.heap = uc, HEAP
        self.up, self.http_rc, self.body, self.answer_on_error, self.joins, self.reach_rc = up, http, body, answer_on_error, joins, reach
        self.calls, self.logs, self.files, self.freed, self.answer = [], [], [], 0, None
        self.on = OLD[0]                           # the network the remote is on
        keys = {k: b'' for k in range(12)}
        keys.update({0: OLD[0], 1: OLD[1], 2: b'EU', 3: b'projects/home/tr2/gui_xml', 7: b'192.0.2.50'})
        if mark is not None:
            keys[B.MARK_KEY] = mark
        self.entries = {}
        vec = self.alloc(0x14 * len(keys))
        for i, k in enumerate(sorted(keys)):
            e = vec + 0x14 * i
            uc.mem_write(e, bytes([k, 0, 0, 0]))
            self.put_str(e + 4, keys[k], own=True)
            self.entries[k] = e + 4
        uc.mem_write(B.MAPVEC, struct.pack('<IIII', MBVT, vec, 0x14 * len(keys), 0x14 * len(keys)))
        uc.mem_write(ANS_VT, struct.pack('<III', 0, (STUB + 0x00) | 1, (STUB + 0x10) | 1) + struct.pack('<I', (STUB + 0x20) | 1))

    def alloc(self, n):
        a = self.heap
        self.heap += (n + 15) & ~15
        return a

    def put_str(self, obj, val, own):
        d = self.alloc(len(val) + 1)
        self.uc.mem_write(d, val + b'\0')
        self.uc.mem_write(obj, struct.pack('<IIII', STRVT, d, len(val), len(val) + 1 if own else 0))

    def get_str(self, obj):
        vt, d, n, cap = struct.unpack('<IIII', self.uc.mem_read(obj, 16))
        return bytes(self.uc.mem_read(d, n)) if n else b''

    def key(self, k):
        return self.get_str(self.entries[k])

    def cmem(self, a):
        out = b''
        while True:
            c = bytes(self.uc.mem_read(a, 1))
            if c == b'\0':
                return out
            out += c
            a += 1

    def call(self, nm, r, sp):
        u = self.uc
        stack = struct.unpack('<II', u.mem_read(sp, 8))
        if nm == 'assign':
            self.calls.append(('assign', r[0], r[2]))
            u.mem_write(r[0] + 4, struct.pack('<II', r[1], r[2]))
            return r[0]
        if nm == 'str':
            v = self.cmem(r[1]) if r[1] else b''
            u.mem_write(r[0], struct.pack('<IIII', STRVT, r[1] or B.EMPTY, len(v), 0))
            self.calls.append(('str', v))
            return r[0]
        if nm == 'dtor':
            self.calls.append(('dtor', r[0] - sp))
            return r[0]
        if nm == 'getkey':
            assert r[1] == B.MAP
            v = self.key(r[2])
            self.put_str(r[0], v, own=True)
            self.calls.append(('getkey', r[2]))
            return r[0]
        if nm == 'setkey':
            assert r[0] == B.MAP
            v = self.get_str(r[2])
            self.put_str(self.entries[r[1]], v, own=True)
            self.calls.append(('setkey', r[1], v))
            return 0
        if nm == 'wstatus':
            self.calls.append(('wstatus',))
            return self.up
        if nm == 'http':
            ip, path, query = self.get_str(r[2]), self.get_str(r[3]), self.get_str(stack[0])
            self.calls.append(('http', r[0] == B.WS and r[1] == 0, ip, path, query, self.key(B.MARK_KEY)))
            if self.body is not None and (self.http_rc == 0 or self.answer_on_error):
                d = self.alloc(len(self.body) + 4)
                u.mem_write(d, self.body + b'\xA5\xA5\xA5\xA5')       # not 0 after the end: nothing may read on
                self.answer = self.alloc(16)
                u.mem_write(self.answer, struct.pack('<III', ANS_VT, d, len(self.body)))
                u.mem_write(stack[1], struct.pack('<I', self.answer))
            return self.http_rc
        if nm == 'a_data':
            return struct.unpack('<I', u.mem_read(r[0] + 4, 4))[0]
        if nm == 'a_len':
            return struct.unpack('<I', u.mem_read(r[0] + 8, 4))[0]
        if nm == 'a_free':
            self.freed += 1
            self.calls.append(('free',))
            return 0
        if nm == 'log':
            fmt = self.cmem(stack[0]).decode()
            arg = stack[1]
            msg = fmt.replace('%s', self.cmem(arg).decode('latin-1')) if '%s' in fmt else fmt.replace('%d', str(arg - (1 << 32) if arg >> 31 else arg))
            ok = r[0] == 3 and self.cmem(r[1]) == b'INF' and r[2] == 0x22 and self.cmem(r[3]) == b'WifiMove'
            self.logs.append(msg)
            self.calls.append(('log', msg, ok))
            return 0
        if nm == 'disconnect':
            self.on = None
            self.calls.append(('disconnect',))
            return 0
        if nm == 'connect':
            ssid, pw = self.key(0), self.key(1)
            self.calls.append(('connect', ssid, pw, r[0] == B.WS))
            if ssid in self.joins:
                self.on = ssid
                return 0
            return 0xFFFFFFFF
        if nm == 'reach':
            self.calls.append(('reach', self.on, r[0] == B.WS))
            return self.reach_rc
        if nm == 'write':
            self.files.append((self.key(0), self.key(1)))
            self.calls.append(('write', r[0] == B.MAP))
            return 0
        if nm == 'checkconn':
            self.calls.append(('checkconn', r[0] == B.WS, self.lr & ~1))
            return 0
        if nm == 'busy':
            self.calls.append(('busy', r[0] == 0x20001574, r[1]))
            return 0
        raise AssertionError(nm)


def run(img, **kw):
    from unicorn import UC_HOOK_CODE, UC_HOOK_MEM_WRITE
    from unicorn import arm_const as A
    uc = machine(img)
    W = World(uc, **kw)
    init = dict(r0=NET, r4=0x44444444, r5=0x55555555, r6=0x66666666, r7=0x77777777, r8=0x88888888, r9=0x99999999,
                r10=0xAAAAAAAA, r11=0xBBBBBBBB, sp=SP0, lr=RET | 1)
    for n, v in init.items():
        uc.reg_write(getattr(A, 'UC_ARM_REG_' + n.upper()), v)
    other, writes, frame = [], [], {}
    leaf = [(B.STRCMP, B.STRCMP + 0x100), (B.STRLEN, B.STRLEN + 0x60)]

    def hook(u, addr, size, _):
        if addr in FN:
            r = [u.reg_read(x) for x in (A.UC_ARM_REG_R0, A.UC_ARM_REG_R1, A.UC_ARM_REG_R2, A.UC_ARM_REG_R3)]
            sp = u.reg_read(A.UC_ARM_REG_SP)
            if FN[addr] == 'http':
                frame['sp'] = sp
            W.lr = u.reg_read(A.UC_ARM_REG_LR)
            u.reg_write(A.UC_ARM_REG_R0, W.call(FN[addr], r, sp) & 0xFFFFFFFF)
            u.reg_write(A.UC_ARM_REG_PC, u.reg_read(A.UC_ARM_REG_LR) | 1)
        elif not (0x080F0738 <= addr < 0x080F075C or B.CODE <= addr < B.CODE_CODE_END or any(lo <= addr < hi for lo, hi in leaf)):
            other.append(hex(addr))
            u.emu_stop()

    def wr(u, access, addr, size, value, _):
        pc = u.reg_read(A.UC_ARM_REG_PC)
        if B.CODE <= pc < B.CODE_CODE_END:
            writes.append((pc, addr, size))
    uc.hook_add(UC_HOOK_CODE, hook)
    uc.hook_add(UC_HOOK_MEM_WRITE, wr)
    uc.emu_start(0x080F0738 | 1, RET, count=400_000)
    after = {n: uc.reg_read(getattr(A, 'UC_ARM_REG_' + n.upper())) for n in ('sp', 'pc', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11')}
    kept = all(after[k] == init[k] for k in ('sp', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11')) and after['pc'] == RET
    # MOVE writes only its own frame: P38's bl leaves sp at SP0 - 16 (0x080F0738 pushed 4 registers), MOVE takes 20 + 0x84
    lo, hi = SP0 - 16 - 20 - 0x84, SP0 - 16
    own = all(lo <= a and a + s <= hi for _, a, s in writes)
    return W, kept and not other, own, other


def body(ssid, pw, magic=B.MAGIC, extra=b''):
    return magic + b'\0' + ssid + b'\0' + pw + b'\0' + extra


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    v16 = open(os.path.join(FW, 'v16', 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(V17, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(V17, 'build.json')))
    v16v = json.load(open(os.path.join(FW, 'v16', 'verify.json')))
    print('1. against v16')
    check('v17: base is the built and verified v16 (sha256, crc 0xe22e1c27)',
          hashlib.sha256(v16).hexdigest() == B.BASE_SHA and cksum(v16) == B.BASE_CRC and v16v['passed'] and v16v['sha256'] == B.BASE_SHA)
    check('v17: sha256 and file cksum = build.json; differs from v16',
          hashlib.sha256(new).hexdigest() == meta['sha256'] and '0x%08x' % cksum(new) == meta['crc'] and new != v16)
    a, b = Image(v16), Image(new)
    check('v17: header: cksum of the payload and payload length', b.header_ok())
    check('v17: header version bytes 0.53.8, as every build', new[8:12] == v16[8:12] == bytes([0, 53, 8, 0]))
    check('v17: same length as v16 and stock', len(new) == len(v16) == len(stock))
    ra, rb = a.romfs(), b.romfs()
    check('v17: the ROMFS is v16\'s: its table and every file byte for byte (the pictures, fonts and screens at start)',
          b.rom_off == a.rom_off and new[a.rom_off:a.rom_off + a.rom_used] == v16[a.rom_off:a.rom_off + a.rom_used]
          and ra.files() == rb.files() and rb.used == ra.used)
    check('v17: everything after the stock ROMFS end (0x081CC27E) is v16\'s (and stock\'s, the gate compares it)',
          new[B.SLACK_END - BASE:] == v16[B.SLACK_END - BASE:] == stock[B.SLACK_END - BASE:])
    check('v17: the memory at start is v16\'s: the slab set-up and pools unchanged (0x080FF4E0..0x081001D0); the new code '
          'runs in the StateManager\'s connection check only',
          new[0x080FF4E0 - BASE:0x081001D0 - BASE] == v16[0x080FF4E0 - BASE:0x081001D0 - BASE])
    ed = B.edits(stock)
    sites = [(x - BASE, x - BASE + len(o)) for _, x, o, _ in ed] + [(B.CODE - BASE, B.CODE_END - BASE)]
    diff = [i for i in range(8, len(new)) if new[i] != v16[i]]
    check(f'v17: the {len(diff)} differing bytes (header cksum aside) are all inside the six sites',
          diff and all(any(lo <= i < hi for lo, hi in sites) for i in diff))
    back = bytearray(new)
    for _, x, o, _ in ed:
        back[x - BASE:x - BASE + len(o)] = o
    back[B.CODE - BASE:B.CODE_END - BASE] = b'\0' * (B.CODE_END - B.CODE)
    check('v17: v16\'s bytes put back at the sites give v16 exactly (header aside)', bytes(back[8:]) == v16[8:])

    nan = b.romfs().files().get('/Naneye_top_bitmap.bin.gz')
    check('v17: /rom/Naneye_top_bitmap.bin.gz is there (4411 B; without it BootStagePeripherals 0x080ED64C loops at boot)',
          nan is not None and len(nan) == 4411)
    print('2. the sites')
    try:
        B.check_table(stock, v16)
        tab = True
    except AssertionError as e:
        tab = str(e)
    check('v17: every site\'s stock and v16 bytes as listed; the new bytes, MOVE\'s code, literals and strings disassemble '
          'and read exactly as listed', tab is True, str(tab))
    check('v17: the new bytes at each site are the listed ones; P39 is in the image', all(new[x - BASE:x - BASE + len(n)] == n for _, x, _, n in ed)
          and new[B.CODE - BASE:B.CODE_END - BASE] == B.CODE_BYTES)
    want = ['mov r4, r0', 'cmp r0, #0', 'beq #0x80f91e4', 'mov r2, r0', 'ldr r3, [pc, #0xc8]', 'movs r1, #0', 'mov r0, r5',
            'bl #0x80f86a4', 'ldr r3, [pc, #0xc0]', 'mov r2, r4', 'movs r1, #1', 'mov r0, r5', 'bl #0x80f86a4']
    names = [cstr(v16, word(v16, x)) for x in range(0x080F920C, 0x080F9228, 4)]
    check('v17 P36/P37: UpdateFromGuiXml (0x080F90F4) reads <doc><appConfig> attributes into config keys: wifiSsid -> 0 '
          '(0x080F9148), wifiPass -> 1 (0x080F9154), guiLoc 3, guiDataLoc 4, cp6Ipv4 7, powerSaveTimeout 10, neeolink 9; '
          'r5 = the config, r4 = the element',
          texts(v16, 0x080F913A, 0x080F9158) == want and names == ['wifiSsid', 'wifiPass', 'guiLoc', 'guiDataLoc', 'cp6Ipv4', 'powerSaveTimeout', 'neeolink'],
          f'{texts(v16, 0x080F913A, 0x080F9158)} {names}')
    check('v17 P36L: the literal 0x080F920C is loaded by one instruction only (0x080F9142); v17 points it at "wifiMove" '
          '(P39), v16 at "wifiSsid"', pc_loads_of(v16, B.SSID_LIT) == [0x080F9142] and pc_loads_of(new, B.SSID_LIT) == [0x080F9142]
          and cstr(new, word(new, B.SSID_LIT)) == 'wifiMove' and cstr(v16, word(v16, B.SSID_LIT)) == 'wifiSsid')
    want = ['push {r3, r4, r5, lr}', 'ldr r4, [pc, #0x20]', 'mov r5, r0', 'movs r1, #1', 'mov r0, r4', 'bl #0x80f07e4',
            'add.w r0, r5, #0x30', 'bl #0x8101cf0', 'mov r0, r4', 'movs r1, #0', 'pop.w {r3, r4, r5, lr}', 'b.w #0x80f07e4']
    check('v17 P38: 0x080F0738 (the StateManager\'s connection check, called with 0x20001460 every 400 ms in app state 3 '
          'when no sleep is due, 0x080EDA90) takes the sleep counter (0x080F07E4 +1), calls CheckConnection(r5 + 0x30 = '
          'WiFiService 0x20001490), gives the counter back; v17 calls MOVE in its place',
          texts(v16, 0x080F0738, 0x080F075A) == want and word(v16, 0x080F075C) == 0x20001574
          and texts(new, 0x080F0738, 0x080F075A) == [t if t != 'bl #0x8101cf0' else f'bl #{B.CODE:#x}' for t in want])
    br, ptr, mw = V4.refs_into(new, B.CODE, B.CODE_END)
    code_br = [x for x in br if x[1] < B.CODE_CODE_END]
    data_br = [x for x in br if x[1] >= B.CODE_CODE_END]
    msr = all(lines(new, s_, s_ + 4) == [(s_, 'msr basepri, r5')] and new[s_ - BASE:s_ - BASE + 4] == v16[s_ - BASE:s_ - BASE + 4] for s_, _ in data_br)
    check('v17: the only way into P39\'s code is P38 (to its start); no pointer or MOVW to it (the two branch-shaped '
          'words that "land" in its strings are v16\'s own `msr basepri, r5` at 0x081451E8 and 0x08145220, not branches)',
          code_br == [(B.HOOK, B.CODE)] and not ptr and not mw and msr and [s_ for s_, _ in data_br] == [0x081451E8, 0x08145220], f'{br} {ptr} {mw}')
    fns = [(B.CONNECT, 0x100, {'Connect', 'Connecting to [%s]...', 'Connect failed...'}),
           (B.REACH, 0x1C8, {'CheckBrainIpReachable', 'Pinging & Project KEY %s: %s', 'HB triggered while not connected.'}),
           (B.WRITE, 0x190, {'/flash/appconfig.xml', 'appConfig'}),
           (B.HTTP, 0x118, {'HttpRequest', 'No free sockets available'}),
           (B.CHECKCONN, 0x104, {'CheckConnection', 'Brain found, all good.'}),
           (0x0810BCC0, 0x88, {'cc3100_network_save_and_enable_fastconnect'}),
           (0x080F90F4, 0x150, {'UpdateFromGuiXml', 'appConfig'}),
           (0x08101730, 0x1E8, {'VerifyProjectKey', 'projects/checkAirkey', 'OK'})]
    miss = [hex(f) for f, n, s in fns if not s <= pool_strings(v16, f, f + n)]
    check('v17: the stock functions MOVE calls are the ones named (their own log strings): Connect 0x08100FF8 (which '
          'saves the chip\'s profile, 0x0810BCC0), CheckBrainIpReachable 0x08101918, the config writer 0x080F8CFC, '
          'HttpRequest 0x08101384, CheckConnection 0x08101CF0; VerifyProjectKey asks projects/checkAirkey for "OK"',
          not miss, str(miss))
    hp = texts(v16, 0x081017E8, 0x081017FA)
    check('v17: MOVE calls HttpRequest as VerifyProjectKey does: r0 WiFiService, r1 0 (GET), r2 the address string, '
          'r3 the path, [sp] the query, [sp+4] &answer; the answer\'s data and length through its vtable +8 / +0xc',
          hp == ['add r3, sp, #8', 'strd r5, r3, [sp]', 'mov r2, r6', 'add r3, sp, #0x30', 'movs r1, #0', 'ldr r0, [pc, #0x100]', 'bl #0x8101384']
          and word(v16, 0x081018F8) == B.WS and texts(v16, 0x08101812, 0x08101818) == ['ldr r3, [r0]', 'ldr r3, [r3, #8]', 'blx r3']
          and texts(v16, 0x0810181E, 0x08101824) == ['ldr r3, [r0]', 'ldr r3, [r3, #0xc]', 'blx r3'], str(hp))
    st = texts(v16, 0x0810115C, 0x08101228)
    check('v17: at the start (0x0810115C, five tries from the boot path) the stock code joins the network config key 0 '
          'names (Connect) whenever the Wi-Fi chip\'s saved profile is another one or not connected: a reboot in the middle '
          'of a move comes back on the network in the file',
          st.count('bl #0x810bde8') == 1 and st.count('bl #0x81515a4') == 1 and st.count('bl #0x8100ff8') == 1
          and st.count('bl #0x810bc00') == 1 and lines(v16, 0x081011E6, 0x081011EA) == [(0x081011E6, 'bl #0x8100ff8')]
          and any(t.startswith('bl #0x8101240') for t in texts(v16, 0x080EEA34, 0x080EEB40)), str(st[:8]))
    rom_end = BASE + a.rom_off + a.rom_used
    check('v17 P39: in the zero padding after v16\'s ROMFS (its last byte 0x081C9B15; MOVE 0x081CA000..'
          f'{B.CODE_END:#x}), inside the ROMFS region the gate lets differ from stock (to 0x081CC27E); v16 and stock have 0 '
          'or ROMFS padding there; no ROMFS node reaches it', rom_end == B.ROM_USED_END <= B.CODE and B.CODE_END <= B.SLACK_END
          and v16[B.CODE - BASE:B.CODE_END - BASE] == b'\0' * (B.CODE_END - B.CODE)
          and max(nd.offset + nd.size for nd in rb.nodes) + BASE + b.rom_off <= B.CODE)
    strs = {k: cstr(new, v) for k, v in B.STR_ADDR.items()}
    check('v17 P39\'s strings: "neeo/wifimove", "NEEOWIFI", "wifiMove", "INF", "WifiMove" and three log formats, none '
          'with a password', strs == {k: s.decode() for k, s in B.STRINGS} and not any('pass' in s.lower() for s in strs.values()))

    print('3. emulation')
    try:
        import unicorn  # noqa: F401
        have = True
    except ImportError:
        have = False
    if check('v17 emulation: unicorn available', have):
        c16, o16 = reads(v16)
        c17, o17 = reads(new)
        check('v17 emulated UpdateFromGuiXml: v16 reads wifiSsid -> key 0 and wifiPass -> key 1; v17 reads "wifiMove" -> key '
              '0x20 and no Wi-Fi name or password; guiLoc, guiDataLoc, cp6Ipv4, powerSaveTimeout and neeolink as before',
              not o16 and not o17 and [c[:2] for c in c16] == [(0, 'wifiSsid'), (1, 'wifiPass'), (3, 'guiLoc'), (4, 'guiDataLoc'), (7, 'cp6Ipv4'), (10, 'powerSaveTimeout'), (9, 'neeolink')]
              and [c[:2] for c in c17] == [(0x20, 'wifiMove'), (3, 'guiLoc'), (4, 'guiDataLoc'), (7, 'cp6Ipv4'), (10, 'powerSaveTimeout'), (9, 'neeolink')]
              and all(c[2] for c in c16 + c17), f'{c16} {c17} {o16} {o17}')

        NEWN, NEWP = b'Made-Up-IoT', b'n3w-p4ss-word'
        HEAD = [('busy', True, 1)]
        TAIL = [('checkconn', True, 0x080F074E), ('busy', True, 0)]
        REQ = [('getkey', 0x20), ('assign', None, 0), ('wstatus',), ('str', b'neeo/wifimove'), ('getkey', 7),
               ('http', True, b'192.0.2.50', b'neeo/wifimove', b'tok', b''), ('dtor', 0x30), ('dtor', 0x20), ('dtor', 0x10)]

        def norm(calls):
            return [('assign', None, c[2]) if c[0] == 'assign' else c for c in calls]

        def same(W, want):
            return norm(W.calls) == want

        quiet = []
        for what, kw in [('no offer (key 0x20 never set)', {}), ('an empty offer (key 0x20 "")', dict(mark=b''))]:
            W, ok, own, other = run(new, **kw)
            quiet.append(ok and own and same(W, HEAD + TAIL) and W.key(0) == OLD[0] and not W.files)
        check('v17 emulated, no move offered (no key 0x20, or it is empty): the sleep counter, CheckConnection(WiFiService) '
              'returning into 0x080F074E, the counter back: as v16, nothing else called or written', all(quiet))

        W, ok, own, other = run(new, mark=b'tok', up=1)
        check('v17 emulated, an offer while Wi-Fi is down: the token copied, the mark cleared (one try per offer), no '
              'request, the copy freed, no change, CheckConnection as before',
              ok and own and same(W, HEAD + [('getkey', 0x20), ('assign', None, 0), ('wstatus',), ('dtor', 0x20)] + TAIL)
              and W.key(B.MARK_KEY) == b'' and W.key(0) == OLD[0], f'{W.calls} {other}')
        W, ok, own, other = run(new, mark=b'x' * 33)
        W2, ok2, own2, o2 = run(new, mark=b'y' * 32, http=1)
        check('v17 emulated, a mark longer than 32 bytes: cleared, no request; 32 bytes: sent as the query',
              ok and own and same(W, HEAD + [('assign', None, 0)] + TAIL) and W.key(B.MARK_KEY) == b''
              and ok2 and own2 and [c for c in W2.calls if c[0] == 'http'][0][4] == b'y' * 32, f'{W.calls} {W2.calls}')

        res = []
        for rc, ans in ((1, False), (9, True), (4, False)):
            W, ok, own, other = run(new, mark=b'tok', http=rc, body=body(NEWN, NEWP), answer_on_error=ans)
            res.append(ok and own and same(W, HEAD + REQ + ([('free',)] if ans else []) + TAIL) and W.freed == int(ans)
                       and W.key(0) == OLD[0] and W.key(1) == OLD[1] and not W.files)
        check('v17 emulated, the server refuses (HTTP not 200, a timeout with or without an answer, no socket): one request '
              '(GET neeo/wifimove?<the token> at key 7\'s address; the mark already cleared when it goes), an answer freed '
              'if there is one, no change, no join', all(res))

        bad = [('the wrong magic', body(NEWN, NEWP, magic=b'NEEOWIFX')), ('no magic', NEWN + b'\0' + NEWP + b'\0'),
               ('no final 0', body(NEWN, NEWP)[:-1]), ('bytes after the password', body(NEWN, NEWP, extra=b'x\0')),
               ('an empty name', body(b'', NEWP)), ('a 33-byte name', body(b'N' * 33, NEWP)),
               ('a 64-byte password', body(NEWN, b'p' * 64)), ('only the magic', B.MAGIC + b'\0'),
               ('too short', b'NEEOWI\0'), ('too long (200 bytes)', body(NEWN, NEWP) + b'\0' * 160),
               ('no 0 after the name', B.MAGIC + b'\0' + NEWN)]
        res = []
        for what, bd in bad:
            W, ok, own, other = run(new, mark=b'tok', body=bd)
            good = ok and own and norm(W.calls)[:len(HEAD + REQ)] == HEAD + REQ and norm(W.calls)[len(HEAD + REQ):] == [('free',)] + TAIL \
                and W.freed == 1 and W.key(0) == OLD[0] and W.key(1) == OLD[1] and not W.files and not W.logs
            res.append(good)
            if not good:
                print('    ', what, norm(W.calls)[len(HEAD + REQ):], other)
        check(f'v17 emulated, {len(bad)} malformed answers (wrong or no magic, no final 0, extra bytes, an empty or 33-byte '
              'name, a 64-byte password, only the magic, too short, too long, no 0 after the name): the answer freed, no '
              'change, no join, nothing logged', all(res))

        def moved(W, n, p, ok, own, files):
            want = HEAD + REQ + [('str', n), ('str', p), ('getkey', 0), ('getkey', 1), ('log', f'to [{n.decode()}]', True),
                                 ('setkey', 0, n), ('setkey', 1, p), ('dtor', 0x60), ('dtor', 0x70), ('free',), ('disconnect',),
                                 ('connect', n, p, True), ('reach', n, True), ('write', True), ('log', 'saved: on the new network', True),
                                 ('dtor', 0x40), ('dtor', 0x50)] + TAIL
            return ok and own and same(W, want) and W.files == files and W.key(0) == n and W.key(1) == p and W.freed == 1 \
                and not any(p and p.decode() in m for m in W.logs)

        res = []
        for n, p in ((NEWN, NEWP), (b'Guest', b''), (b'S' * 32, b'P' * 63)):
            W, ok, own, other = run(new, mark=b'tok', body=body(n, p), joins=(OLD[0], n))
            res.append(moved(W, n, p, ok, own, [(n, p)]))
            if not res[-1]:
                print('    ', W.calls, other)
        check('v17 emulated, a move that works (a WPA network, an open one, a 32-byte name with a 63-byte password): copies of '
              'the old name and password, "to [name]" logged, keys 0 and 1 set, the answer freed, disconnect, Connect() '
              'with the new name and password, CheckBrainIpReachable on the new network, then the file written once with '
              'exactly the tested network, "saved" logged; the password in no log line', all(res))

        def back(W, ok, own, joined_new):
            want = HEAD + REQ + [('str', NEWN), ('str', NEWP), ('getkey', 0), ('getkey', 1), ('log', f'to [{NEWN.decode()}]', True),
                                 ('setkey', 0, NEWN), ('setkey', 1, NEWP), ('dtor', 0x60), ('dtor', 0x70), ('free',), ('disconnect',),
                                 ('connect', NEWN, NEWP, True)] + ([('reach', NEWN, True)] if joined_new else []) + \
                [('setkey', 0, OLD[0]), ('setkey', 1, OLD[1]), ('log', f'failed ({-1 if not joined_new else 3}): back to the old network', True),
                 ('disconnect',), ('connect', OLD[0], OLD[1], True), ('dtor', 0x40), ('dtor', 0x50)] + TAIL
            return ok and own and same(W, want) and not W.files and W.key(0) == OLD[0] and W.key(1) == OLD[1] and W.on == OLD[0] and W.freed == 1

        W1, ok1, own1, o1 = run(new, mark=b'tok', body=body(NEWN, NEWP), joins=(OLD[0],))
        W2, ok2, own2, o2 = run(new, mark=b'tok', body=body(NEWN, NEWP), joins=(OLD[0], NEWN), reach=3)
        check('v17 emulated, the new network does not join (wrong password, out of range): keys 0 and 1 back to the old '
              'ones, "failed (-1)" logged, disconnect, Connect() with the old name and password (on it again), the file '
              'never written', back(W1, ok1, own1, False), f'{norm(W1.calls)[len(HEAD + REQ):]} {o1}')
        check('v17 emulated, it joins but the server is not reachable there (CheckBrainIpReachable fails): the same way '
              'back, the file never written', back(W2, ok2, own2, True), f'{norm(W2.calls)[len(HEAD + REQ):]} {o2}')
        W3, ok3, own3, o3 = run(new, mark=b'tok', body=body(NEWN, NEWP), joins=())
        check('v17 emulated, neither network joins: the old name and password are in memory again and the file is v16\'s '
              'old one (untouched); the stock CheckConnection then keeps trying the old network', ok3 and own3 and not W3.files
              and W3.key(0) == OLD[0] and W3.key(1) == OLD[1] and norm(W3.calls)[-2:] == TAIL)

    print('4. version and pins')
    vs = B.VSLOT - BASE
    check('v17: the version slot reads "0.54.17", NUL padded; v16\'s read "0.54.16"',
          new[vs:vs + 8] == B.NEW_VERSION and v16[vs:vs + 8] == B.OLD_VERSION and B.NEW_VERSION.split(b'\0')[0] == b'0.54.17')
    js = subprocess.run(['node', '-e', "import('./src/fwpatch.js').then(m => console.log(JSON.stringify({p: m.CODE_PATCHES, "
                         "r: m.ROM_CODE, v: m.FW_VERSIONS, b: m.FW_BUILDS, s: m.STOCK})))"], cwd=ROOT, capture_output=True, text=True)
    try:
        J = json.loads(js.stdout)
    except ValueError:
        J = None
    if check('v17: src/fwpatch.js loads', J is not None, js.stderr[-300:]):
        p16, p17 = J['p'].get('v16', []), J['p'].get('v17', [])
        mine = {x - BASE for _, x, _, _ in ed}
        want = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p16 if p['at'] not in mine] + \
            [dict(at=x - BASE, old=stock[x - BASE:x - BASE + len(n)].hex(), new=n.hex()) for _, x, _, n in ed]
        want.sort(key=lambda p: p['at'])
        got = [dict(at=p['at'], old=p['old'], new=p['new']) for p in p17]
        check('v17: CODE_PATCHES.v17 = v16\'s pins plus P36, P36L, P37, P38 and P21\'s new bytes, in offset order, no overlap',
              got == want and all(x['at'] + len(x['old']) // 2 <= y['at'] for x, y in zip(got, got[1:])))
        rc = (J.get('r') or {}).get('v17', [])
        check('v17: ROM_CODE.v17 pins P39: its offset and every byte', [(p['at'], p['new']) for p in rc] == [(B.CODE - BASE, B.CODE_BYTES.hex())])
        check('v17: FW_BUILDS.v17 = \'v17\', FW_VERSIONS.v17 = \'0.54.17\' (v16 still \'0.54.16\')',
              J['b'].get('v17') == 'v17' and J['v'].get('v17') == B.VERSION and J['v'].get('v16') == '0.54.16')
        off = a.rom_off
        want_img = bytearray(stock[:off])
        for p in p17:
            want_img[p['at']:p['at'] + len(p['old']) // 2] = bytes.fromhex(p['new'])
        check('v17: stock with the v17 pins applied equals v17 from byte 4 to the ROMFS (what the gate compares)',
              bytes(want_img[4:]) == new[4:off] and J['s']['romOff'] == off)

    print('5. the rest')
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check('v17: stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check('v17: the folder holds only the image and its json', set(os.listdir(V17)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    badl = [x for x, ok in results if not ok]
    print(f'v17: {len(results) - len(badl)} of {len(results)} checks passed' + (f'; FAILED: {badl}' if badl else ''))
    json.dump(dict(passed=not badl, checks=results, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(V17, 'verify.json'), 'w'), indent=1)
    return not badl


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
