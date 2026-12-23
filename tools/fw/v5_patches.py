#!/usr/bin/env python3
"""Code patches for a "v5" app image (NEEO TR2 app 0.53.8): CC3100 Wi-Fi power policy LOW_LATENCY. READ-ONLY.

This script does NOT build, write or serve any image. It lists the v5 patch bytes, checks the stock bytes at every site
and prints old and new instructions side by side (capstone). build_v5.py imports P / edits() from here.
See docs/FIRMWARE-V5.md for the findings behind it.

The idea, in short:
  * The app sets the CC3100's power-management policy exactly once, in cc3100_config_update (worker 0x0810C1C8):
    sl_WlanPolicySet(SL_POLICY_PM = 0x30, SL_NORMAL_POLICY = 0, NULL, 0) at 0x0810C24C. That worker only runs when the
    file "config_version" in the CC3100's serial flash is not 2 (wrapper 0x0810C3D4); it writes 2 at the end. The policy
    is kept by the CC3100 (TI: power policy is a persistent NVMEM setting), so it is not set again on boot, wake or sleep.
  * P13 makes that call pass SL_LOW_LATENCY_POLICY (1) instead of 0.
  * P14 + P15 raise the config version the app expects and writes from 2 to 3, so the remote runs config_update once on
    the first boot of v5 (the same one-off path stock takes after a CC3100 service-pack update) and applies the policy.
    Going back to v4, v3 or stock makes that firmware see 3 != 2 and run its own config_update once, which sets
    SL_NORMAL_POLICY and writes 2 again: the revert restores the stock policy by itself.

usage:
  python3 tools/fw/v5_patches.py                 # check + show every patch against stock
  python3 tools/fw/v5_patches.py --image data/firmware/v4/neeo_release.bin
  python3 tools/fw/v5_patches.py --json

Address convention as thumbdis.py / v3_patches.py: file offset = address - 0x080E0000.
"""
import json, sys
from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB, CS_MODE_MCLASS

BASE = 0x080E0000
IMG = __import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..', '..', 'data/firmware/stock/neeo_release.bin')
if '--image' in sys.argv:
    IMG = sys.argv[sys.argv.index('--image') + 1]

CFG_WORKER = 0x0810C1C8      # cc3100_config_update worker (reached by b.w from the wrapper only)
CFG_WRAPPER = 0x0810C3D4     # bl from BootStageHighLevel 0x080ECF14: read config_version, run the worker if != 2
POLICY_SET = 0x0810E6C8      # sl_WlanPolicySet(type, policy, pVal, len)
CFG_READ = 0x0810C0C8        # read "config_version" from the CC3100 file system
CFG_WRITE = 0x0810C148       # write "config_version"
PM_ARG = 0x0810C248          # mov r1, r4 (r4 = 0) -> policy argument of sl_WlanPolicySet(0x30, ...) at 0x0810C24C
VER_CMP = 0x0810C3DC         # cmp r0, #2 (after bl CFG_READ)
VER_SET = 0x0810C2F6         # movs r0, #2 (before bl CFG_WRITE)
NEW_VERSION = 3
POLICY = 1                   # SL_LOW_LATENCY_POLICY (0 normal, 1 low latency, 2 low power, 3 always on, 4 long sleep)

# id -> (title, [(addr, expected stock hex, new bytes)])
P = {
    'P13': ('PM policy set by cc3100_config_update: SL_LOW_LATENCY_POLICY (1) instead of SL_NORMAL_POLICY (0)', [
        (PM_ARG, '2146', bytes([POLICY, 0x21]))]),          # movs r1, #1
    'P14': ('config_update runs unless the CC3100 config version is 3 (was 2)', [
        (VER_CMP, '0228', bytes([NEW_VERSION, 0x28]))]),     # cmp r0, #3
    'P15': ('config_update writes config version 3 (was 2)', [
        (VER_SET, '0220', bytes([NEW_VERSION, 0x20]))]),     # movs r0, #3
}
ORDER = ['P13', 'P14', 'P15']

INTENDED = {
    PM_ARG: ['movs r1, #%d' % POLICY],
    VER_CMP: ['cmp r0, #%d' % NEW_VERSION],
    VER_SET: ['movs r0, #%d' % NEW_VERSION],
}
# the instructions around each site, stock and patched alike (proves the site is the one meant)
CONTEXT = {
    PM_ARG: (0x0810C244, ['mov r3, r4', 'mov r2, r4', None, 'movs r0, #0x30', 'bl #0x%x' % POLICY_SET, 'cmp r0, #0']),
    VER_CMP: (0x0810C3D8, ['bl #0x%x' % CFG_READ, None, 'beq #0x810c3fa']),
    VER_SET: (0x0810C2F0, ['ldr r0, [pc, #0xb4]', 'bl #0x810c070', None, 'bl #0x%x' % CFG_WRITE]),
}


def edits():
    """[(id, addr, old bytes, new bytes)] in address order; sites never overlap."""
    out = [(pid, a, bytes.fromhex(o), n) for pid in ORDER for a, o, n in P[pid][1]]
    out.sort(key=lambda e: e[1])
    for x, y in zip(out, out[1:]):
        assert x[1] + len(x[2]) <= y[1], f'{x[0]} and {y[0]} overlap'
    return out


def disasm(at, b):
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB | CS_MODE_MCLASS)
    return [(i.address, i.size, f'{i.mnemonic} {i.op_str}'.strip()) for i in md.disasm(b, at)]


def check_intended(at, b):
    got = [g for _, _, g in disasm(at, b)]
    return got == INTENDED[at] and len(b) == 2, got


def check_context(img_bytes, at):
    """The site sits where it should: the instructions around it are the stock ones (site itself skipped)."""
    start, want = CONTEXT[at]
    got = disasm(start, img_bytes[start - BASE:start - BASE + 2 * len(want) + 8])
    seq = []
    for a, s, g in got:
        seq.append(None if a == at else g)
        if len(seq) == len(want):
            break
    return seq == want, seq


def show(img):
    d = open(img, 'rb').read()
    good = True
    for pid in ORDER:
        title, eds = P[pid]
        print('== %s: %s' % (pid, title))
        for at, old_hex, new in eds:
            o = at - BASE
            old = d[o:o + len(new)]
            match = old.hex() == old_hex
            ok, got = check_intended(at, new)
            ctx, _ = check_context(d, at)
            good &= match and ok and ctx
            print('  @%08x (file 0x%05x) %d bytes  old %s  context %s  new reads as intended: %s' % (
                at, o, len(new), 'OK' if match else 'BAD (%s)' % old.hex(), 'OK' if ctx else 'BAD', 'OK' if ok else 'NO'))
            print('      %-30s | %s' % (' ; '.join(g for _, _, g in disasm(at, old)), ' ; '.join(got)))
    print('\nall stock bytes found, all patches read as intended' if good else '\nMISMATCH')
    return good


if __name__ == '__main__':
    if '--json' in sys.argv:
        print(json.dumps({k: {'title': P[k][0], 'edits': [
            {'addr': hex(a), 'file_offset': hex(a - BASE), 'old': o, 'new': n.hex()} for a, o, n in P[k][1]]} for k in ORDER}, indent=1))
        sys.exit(0)
    sys.exit(0 if show(IMG) else 1)
