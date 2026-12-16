"""NEEO TR2 firmware image + eCos ROMFS reader/builder. Offline tool; never talks to the remote or the brain.

Image:  12-byte header (LE): u32 POSIX cksum of the payload, u32 payload length, 4 version bytes; then the payload.
ROMFS:  eCos ROMFS v1.0 (mkromfs layout), little-endian:
        header 32 B: magic '.moR', u32 node count, u32 disk size, u32 dev id (0x01020304), 16 B name
        node table: 32 B a node: u32 mode, u32 nlink, u16 uid, u16 gid, u32 size, u32 ctime, u32 data offset, 8 B pad
        then the directories (node order), then the file data (node order); everything aligned to 32 bytes.
        directory entry: u32 node, u32 offset of the next entry (the last one = directory size), name, NUL, pad to 32.
        All offsets are relative to the start of the ROMFS header.
"""
import struct

ALIGN = 32
MAGIC = 0x526f6d2e  # '.moR'
HDR = '<IIII16s'
NODE = '<IIHHIII'  # followed by 8 bytes of text: the node number as '<%6d>'
S_DIR = 1


def crc_table():
    t = []
    for i in range(256):
        c = i << 24
        for _ in range(8):
            c = ((c << 1) ^ 0x04C11DB7) & 0xFFFFFFFF if c & 0x80000000 else (c << 1) & 0xFFFFFFFF
        t.append(c)
    return t


_T = crc_table()


def cksum(data: bytes) -> int:
    """POSIX cksum (CRC-32/CKSUM), as the `cksum` command prints it."""
    c = 0
    for b in data:
        c = ((c << 8) & 0xFFFFFFFF) ^ _T[(c >> 24) ^ b]
    n = len(data)
    while n:
        c = ((c << 8) & 0xFFFFFFFF) ^ _T[(c >> 24) ^ (n & 0xFF)]
        n >>= 8
    return c ^ 0xFFFFFFFF


def al(n):
    return (n + ALIGN - 1) & ~(ALIGN - 1)


class Node:
    def __init__(self, mode, nlink, uid, gid, size, ctime, offset):
        self.mode, self.nlink, self.uid, self.gid, self.size, self.ctime, self.offset = mode, nlink, uid, gid, size, ctime, offset
        self.entries = None  # directories: [(name bytes, node index)]
        self.data = None     # files: bytes

    @property
    def is_dir(self):
        return bool(self.mode & S_DIR)


class Romfs:
    """nodes[i] in table order; directories carry entries, files carry data."""

    def __init__(self):
        self.nodes, self.dev, self.name, self.size = [], 0x01020304, b'ROMFS v1.0', 0

    @classmethod
    def parse(cls, blob: bytes):
        r = cls()
        magic, n, size, dev, name = struct.unpack_from(HDR, blob, 0)
        if magic != MAGIC:
            raise ValueError('not an eCos ROMFS')
        if size > len(blob):
            raise ValueError('ROMFS size beyond the data')
        r.dev, r.name, r.size = dev, name.rstrip(b'\0'), size
        for i in range(n):
            nd = Node(*struct.unpack_from(NODE, blob, 32 + 32 * i))
            if nd.offset + nd.size > size:
                raise ValueError(f'node {i} lies outside the filesystem')
            if nd.is_dir:
                nd.entries, p = [], 0
                while p < nd.size:
                    child, nxt = struct.unpack_from('<II', blob, nd.offset + p)
                    e = blob.index(b'\0', nd.offset + p + 8)
                    nd.entries.append((blob[nd.offset + p + 8:e], child))
                    if child >= n:
                        raise ValueError(f'directory {i} names node {child}, which does not exist')
                    if nxt <= p or nxt > nd.size or nxt % ALIGN:
                        raise ValueError(f'directory {i}: bad next pointer {nxt} at {p}')
                    p = nxt
            else:
                nd.data = blob[nd.offset:nd.offset + nd.size]
            r.nodes.append(nd)
        r.used = max(nd.offset + nd.size for nd in r.nodes)
        return r

    def dir_bytes(self, nd):
        out = b''
        for name, child in nd.entries:
            ln = al(8 + len(name) + 1)
            out += struct.pack('<II', child, len(out) + ln) + name + b'\0' * (ln - 8 - len(name))
        return out

    def build(self) -> bytes:
        """Lay the filesystem out from scratch the way mkromfs does (nothing is copied from parsed offsets)."""
        n = len(self.nodes)
        pos = al(32 + 32 * n)
        blobs = []
        for want_dir in (True, False):
            for nd in self.nodes:
                if nd.is_dir != want_dir:
                    continue
                b = self.dir_bytes(nd) if nd.is_dir else nd.data
                nd.offset, nd.size = pos, len(b)
                blobs.append((pos, b))
                pos = al(pos + len(b))
        self.size = pos            # the size field: rounded up to 32
        self.used = max(p + len(b) for p, b in blobs)  # the blob itself ends with the last file's last byte
        out = bytearray(self.used)
        struct.pack_into(HDR, out, 0, MAGIC, n, pos, self.dev, self.name)
        for i, nd in enumerate(self.nodes):
            struct.pack_into(NODE, out, 32 + 32 * i, nd.mode, nd.nlink, nd.uid, nd.gid, nd.size, nd.ctime, nd.offset)
            out[32 + 32 * i + 24:32 + 32 * i + 32] = b'<%6d>' % i
        for p, b in blobs:
            out[p:p + len(b)] = b
        return bytes(out)

    def canonical(self):
        """Renumber the nodes the way mkromfs does: breadth first from the root, in directory order; a node named
        twice (a hard link) keeps the number of its first name. Nodes no directory names are dropped."""
        order, seen, qi = [0], {0: 0}, 0
        while qi < len(order):
            nd = self.nodes[order[qi]]
            qi += 1
            if not nd.is_dir:
                continue
            for name, child in nd.entries:
                if child not in seen:
                    seen[child] = len(order)
                    order.append(child)
        for nd in self.nodes:
            if nd.is_dir:
                nd.entries = [(n, seen[c]) for n, c in nd.entries]
        self.nodes = [self.nodes[i] for i in order]

    def walk(self, i=0, path=''):
        """Yield (path, node index, node) for every file, following the directories from the root."""
        for name, child in self.nodes[i].entries:
            if name in (b'.', b'..'):
                continue
            p = f'{path}/{name.decode("latin1")}'
            c = self.nodes[child]
            if c.is_dir:
                yield from self.walk(child, p)
            else:
                yield p, child, c

    def files(self):
        return {p: nd.data for p, _, nd in self.walk()}


class Image:
    def __init__(self, raw: bytes):
        self.raw = raw
        self.hcrc, self.hlen = struct.unpack_from('<II', raw, 0)
        self.version = raw[8:12]
        self.payload = raw[12:]
        self.rom_off = raw.find(b'ROMFS v1.0') - 16  # file offset of the ROMFS header
        if self.rom_off < 0:
            raise ValueError('no ROMFS found')
        if raw.find(b'ROMFS v1.0', self.rom_off + 32) >= 0:
            raise ValueError('more than one ROMFS name in the image')
        self.rom_size = struct.unpack_from('<I', raw, self.rom_off + 8)[0]  # the size field (rounded up to 32)
        self.rom_used = self.romfs().used  # bytes the blob really occupies; other data follows at once

    def header_ok(self):
        return self.hlen == len(self.payload) and self.hcrc == cksum(self.payload)

    def version_str(self):
        v = self.version
        return f'{v[0]}.{v[1]}.{v[2]}' + (f'.{v[3]}' if v[3] else '')

    def romfs(self):
        return Romfs.parse(self.raw[self.rom_off:self.rom_off + self.rom_size])

    def with_romfs(self, rom: bytes) -> bytes:
        """The image with its ROMFS region replaced by `rom` (must be exactly the same length) and a fresh header."""
        if len(rom) != self.rom_used:
            raise ValueError(f'ROMFS must stay {self.rom_used} bytes, got {len(rom)}')
        payload = self.raw[12:self.rom_off] + rom + self.raw[self.rom_off + self.rom_used:]
        return struct.pack('<II', cksum(payload), len(payload)) + self.version + payload
