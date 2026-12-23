"""Build the v17 app image into data/firmware/v17/. Offline; serves, installs and writes nothing else.

v17 = v16 (build_v16.py, crc 0xe22e1c27) with the remote's Wi-Fi changed from our server, without the brain
(docs/FIRMWARE-V17.md). The new network name and password reach the remote only in the answer to its own request to its
server (the address it already trusts, config key 7), never in gui_xml. It tries the new network, checks it reaches the
server there (the stock "Pinging & Project KEY" test), and only then saves it to /flash/appconfig.xml; otherwise it puts
the old network back and joins it again. The file is never written with an untested network.
  P36   UpdateFromGuiXml (0x080F90F4): the appConfig attribute read into config key 0 (the Wi-Fi name, "wifiSsid") is read
        into key 0x20 instead, under the name "wifiMove" (the literal at 0x080F920C points at our string). Key 0x20 is
        not one of the 12 keys the config file holds (0..11), so it lives in memory only: the "a move is offered" mark.
        It carries a token, never a name or a password.
  P37   UpdateFromGuiXml: the appConfig "wifiPass" read (into key 1, the Wi-Fi password) is gone (nop.w). With P36, no
        gui_xml can set the Wi-Fi name or password any more (stock: any gui_xml could, in memory, and the next file
        write kept them).
  P38   0x080F074A, in the StateManager's connection check (0x080F0738, every 400 ms while the app runs, the sleep
        counter held): bl CheckConnection -> bl MOVE. MOVE ends in CheckConnection with the same r0 and lr, so the
        stock check runs every time, after the move when there is one.
  P39   MOVE and its strings, in the zero padding after the ROMFS (0x081CA000): v16's ROMFS ends at 0x081C9B16 and the
        region the gate lets differ from stock runs to 0x081CC27E; no ROMFS node reaches it, nothing reads it.
        MOVE, when config key 0x20 holds a mark and Wi-Fi is up:
          1. clears the mark (one try per offer, a crash in the middle boots with the old file);
          2. GET neeo/wifimove from the server address (key 7, the stock HttpRequest, as VerifyProjectKey);
          3. takes the answer only if it is exactly "NEEOWIFI\\0" + name (1..32 bytes) + "\\0" + password (0..63) + "\\0";
          4. keeps copies of keys 0 and 1, sets the new ones (memory only), logs "to [name]" (never the password);
          5. disconnects, Connect() (the stock join: up to 60 s for an address), then CheckBrainIpReachable (the
             stock test: the server's gui address, then projects/checkAirkey answering OK);
          6. both pass: the config file is written (the new network from now on), "saved" logged;
             else: keys 0 and 1 back, "failed (n)" logged, disconnect, Connect() to the old network. The file is not
             touched; if the old network is not there either, the stock check keeps trying it, and at boot the stock
             start (0x0810115C) joins the network the file names whatever the Wi-Fi chip's profile says.
  P21   the app version string "0.54.16" -> "0.54.17" (0x081653D4)
Everything else is v16's byte for byte; the ROMFS files and the memory at start are v16's. The recovery and bootloader
images are never read or written.

usage: python3 tools/fw/build_v17.py           build data/firmware/v17/
       python3 tools/fw/build_v17.py --show    list the sites and the code (writes nothing)
"""
import sys, os, json, struct, hashlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
from build_v12 import _t4, H, lines, ldr_imm
import build_v16 as B16
from build_v15 import add_imm_t3

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
OUT = os.path.join(FW, 'v17')
BASE = 0x080E0000
STOCK_SHA = B16.STOCK_SHA
BASE_DIR, BASE_SHA, BASE_CRC = 'v16', 'a6f6ae577d41eadbc19c65337c0931bab81d001c7d9bf0a69f7dcab808afe3bd', 0xe22e1c27
VERSION = '0.54.17'
VSLOT = B16.VSLOT
OLD_VERSION = b'0.54.16\0'
NEW_VERSION = VERSION.encode('ascii') + b'\0' * (8 - len(VERSION))

# ── the stock functions and objects MOVE uses (docs/FIRMWARE-V17.md §2, from the decompile) ──────────────────────────
MAP = 0x20001608              # the app config: a sorted vector at +0x14 of {key byte, pad, string at +4} (0x14 bytes)
MAPVEC = MAP + 0x14           # +4 data, +8 size in bytes
WS = 0x20001490               # WiFiService (StateManager's network object 0x20001460 + 0x30)
MARK_KEY = 0x20               # P36's key: not in the file (the writer stores keys 0..11)
ASSIGN = 0x08152534           # ustl string assign(str, ptr, len)
STR = 0x081524AC              # ustl string(str, cstr): links to cstr (no copy)
DTOR = 0x081516A8             # string / memblock destructor
GETKEY = 0x080F884C           # string copy of config key: (out, MAP, key)
SETKEY = 0x080F8674           # config key = string (copied): (MAP, key, str)
WSTATUS = 0x0810BC00          # Wi-Fi state: 3 = connected with an address
HTTP = 0x08101384             # HttpRequest(ws, 0 = GET, ip str, path str, query str, &answer): 0 = HTTP 200 and data
STRCMP, STRLEN = 0x08142BBC, 0x08142CBC
LOG = 0x080F984C              # (level, "INF", 0x22, function, format, ...): the remote's log (guilogger)
DISCONNECT = 0x0810BB98       # cc3100 disconnect (connection policy off, state 0)
CONNECT = 0x08100FF8          # Connect(ws): join keys 0/1 (region key 2), save the chip profile; 0 = connected
REACH = 0x08101918            # CheckBrainIpReachable(ws): GET key 3 at key 7 (5 tries), then projects/checkAirkey = OK
WRITE = 0x080F8CFC            # the config writer: /flash/appconfig.xml from keys 0..11
CHECKCONN = 0x08101CF0        # CheckConnection(ws): what the hooked bl called
EMPTY = 0x0816C31C            # the stock "" string

UPDATE_KEY0 = 0x080F9144      # UpdateFromGuiXml: movs r1, #0 before the "wifiSsid" read
SSID_LIT = 0x080F920C         # its literal: the attribute name "wifiSsid" (0x08168E5C)
PASS_CALL = 0x080F9154        # bl 0x080F86A4: the "wifiPass" read into key 1
HOOK = 0x080F074A             # bl CheckConnection in 0x080F0738
CODE = 0x081CA000             # P39: in the ROMFS region's zero padding
ROM_USED_END = 0x081C9B16     # v16's ROMFS ends here (its last file's last byte)
SLACK_END = 0x080E0000 + 0x8CE28 + 390230   # 0x081CC27E: the stock ROMFS end; after it the image must be stock's

MAGIC = b'NEEOWIFI'
MAX_SSID, MAX_PASS = 32, 63
MAX_TOKEN = 32                # the mark is sent as the query: at most this long
EQ, NE, HS, LO, HI = 0x0, 0x1, 0x2, 0x3, 0x8


def t3_bcond(at, target, cond):
    """b<c>.w (T3): +-1 MB."""
    off = target - (at + 4)
    assert -(1 << 20) <= off < (1 << 20) and off % 2 == 0
    S = (off >> 20) & 1; J2 = (off >> 19) & 1; J1 = (off >> 18) & 1
    return H(0xF000 | (S << 10) | (cond << 6) | ((off >> 12) & 0x3F), 0x8000 | (J1 << 13) | (J2 << 11) | ((off >> 1) & 0x7FF))


CN = {EQ: 'eq', NE: 'ne', HS: 'hs', LO: 'lo', HI: 'hi'}


class Asm(B16.Asm):
    def bcw(self, cond, label, what=''):
        self.P.append((None, 4, lambda at, L: t3_bcond(at, L[label], cond), lambda at, L: f'b{CN[cond]}.w #{L[label]:#x}', what))

    def bcn(self, cond, label, what=''):
        self.bc(cond, label, f'b{CN[cond]}', what)

    def call(self, target, what=''):
        self.bl(target, what)

    def movs(self, rd, imm, what=''):
        assert 0 <= imm < 256
        self.op(H(0x2000 | (rd << 8) | imm), f'movs r{rd}, #{imm if imm < 10 else hex(imm)}', what)

    def mov(self, rd, rm, what=''):
        self.op(H(0x4600 | (rm << 3) | rd), f'mov r{rd}, r{rm}', what)

    def cmpi(self, rn, imm, what=''):
        self.op(H(0x2800 | (rn << 8) | imm), f'cmp r{rn}, #{imm if imm < 10 else hex(imm)}', what)

    def addsp(self, rd, imm, what=''):
        assert imm % 4 == 0 and imm < 1024
        self.op(H(0xA800 | (rd << 8) | (imm >> 2)), f'add r{rd}, sp, #{imm if imm < 10 else hex(imm)}', what)

    def strsp(self, rt, imm, what=''):
        self.op(H(0x9000 | (rt << 8) | (imm >> 2)), f'str r{rt}, [sp' + (f', #{imm if imm < 10 else hex(imm)}]' if imm else ']'), what)

    def ldrsp(self, rt, imm, what=''):
        self.op(H(0x9800 | (rt << 8) | (imm >> 2)), f'ldr r{rt}, [sp' + (f', #{imm if imm < 10 else hex(imm)}]' if imm else ']'), what)

    def addw_imm(self, rd, rn, imm, what=''):
        self.op(add_imm_t3(rd, rn, imm), f'add.w r{rd}, r{rn}, #{imm if imm < 10 else hex(imm)}', what)

    def vcall(self, r, off, what=''):
        """r0 = r; its vtable +off called (blx r3)."""
        if r:
            self.mov(0, r)
        self.ldr(3, 0, 0)
        self.ldr(3, 3, off)
        self.op(H(0x4798), 'blx r3', what)

    def log(self, fmt, arg=None, what=''):
        """LOG(3, "INF", 0x22, "WifiMove", fmt[, arg]); arg: ('reg', n) | ('ssid',) (r7 + 9)."""
        if arg == 'ssid':
            self.addw_imm(0, 7, len(MAGIC) + 1)
            self.strsp(0, 4)
        elif arg is not None:
            self.strsp(arg, 4)
        self.lit(0, fmt)
        self.strsp(0, 0, 'the format (and its argument at [sp, #4])')
        self.movs(0, 3)
        self.lit(1, 'S_INF')
        self.movs(2, 0x22)
        self.lit(3, 'S_FUNC')
        self.call(LOG, what)


def setkey(a, key, sp_off, what=''):
    a.lit(0, 'L_MAP')
    a.movs(1, key)
    a.addsp(2, sp_off)
    a.call(SETKEY, what)


def getkey(a, sp_off, key, what=''):
    a.addsp(0, sp_off)
    a.lit(1, 'L_MAP')
    a.movs(2, key)
    a.call(GETKEY, what)


def move():
    a = Asm()
    a.op(H(0xB5F0), 'push {r4, r5, r6, r7, lr}', 'r0 = WiFiService, lr = back into 0x080F074E (P38)')
    a.op(H(0xB0A1), 'sub sp, #0x84', '[sp] [sp+4] call arguments, +8 the answer, +0x10.. strings, +0x80 the password\'s place')
    a.mov(4, 0, 'r4 = WiFiService')
    a.lit(3, 'L_MAPVEC', 'the config\'s vector (sorted by key)')
    a.ldr(1, 3, 4, 'first entry')
    a.ldr(2, 3, 8, 'size in bytes')
    a.op(H(0x440A), 'add r2, r1', 'end')
    a.lab('FIND')
    a.op(H(0x4291), 'cmp r1, r2')
    a.bcw(HS, 'NONE', 'no key 0x20: no move offered (no entry is ever made here)')
    a.op(H(0x7808), 'ldrb r0, [r1]', 'the entry\'s key')
    a.cmpi(0, MARK_KEY)
    a.bcn(EQ, 'FOUND')
    a.op(H(0x3114), 'adds r1, #0x14', 'next entry')
    a.b('FIND')
    a.lab('FOUND')
    a.ldr(0, 1, 0xC, 'the mark\'s length (its string at +4: length +8)')
    a.cmpi(0, 0)
    a.bcw(EQ, 'NONE', 'empty: nothing offered')
    a.mov(7, 1, 'r7 = the mark\'s entry')
    a.cmpi(0, MAX_TOKEN)
    a.bcw(HI, 'CLEAR', 'longer than a token: cleared, no request')
    getkey(a, 0x20, MARK_KEY, 'a copy of the mark: the query (the server checks the token)')
    a.op(H(0x1D38), 'adds r0, r7, #4', 'the mark')
    a.lit(1, 'L_EMPTY')
    a.movs(2, 0)
    a.call(ASSIGN, 'mark = "": one try per offer, before anything else')
    a.call(WSTATUS)
    a.cmpi(0, 3)
    a.bcw(NE, 'NOQ', 'Wi-Fi not up: no move (the server offers it again)')
    a.addsp(0, 0x10)
    a.lit(1, 'S_PATH')
    a.call(STR, 'path "neeo/wifimove"')
    getkey(a, 0x30, 7, 'a copy of key 7: the server\'s address')
    a.movs(0, 0)
    a.strsp(0, 8, 'the answer: none yet')
    a.strsp(0, 0xC)
    a.addsp(0, 0x20)
    a.strsp(0, 0, 'arg 5: &query')
    a.addsp(0, 8)
    a.strsp(0, 4, 'arg 6: &answer')
    a.mov(0, 4)
    a.movs(1, 0, 'GET')
    a.addsp(2, 0x30)
    a.addsp(3, 0x10)
    a.call(HTTP, 'GET http://<key 7>:3000/neeo/wifimove (the stock HttpRequest)')
    a.mov(6, 0, 'r6 = its result')
    for off in (0x30, 0x20, 0x10):
        a.addsp(0, off)
        a.call(DTOR)
    a.ldrsp(5, 8, 'r5 = the answer (or 0)')
    a.cmpi(6, 0)
    a.bcw(NE, 'FREE', 'not 200 with data: no move')
    a.cmpi(5, 0)
    a.bcw(EQ, 'NONE')
    a.vcall(5, 8, 'its data')
    a.mov(7, 0, 'r7 = data')
    a.vcall(5, 0xC, 'its length')
    a.mov(6, 0, 'r6 = length')
    a.cmpi(6, len(MAGIC) + 1 + 2 + 1, 'the shortest: magic, a 1-byte name, an empty password')
    a.bcw(LO, 'FREE')
    a.cmpi(6, len(MAGIC) + 1 + MAX_SSID + 1 + MAX_PASS + 1, 'the longest')
    a.bcw(HI, 'FREE')
    a.op(H(0x19B8), 'adds r0, r7, r6')
    a.op(H(0xF810, 0x0C01), 'ldrb r0, [r0, #-0x1]', 'the last byte')
    a.cmpi(0, 0)
    a.bcw(NE, 'FREE', 'not 0: every string below ends inside the answer')
    a.mov(0, 7)
    a.lit(1, 'S_MAGIC')
    a.call(STRCMP)
    a.cmpi(0, 0)
    a.bcw(NE, 'FREE', 'not "NEEOWIFI": not ours')
    a.addw_imm(0, 7, len(MAGIC) + 1)
    a.call(STRLEN, 'the name\'s length')
    a.op(H(0x1E41), 'subs r1, r0, #1')
    a.cmpi(1, MAX_SSID - 1)
    a.bcw(HI, 'FREE', 'not 1..32')
    a.addw_imm(1, 7, len(MAGIC) + 2)
    a.op(H(0x4401), 'add r1, r0', 'the password: after the name\'s 0')
    a.strsp(1, 0x80)
    a.mov(0, 1)
    a.call(STRLEN, 'the password\'s length')
    a.cmpi(0, MAX_PASS)
    a.bcw(HI, 'FREE', 'over 63')
    a.ldrsp(1, 0x80)
    a.op(H(0x4401), 'add r1, r0')
    a.op(H(0x1C49), 'adds r1, r1, #1', 'after the password\'s 0')
    a.op(H(0x19BA), 'adds r2, r7, r6', 'the answer\'s end')
    a.op(H(0x4291), 'cmp r1, r2')
    a.bcw(NE, 'FREE', 'not exactly the answer: no move')
    a.addsp(0, 0x60)
    a.addw_imm(1, 7, len(MAGIC) + 1)
    a.call(STR, 'the new name (in the answer)')
    a.addsp(0, 0x70)
    a.ldrsp(1, 0x80)
    a.call(STR, 'the new password (in the answer)')
    getkey(a, 0x40, 0, 'a copy of the old name')
    getkey(a, 0x50, 1, 'a copy of the old password')
    a.log('S_TO', 'ssid', 'log "to [name]" (the name only)')
    setkey(a, 0, 0x60, 'key 0 = the new name (memory only)')
    setkey(a, 1, 0x70, 'key 1 = the new password (memory only)')
    a.addsp(0, 0x60)
    a.call(DTOR)
    a.addsp(0, 0x70)
    a.call(DTOR)
    a.vcall(5, 4, 'the answer freed (the config holds copies)')
    a.movs(5, 0)
    a.call(DISCONNECT, 'leave the old network')
    a.mov(0, 4)
    a.call(CONNECT, 'join the new one (stock: up to 60 s for an address; saves the chip profile)')
    a.mov(6, 0)
    a.cmpi(0, 0)
    a.bcw(NE, 'FAIL')
    a.mov(0, 4)
    a.call(REACH, 'the server there: its gui address, then projects/checkAirkey = OK (stock, 5 tries)')
    a.mov(6, 0)
    a.cmpi(0, 0)
    a.bcw(NE, 'FAIL')
    a.lit(0, 'L_MAP')
    a.call(WRITE, '/flash/appconfig.xml: the new network from now on')
    a.log('S_OK', None, 'log "saved"')
    a.b('OLD')
    a.lab('FAIL')
    setkey(a, 0, 0x40, 'key 0 = the old name again')
    setkey(a, 1, 0x50, 'key 1 = the old password again')
    a.log('S_FAIL', 6, 'log "failed (n), back to the old network"')
    a.call(DISCONNECT)
    a.mov(0, 4)
    a.call(CONNECT, 'the old network (its profile saved again); if it fails, CheckConnection keeps trying it')
    a.lab('OLD')
    a.addsp(0, 0x40)
    a.call(DTOR)
    a.addsp(0, 0x50)
    a.call(DTOR)
    a.lab('FREE')
    a.cmpi(5, 0)
    a.bcn(EQ, 'NONE')
    a.vcall(5, 4, 'the answer freed')
    a.b('NONE')
    a.lab('NOQ')
    a.addsp(0, 0x20)
    a.call(DTOR, 'the token copy')
    a.b('NONE')
    a.lab('CLEAR')
    a.op(H(0x1D38), 'adds r0, r7, #4', 'the mark')
    a.lit(1, 'L_EMPTY')
    a.movs(2, 0)
    a.call(ASSIGN, 'mark = ""')
    a.lab('NONE')
    a.mov(0, 4, 'r0 = WiFiService again')
    a.op(H(0xB021), 'add sp, #0x84')
    a.op(H(0xE8BD, 0x40F0), 'pop.w {r4, r5, r6, r7, lr}')
    a.bw(CHECKCONN, 'the stock CheckConnection, as before P38 (returns into 0x080F074E)')
    return a


STRINGS = [('S_PATH', b'neeo/wifimove'), ('S_MAGIC', MAGIC), ('S_ATTR', b'wifiMove'), ('S_INF', b'INF'),
           ('S_FUNC', b'WifiMove'), ('S_TO', b'to [%s]'), ('S_OK', b'saved: on the new network'),
           ('S_FAIL', b'failed (%d): back to the old network')]


def layout():
    """MOVE, its literal pool, then the strings (each 4-aligned, 0-terminated)."""
    a = move()
    # first pass: code size, to place the strings
    lits0 = [('L_MAPVEC', MAPVEC, ''), ('L_EMPTY', EMPTY, ''), ('L_MAP', MAP, '')] + [(k, 0, '') for k, _ in STRINGS]
    code0, *_ = B16.assemble(a, CODE, lits0)
    at, addr, blob = CODE + len(code0), {}, b''
    for k, s in STRINGS:
        addr[k] = at + len(blob)
        blob += s + b'\0' * (4 - len(s) % 4)
    lits = [('L_MAPVEC', MAPVEC, 'the config vector'), ('L_EMPTY', EMPTY, '""'), ('L_MAP', MAP, 'the app config')] + \
        [(k, addr[k], s.decode()) for k, s in STRINGS]
    code, listing, labels, code_end = B16.assemble(move(), CODE, lits)
    assert len(code) == len(code0)
    return code + blob, listing, labels, code_end, lits, addr


CODE_BYTES, CODE_LISTING, CODE_LABELS, CODE_CODE_END, CODE_LITS, STR_ADDR = layout()
CODE_END = CODE + len(CODE_BYTES)
P38 = _t4(HOOK, CODE, True)

EDITS = [
    ('P38', HOOK, None, None, P38.hex(), f'bl #{CHECKCONN:#x}', f'bl #{CODE:#x}', 'the connection check runs MOVE first'),
    ('P36', UPDATE_KEY0, '0021', '0021', '2021', 'movs r1, #0', 'movs r1, #0x20', 'appConfig "wifiMove" -> key 0x20 (was "wifiSsid" -> key 0)'),
    ('P37', PASS_CALL, None, None, 'aff30080', 'bl #0x80f86a4', 'nop.w', 'appConfig "wifiPass" no longer read'),
    ('P36L', SSID_LIT, None, None, struct.pack('<I', STR_ADDR['S_ATTR']).hex(), '.word 0x08168e5c', f'.word {STR_ADDR["S_ATTR"]:#010x}',
     'the attribute name: "wifiMove" (P39\'s string)'),
    ('P21', VSLOT, b'0.53.8\0\0'.hex(), OLD_VERSION.hex(), NEW_VERSION.hex(), '"0.54.16"', '"0.54.17"', 'the app version string'),
]
ROM_EDITS = [('P39', CODE, CODE_BYTES.hex(), 'MOVE, its literals and strings (ROMFS region padding)')]


def resolve(stock):
    out = []
    for pid, a, s, b, n, oi, ni, what in EDITS:
        ln = len(bytes.fromhex(n))
        if s is None:
            s = stock[a - BASE:a - BASE + ln].hex()
        if b is None:
            b = s
        out.append((pid, a, s, b, n, oi, ni, what))
    return out


def reads_as(addr, b, text):
    if addr == VSLOT:
        return b.split(b'\0')[0].decode('ascii', 'replace') == text.strip('"') and b.endswith(b'\0')
    if text.startswith('.word'):
        return len(b) == 4 and struct.unpack('<I', b)[0] == int(text.split()[1], 16)
    got = lines(b, addr)
    return '; '.join(t for _, t, _ in got) == text and sum(s for *_, s in got) == len(b)


def code_reads(b):
    """P39 disassembles to exactly the listing, its literals and strings are the listed ones."""
    n = CODE_CODE_END - CODE
    got = lines(b[:n], CODE)
    ok = [(x, t) for x, t, _ in got] == [(x, t) for x, t, _ in CODE_LISTING] and sum(s for *_, s in got) == n
    ok = ok and all(struct.unpack_from('<I', b, CODE_LABELS[k] - CODE)[0] == v for k, v, _ in CODE_LITS)
    for k, s in STRINGS:
        o = STR_ADDR[k] - CODE
        ok = ok and b[o:o + len(s) + 1] == s + b'\0'
    return ok, got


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
        assert reads_as(a, n, ni), f'{pid} @{a:#x}: new bytes do not read as {ni}: {lines(n, a)}'
    ok, got = code_reads(CODE_BYTES)
    assert ok, f'P39 does not read as listed: {[(hex(x), t) for x, t, _ in got][:400]}'
    o = CODE - BASE
    assert base[o:o + len(CODE_BYTES)] == b'\0' * len(CODE_BYTES), 'P39: v16 is not 0 there'
    assert ROM_USED_END <= CODE and CODE_END <= SLACK_END and CODE % 4 == 0, hex(CODE_END)


def main():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    bverify = json.load(open(os.path.join(FW, BASE_DIR, 'verify.json')))
    assert hashlib.sha256(stock).hexdigest() == STOCK_SHA
    assert hashlib.sha256(base).hexdigest() == BASE_SHA and cksum(base) == BASE_CRC, 'v16 image is not the built v16'
    assert bverify['passed'] and bverify['sha256'] == BASE_SHA, 'v16 verify.json does not vouch for this v16'
    img = Image(base)
    assert img.header_ok() and img.version == bytes([0, 53, 8, 0])
    assert BASE + img.rom_off + img.rom_used == ROM_USED_END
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
    o = CODE - BASE
    out[o:o + len(CODE_BYTES)] = CODE_BYTES
    applied.append(dict(id='P39', addr='0x%08x' % CODE, file_offset='0x%05x' % o, length=len(CODE_BYTES), stock=None,
                        old='00' * len(CODE_BYTES), new=CODE_BYTES.hex(), what=ROM_EDITS[0][3]))
    payload = bytes(out[12:])
    out[0:8] = struct.pack('<II', cksum(payload), len(payload))
    out = bytes(out)
    ni = Image(out)
    assert ni.header_ok() and out[8:12] == base[8:12] and len(out) == len(base)
    assert out[img.rom_off:img.rom_off + img.rom_used] == base[img.rom_off:img.rom_off + img.rom_used]
    assert out[SLACK_END - BASE:] == base[SLACK_END - BASE:]
    sites = [(a - BASE, a - BASE + len(o)) for _, a, o, _ in edits(stock)] + [(o, o + len(CODE_BYTES))]
    diff = [i for i in range(8, len(out)) if out[i] != base[i]]
    assert all(any(lo <= i < hi for lo, hi in sites) for i in diff)
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, 'neeo_release.bin'), 'wb').write(out)
    lst = lambda L: [['0x%08x' % a, t, w] for a, t, w in L]
    meta = dict(crc='0x%08x' % cksum(out), size=len(out), sha256=hashlib.sha256(out).hexdigest(), version=ni.version_str(),
                app_version=VERSION, base=dict(build=BASE_DIR, crc='0x%08x' % BASE_CRC, sha256=BASE_SHA),
                move=dict(start='0x%08x' % CODE, end='0x%08x' % CODE_END, bytes=len(CODE_BYTES), code_bytes=CODE_CODE_END - CODE,
                          listing=lst(CODE_LISTING), strings={k: '0x%08x' % v for k, v in STR_ADDR.items()}),
                bytes_changed=len(diff), patches=applied)
    json.dump(meta, open(os.path.join(OUT, 'build.json'), 'w'), indent=1)
    print('built v17', meta['crc'], len(out), 'bytes; app version', VERSION, ';', len(applied), 'sites,', len(diff),
          f'bytes changed against {BASE_DIR}; MOVE {CODE_CODE_END - CODE} B of code, {len(CODE_BYTES)} B with literals and strings')
    return meta


def show():
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, BASE_DIR, 'neeo_release.bin'), 'rb').read()
    check_table(stock, base)
    for pid, a, s, b, n, oi, ni, what in resolve(stock):
        print(f'{pid:5s} {a:08x}  {what}\n          {oi} -> {ni}')
    print(f'P39   {CODE:08x}  {ROM_EDITS[0][3]}')
    for at, t, w in CODE_LISTING:
        print(f'          {at:08x}: {t:34s} {w}')
    for k, v, w in CODE_LITS:
        print(f'          {CODE_LABELS[k]:08x}: .word 0x{v:08x}  {w}')


if __name__ == '__main__':
    show() if '--show' in sys.argv else main()
