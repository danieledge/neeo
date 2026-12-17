"""Offline verification of data/firmware/v5/neeo_release.bin and data/firmware/v3w/neeo_release.bin (build_v5.py).
Exit code 0 only if every check passes; writes verify.json into each folder in the form src/fwpatch.js
loadPatched()/fwGate expect.

For each build (v5 on v4, v3w on v3):
  1. against its base: same length, version and ROMFS; the only differing bytes are the three v5 sites and the header
     cksum; undoing them gives the base byte for byte; the base's own patches are untouched; stock outside the pinned sites.
  2. each site disassembles (capstone) to exactly the intended instruction, at the intended place (context), and the
     stock bytes were the expected ones.
  3. emulation (unicorn) on the image itself:
     a. the config wrapper 0x0810C3D4 runs the config update for every stored version except 3 (stock: except 2);
     b. the whole config update worker 0x0810C1C8, with every function it calls stubbed: the calls it makes are the
        stock calls in the stock order, except that sl_WlanPolicySet(0x30, ...) passes 1 instead of 0 and the version
        written is 3 instead of 2. Nothing else in the CC3100 set-up changes.
  4. the pins in src/fwpatch.js CODE_PATCHES.<build> are the base pins plus exactly these sites, in offset order;
     FW_BUILDS.<build> = <build>.
  5. recovery and bootloader files are the stock ones; the folder holds only the image and its json.
  6. the base's own verifier (verify_v4.py for v5, verify_v3.py for v3w) run on the new image in a scratch folder: every
     check passes except those that by design compare code with the base's base at the base's sites only.

usage: python3 tools/fw/verify_v5.py            # both
       python3 tools/fw/verify_v5.py v5|v3w     # one
"""
import sys, os, json, struct, hashlib, subprocess, tempfile, shutil, io, contextlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from neeofw import Image, cksum
import build_v5 as B
import v5_patches as VP

ROOT = os.path.dirname(os.path.dirname(HERE))
FW = os.path.join(ROOT, 'data', 'firmware')
BASE, FLASH_END = 0x080E0000, 0x08200000
RECOVERY_SHA = 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4'
BOOT_SHA = '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47'
KNOWN_CRCS = {0x1e6eea06: 'stock', 0xce2af7cf: 'v2', 0x3b1613b5: 'v3', 0xb11fc2c5: 'v4'}
BY_DESIGN = {   # base-verifier checks that compare code at the base's own sites only, so the v5 sites must fail them
    'v5': ['bytes differing from v3: only inside the four v4 sites and the 4-byte header cksum',
           'undoing the four v4 patches and the header gives v3 byte for byte',
           'before the ROMFS: stock except the v3 and v4 sites (and the header cksum)'],
    'v3w': ['bytes differing from v2: only inside the patch sites and the 4-byte header cksum',
            'undoing the five patches and the header gives v2 byte for byte',
            'before the ROMFS: stock except the pinned patch sites (and the header cksum)'],
}
results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))


# ── 3. emulation ────────────────────────────────────────────────────────────────────────────────────────────────────
def emu():
    from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS, UC_HOOK_CODE
    from unicorn.arm_const import (UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3, UC_ARM_REG_SP,
                                   UC_ARM_REG_LR, UC_ARM_REG_PC)
    R = [UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3]
    RAM, STACK_TOP, RET = 0x20000000, 0x20010000, 0x08000100

    def run(code, entry, lo, hi, ret_of):
        """Run code from entry. Any instruction fetched outside [lo, hi) other than RET is a called function: record
        (address, r0..r3), give it the return value ret_of(address, r0) and return to lr."""
        uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
        uc.mem_map(0x08000000, 0x00200000)
        uc.mem_write(BASE, code)
        uc.mem_map(RAM, 0x00020000)
        uc.reg_write(UC_ARM_REG_SP, STACK_TOP - 0x400)
        uc.reg_write(UC_ARM_REG_LR, RET | 1)
        calls, end = [], {}

        def hook(u, addr, size, _):
            if addr == RET:
                end['r0'] = u.reg_read(UC_ARM_REG_R0)
                u.emu_stop()
            elif not lo <= addr < hi:
                regs = [u.reg_read(r) for r in R]
                calls.append((addr, *regs))
                u.reg_write(UC_ARM_REG_R0, ret_of(addr, regs[0]) & 0xFFFFFFFF)
                u.reg_write(UC_ARM_REG_PC, u.reg_read(UC_ARM_REG_LR))
        uc.hook_add(UC_HOOK_CODE, hook)
        uc.emu_start(entry | 1, RET, count=2000)
        return calls, end
    return run


def emulate(name, img, stock):
    run = emu()
    # a. the wrapper: which stored config versions start the update worker (reached by b.w, i.e. "called" outside)
    def wrapper(code, version):
        calls, _ = run(code, VP.CFG_WRAPPER, VP.CFG_WRAPPER, VP.CFG_WRAPPER + 0x2C,
                       lambda a, r0: version if a == VP.CFG_READ else 0)
        return any(c[0] == VP.CFG_WORKER for c in calls)
    vers = [-1, 0, 1, 2, 3, 4, 0x100]
    new = {v: wrapper(img, v) for v in vers}
    old = {v: wrapper(stock, v) for v in vers}
    check(f'{name} emulated: the config wrapper runs the CC3100 config update for every stored version but 3',
          all(new[v] == (v != 3) for v in vers), ' '.join(f'{v}:{int(new[v])}' for v in vers))
    check(f'{name} emulated: stock runs it for every stored version but 2, so going back to v4/v3/stock re-applies NORMAL once',
          all(old[v] == (v != 2) for v in vers))

    # b. the whole worker, every callee stubbed to succeed (0; sl_Start "0" = started)
    lo, hi = VP.CFG_WORKER, 0x0810C3A0
    cn, en = run(img, lo, lo, hi, lambda a, r0: 0)
    cs, es = run(stock, lo, lo, hi, lambda a, r0: 0)
    pol_n = [c[1:3] for c in cn if c[0] == VP.POLICY_SET]
    pol_s = [c[1:3] for c in cs if c[0] == VP.POLICY_SET]
    wr_n = [c[1] for c in cn if c[0] == VP.CFG_WRITE]
    wr_s = [c[1] for c in cs if c[0] == VP.CFG_WRITE]
    check(f'{name} emulated: config update sets the policies (connection 0, scan 0, PM 1); stock sets PM 0',
          pol_n == [(0x10, 0), (0x20, 0), (0x30, 1)] and pol_s == [(0x10, 0), (0x20, 0), (0x30, 0)],
          f'{pol_n} vs stock {pol_s}')
    check(f'{name} emulated: config update writes config version 3 (stock 2)', wr_n == [3] and wr_s == [2])
    same = len(cn) == len(cs) and all(a[0] == b[0] for a, b in zip(cn, cs))
    diffs = [(hex(a[0]), a[1:], b[1:]) for a, b in zip(cn, cs) if a[1:] != b[1:]]
    allowed = all(d[0] in (hex(VP.POLICY_SET), hex(VP.CFG_WRITE)) for d in diffs) and len(diffs) == 2
    check(f'{name} emulated: the update makes the same {len(cs)} calls as stock in the same order, with the same '
          'arguments except those two, and returns the same', same and allowed and en == es, f'{len(diffs)} calls differ')


def verify(name):
    base_dir, base_sha, base_crc = B.BASES[name]
    out_dir = os.path.join(FW, name)
    stock = open(os.path.join(FW, 'stock', 'neeo_release.bin'), 'rb').read()
    base = open(os.path.join(FW, base_dir, 'neeo_release.bin'), 'rb').read()
    new = open(os.path.join(out_dir, 'neeo_release.bin'), 'rb').read()
    meta = json.load(open(os.path.join(out_dir, 'build.json')))
    ni = Image(new)
    a = Image(stock).rom_off
    E = B.edits()
    start = len(results)
    print(f'== {name} (= {base_dir} + {" ".join(B.PATCHES)})')

    # ── 1. against the base ────────────────────────────────────────────────────────────────────────────────────────
    check(f'{name}: base is the built {base_dir} (sha256, crc 0x{base_crc:08x})', hashlib.sha256(base).hexdigest() == base_sha and cksum(base) == base_crc)
    sys_ck = int(subprocess.run(['cksum', os.path.join(out_dir, 'neeo_release.bin')], capture_output=True, text=True).stdout.split()[0])
    check(f'{name}: file cksum: own code = cksum(1) = build.json', cksum(new) == sys_ck == int(meta['crc'], 16), f'0x{sys_ck:08x}')
    check(f'{name}: file cksum differs from stock, v2, v3, v4 and the other v5 build', sys_ck not in KNOWN_CRCS and
          all(sys_ck != int(json.load(open(os.path.join(FW, o, 'build.json')))['crc'], 16) for o in B.BASES if o != name
              and os.path.exists(os.path.join(FW, o, 'build.json'))))
    check(f'{name}: header: cksum of the payload and payload length', ni.header_ok(), f'0x{ni.hcrc:08x} len {ni.hlen}')
    check(f'{name}: version bytes 0.53.8, same as stock and {base_dir}', new[8:12] == base[8:12] == stock[8:12] == bytes([0, 53, 8, 0]))
    check(f'{name}: same length as {base_dir} and stock', len(new) == len(base) == len(stock), str(len(new)))
    check(f'{name}: ROMFS and everything after it byte-identical to {base_dir}', new[a:] == base[a:])
    sites = set()
    for _, addr, old, _n in E:
        sites |= set(range(addr - BASE, addr - BASE + len(old)))
    diff = [i for i in range(len(new)) if new[i] != base[i]]
    check(f'{name}: bytes differing from {base_dir}: only inside the three v5 sites and the 4-byte header cksum',
          all(i in sites or i < 4 for i in diff) and any(i < 4 for i in diff), f'{len(diff)} bytes differ')
    back = bytearray(new)
    for _, addr, old, _n in E:
        back[addr - BASE:addr - BASE + len(old)] = old
    back[0:4] = struct.pack('<I', cksum(bytes(back[12:])))
    check(f'{name}: undoing the three v5 patches and the header gives {base_dir} byte for byte', bytes(back) == base)
    basesites = set(i for i in range(4, a) if base[i] != stock[i])
    check(f'{name}: the {base_dir} patches are in {name} unchanged and no v5 site overlaps them',
          all(new[i] == base[i] for i in basesites) and not (basesites & sites), f'{len(basesites)} {base_dir} code bytes')
    check(f'{name}: vector table (stack pointer, reset) untouched', new[12:12 + 0x1f0] == stock[12:12 + 0x1f0])
    check(f'{name}: fits the flash slot: image end <= 0x08200000', BASE + len(new) <= FLASH_END)

    # ── 2. disassembly ─────────────────────────────────────────────────────────────────────────────────────────────
    for pid, addr, old, nw in E:
        o = addr - BASE
        ok, got = VP.check_intended(addr, new[o:o + len(nw)])
        c1, _ = VP.check_context(stock, addr)
        c2, _ = VP.check_context(new, addr)
        check(f'{name}: {pid} @0x{addr:08x}: stock bytes {old.hex()} as expected, in the expected place, new bytes read as intended',
              stock[o:o + len(old)] == old and new[o:o + len(nw)] == nw and ok and c1 and c2, ' ; '.join(got))
    # nothing else reads or writes the config version: the two helpers have one caller each
    import callers as C
    ok = [C.callers(VP.CFG_READ)[0], C.callers(VP.CFG_WRITE)[0], C.callers(VP.CFG_WORKER)[0], C.callers(VP.CFG_WRAPPER)[0]]
    check(f'{name}: config version read/write, the worker and the wrapper each have exactly one caller (the ones patched)',
          ok == [[('bl', 0x0810C3D8)], [('bl', 0x0810C2F8)], [('b.w', 0x0810C3F6)], [('bl', 0x080ECF14)]],
          str([[('%s@%x' % x) for x in c] for c in ok]))
    pm = [c for c in C.callers(VP.POLICY_SET)[0]]
    check(f'{name}: sl_WlanPolicySet has the five stock callers; the PM one (type 0x30) is only at 0x0810C24C',
          [x[1] for x in pm] == [0x0810BBC2, 0x0810BD04, 0x0810C1D4, 0x0810C216, 0x0810C24C])

    # ── 3. emulation ───────────────────────────────────────────────────────────────────────────────────────────────
    emulate(name, new, stock)

    # ── 4. pins ────────────────────────────────────────────────────────────────────────────────────────────────────
    js = subprocess.run(['node', '--input-type=module', '-e',
                         "import { CODE_PATCHES, FW_BUILDS } from './src/fwpatch.js'; "
                         f"console.log(JSON.stringify({{ p: CODE_PATCHES['{name}'], pb: CODE_PATCHES['{base_dir}'], b: FW_BUILDS['{name}'] }}))"],
                        cwd=ROOT, capture_output=True, text=True)
    pins = json.loads(js.stdout) if js.returncode == 0 else {'p': [], 'pb': [], 'b': None}
    want = sorted([(p['at'], p['old'], p['new']) for p in pins['pb']] + [(addr - BASE, old.hex(), nw.hex()) for _, addr, old, nw in E])
    check(f'{name}: src/fwpatch.js CODE_PATCHES.{name} = the {base_dir} pins plus exactly the v5 sites and bytes, in offset order; '
          f'FW_BUILDS.{name} = {name}', [(p['at'], p['old'], p['new']) for p in pins['p']] == want and pins['b'] == name and len(pins['pb']) > 0,
          f"{len(pins['p'])} pins")
    pinned = set()
    for p in pins['p']:
        pinned |= set(range(p['at'], p['at'] + len(p['old']) // 2))
    check(f'{name}: before the ROMFS: stock except the pinned sites (and the header cksum)',
          all(new[i] == stock[i] or i in pinned for i in range(4, a)))

    # ── 5. recovery / bootloader / folder ──────────────────────────────────────────────────────────────────────────
    sh = lambda f: hashlib.sha256(open(os.path.join(FW, 'stock', f), 'rb').read()).hexdigest()
    check(f'{name}: stock recovery and bootloader files unchanged (pinned sha256)', sh('recovery_release.bin') == RECOVERY_SHA and sh('bootloader_release.bin') == BOOT_SHA)
    check(f'data/firmware/{name} holds only the app image and its json (no recovery or bootloader)',
          set(os.listdir(out_dir)) <= {'neeo_release.bin', 'build.json', 'verify.json'})

    # ── 6. the base's verifier on the new image ────────────────────────────────────────────────────────────────────
    vmod = __import__('verify_v4' if base_dir == 'v4' else 'verify_v3')
    tmp = tempfile.mkdtemp(prefix=f'verify-{name}-')
    try:
        shutil.copy(os.path.join(out_dir, 'neeo_release.bin'), os.path.join(tmp, 'neeo_release.bin'))
        mb = json.load(open(os.path.join(FW, base_dir, 'build.json')))
        mb['crc'] = meta['crc']
        json.dump(mb, open(os.path.join(tmp, 'build.json'), 'w'))
        setattr(vmod, 'V4' if base_dir == 'v4' else 'V3', tmp)
        vmod.results = []
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            try:
                vmod.main()
            except SystemExit:
                pass
        rb = vmod.results
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    bnames = [n for n, _ in json.load(open(os.path.join(FW, base_dir, 'verify.json')))['checks']]
    others = [(n, ok) for n, ok in rb if n not in BY_DESIGN[name]]
    check(f'{name}: all {len(bnames)} verify_{base_dir} checks ran on {name} (same list as {base_dir}\'s verify.json)',
          [n for n, _ in rb] == bnames, f'{len(rb)} ran')
    check(f'{name}: the {len(others)} verify_{base_dir} checks that do not compare code at the {base_dir} sites only all pass',
          all(ok for _, ok in others), ' | '.join(n for n, ok in others if not ok) or 'all pass')
    check(f'{name}: the three verify_{base_dir} checks that look at the {base_dir} sites only fail, as they must (replaced above)',
          all(dict(rb).get(n) is False for n in BY_DESIGN[name]))

    mine = results[start:]
    bad = [n for n, ok in mine if not ok]
    print(f'{name}: {len(mine) - len(bad)} of {len(mine)} checks passed' + (f'; FAILED: {bad}' if bad else '') + '\n')
    json.dump(dict(passed=not bad, checks=mine, base_checks=rb, crc=meta['crc'], sha256=hashlib.sha256(new).hexdigest()),
              open(os.path.join(out_dir, 'verify.json'), 'w'), indent=1)
    return not bad


def main():
    ok = all([verify(n) for n in (sys.argv[1:] or ['v5', 'v3w'])])
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
