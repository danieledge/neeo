# Building the patched firmware

These scripts patch the stock TR2 app image. **No firmware is in this repo**; you build every image from the stock files of
your own brain, and the outputs stay in `data/firmware/` (git-ignored). You do not need to build anything to use the
server with the stock firmware; the patched builds add the fonts, icons, speed and the features in the README's table.

## What you need

- Python 3 with Pillow; `pigz` and `zopfli` on the PATH (the images are re-compressed).
  Node 22 for `glyphs.mjs`, `icons.mjs`, `redraw.mjs` (lucide-static comes from `npm install`).
- The **stock files** in `data/firmware/stock/`: `neeo.xml` (the manifest) and the three images it names
  (app `neeo_release.bin`, recovery and bootloader). Where they come from:
  - from the brain's own firmware path, which the remote downloads from (KNOWLEDGE section 11 lists the paths): fetch the
    manifest and the three images from `http://<brain>:3000/` yourself. The server does not save them for you yet.
  - or from a rooted brain: `/opt/tr2/neeo_release.bin` (the scripts check its SHA-256, `STOCK_SHA` in `build_v2.py`).
- The fonts: `~/.local/share/fonts/neeo/` if that folder exists, otherwise the repo's `deploy/fonts/` (same files, SIL OFL).

## The chain

Every build pins the SHA-256 of the build before it (`BASE_SHA` in `build_vN.py`) and refuses to run on anything else, so a
newcomer cannot build v18 alone: run the chain in order, each one after the verify of the one before.

```
build_poc.py  (v1)  -> verify_poc.py
build_v2.py         -> verify_v2.py
build_v3.py ... build_v18.py, each followed by its verify_vN.py (where one exists)
```

`python3 tools/fw/build_vN.py` writes `data/firmware/vN/` (image, manifest and `verify.json`); `verify_vN.py` re-reads it
and checks every byte it should not have touched. `v3w` is a side build (v3 plus v5's three patches), not part of the
chain. A single `build_all` script is not written yet (left for the owner: the chain is the author's tested path).

## Serving a build

`data/brain/fw-patch` holds the build word the server offers: `v18`, `stock`, or `off`/missing (offers nothing). The remote
installs by itself while it sits on its dock when `data/brain/fw-auto` is not `off` and the offered build's version string
differs from the running one (from v10 on every build has its own version, `0.54.N`). The first patched build has to be
installed by hand from stock: hold POWER 15 s, then POWER and MUTE together, then OK (never MENU). See `docs/FIRMWARE-V10.md`
and `docs/REMOTE-ASSETS.md` section on the install path. Recovery: offer `stock` (it installs the same way), or the
bootloader menu above.
