// Firmware patch gate (docs/REMOTE-ASSETS.md §10). Decides whether the remote may be offered the patched APP image
// (data/firmware/poc/neeo_release.bin: stock code, fonts added to its ROMFS) instead of the brain's stock one.
//
// The rule that matters: the running app rewrites its RECOVERY and BOOTLOADER when the manifest or the files it is
// given differ from what is installed, and a bad bootloader write bricks the remote. So nothing here ever builds,
// stores or alters a recovery or bootloader image. They are only ever relayed from the brain, and with the switch on
// they are additionally compared with the stock values pinned below; on ANY doubt the answer is "refuse": the caller
// then relays the brain's own manifest and files untouched, exactly as with the switch off.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// The brain's /opt/tr2 files (dated 2019-02-01), checked against the brain on 2026-12-15.
export const STOCK = Object.freeze({
  version: '0.53.8',
  versionBytes: '00350800',
  app: Object.freeze({ file: 'neeo_release.bin', size: 1065468, crc: '0x1e6eea06', sha256: '41b3c82015990096f9c47997107ee6a111867b730b15b9af0cca514f49ae6c78' }),
  recovery: Object.freeze({ file: 'recovery_release.bin', size: 415616, crc: '0xf78e7c6a', sha256: 'd96322d458218cf88d7c234c689ed8995887c479fe8c6ad05a214e51959697f4' }),
  bootloader: Object.freeze({ file: 'bootloader_release.bin', size: 253952, crc: '0x4aa8d510', sha256: '84127e5750abbcdb48bc7e1df8d8b5b8eb7f34cdca035e55fd0263d729a30e47' }),
  romOff: 0x8ce28,    // the ROMFS inside the app image (file offset) ...
  romUsed: 390230,    // ... and the bytes it occupies; only these (and the header cksum) may differ from stock
  slot: 0x08200000 - 0x080E0000 // an app image must end before 0x08200000
});

// Code patches a build may carry (docs/FIRMWARE-V3.md, tools/fw/v3_patches.py), pinned here and never read from the
// build's own files: file offset, the stock bytes that must be there, and the bytes the build puts there. Outside these
// exact sites, the ROMFS and the header cksum, a patched image must equal stock byte for byte.
const P = (at, old, nu, what) => Object.freeze({ at, old, new: nu, what });
export const CODE_PATCHES = {
  v3: Object.freeze([
    P(0x0b9ea, 'ced4', '00bf', 'P2a poll queue every StateManager tick'),
    P(0x0dc40, '4ff4fa72', '4ff0c802', 'P3 first poll after a key at +200 ms'),
    P(0x0e16c, '4ff49670', '4ff01400', 'P1 20 ms (was 300) after each picture'),
    P(0x0ea16, '4ff4fa70', '4ff03200', 'P6 reconnect wait in 50 ms steps'),
    P(0x2198e, '4ff47a70002139f0eefe14f0ff0401d0002ee3d1', '002e07d04ff47a70002139f0ecfee4b2002ce3d1', 'P5 no 1 s sleep after a good ping')
  ])
};
// v4 = v3 plus the see-through widget patches (docs/FIRMWARE-V4.md, tools/fw/v4_patches.py): a background colour with
// alpha 0 and a value other than 0 ("#00RRGGBB", RRGGBB not 000000) paints nothing, and such a widget is redrawn with the
// whole screen (picture first) instead of alone.
CODE_PATCHES.v4 = Object.freeze([...CODE_PATCHES.v3,
  P(0x3a294, '90f87300', '40f008bd', 'P12 see-through dirty widget: full redraw next frame'),
  P(0x40c96, '2de9ff47', '39f0efbf', 'P10 FillRect: see-through colour paints nothing'),
  P(0x41602, '2de9f04f', '39f045bb', 'P11 rounded box: see-through colour paints nothing'),
  P(0x7ac78,
    '50ea010208bf704730b54ff000050ae050ea010208bf704730b511f0004502d5404261eb41014ff4806404f132045fea915c3ff4d8ae4ff003025feadc0c18bf03325feadc0c18bf033202ebdc02c2f1200300fa03fc20fa02f001fa03fe40ea',
    'ddf804c01cf07f4f02d1bcf1000f23d12de9ff47c6f705b8ddf804c01cf07f4f02d1bcf1000f17d12de9f04fc6f7afbc93f8730083f8732070b15a6b0ab1120e03d09a6b42b1120e06d1044a12681ab1012082f8c8090020704700bf40220020',
    'P9 code for P10-P12 over the unused __aeabi_ul2d/__aeabi_l2d')
]);
// v5 = v4 plus the Wi-Fi power-policy patches (docs/FIRMWARE-V5.md, tools/fw/v5_patches.py): the CC3100 gets
// SL_LOW_LATENCY_POLICY instead of SL_NORMAL_POLICY, applied once by raising the CC3100 config version from 2 to 3.
// v3w = v3 plus the same three patches (the fallback if v4 fails on the device). Pins must stay in offset order.
const WIFI_PATCHES = [
  P(0x2c248, '2146', '0121', 'P13 CC3100 power policy LOW_LATENCY (was NORMAL)'),
  P(0x2c2f6, '0220', '0320', 'P15 CC3100 config version written: 3 (was 2)'),
  P(0x2c3dc, '0228', '0328', 'P14 CC3100 config update unless version 3 (was 2)')
];
const sorted = (pins) => Object.freeze([...pins].sort((a, b) => a.at - b.at));
CODE_PATCHES.v5 = sorted([...CODE_PATCHES.v4, ...WIFI_PATCHES]);
CODE_PATCHES.v3w = sorted([...CODE_PATCHES.v3, ...WIFI_PATCHES]);
// v6 = v5 with only the font /rom/fonts/ico28 rebuilt, 41 glyphs instead of 38 (docs/FIRMWARE-V6.md): the same code.
CODE_PATCHES.v6 = CODE_PATCHES.v5;
// v7 = v6 plus the keepalive patches (docs/FIRMWARE-V7.md, tools/fw/v7_patches.py): the JN5168 keepalive reset in the
// JnAsyncHandler thread runs only while the 6LoWPAN flag (0x20000369, gui_xml neeolink) is 1.
CODE_PATCHES.v7 = sorted([...CODE_PATCHES.v6,
  P(0x25f48, '0c9b2a689b1a092b', 'c14a527a55f0e2ba', 'P17 check_keepalive: load the 6LoWPAN flag, go to the cave'),
  P(0x7b514, '50ea010208bf704711f0004302d5404261eb4101', '0c9b22b12a689b1a092baaf717bdaaf724bd00bf',
    'P16 keepalive test only when the flag is 1, over the unused head of __aeabi_l2f')
]);
// v8 = v7 plus the dock patches (docs/FIRMWARE-V8.md, tools/fw/v8_patches.py): on the dock (power state 2, 4 or 5) and
// with gui_xml powerSaveTimeout odd, the guidata re-arm is 250 ms instead of 30 s, and a ChangeScreen while dark on the
// dock requests the same wake as a key press. With an even powerSaveTimeout v8 behaves as v7.
CODE_PATCHES.v8 = sorted([...CODE_PATCHES.v7,
  P(0x0b746, '47f23052', '6ff015fe', 'P19 guidata re-arm: bl POLL (250 ms on the dock, else 30 s)'),
  P(0x14aec, '70b58b68', '66f04abc', 'P20 ChangeScreen entry: b.w WAKE (wake request on the dock when dark)'),
  P(0x7b374,
    '80f0004002e000bf81f0004142001fbf5fea410392ea030f7fea226c7fea236c6ad04fea1262d2eb1363c1bfd218414048404140b8bf5b42192b88bf704710f0004f40f4000020f07f4018bf404211f0004f41f4000121f0',
    '13b500f014f847f2305200b1fa2213bd07b500f00cf820b1042902d30c4895f78bfabde8074070b58b6899f7a7bb084b997f022902d0081f012807d802b505480a219df75dfa00f0010002bd002070477415002008160020',
    'P18 POLL, WAKE and DOCK over the unused head of __aeabi_frsub/fsub/fadd')
]);
// v9 = v8 with the NEEO Reborn logo on the remote's own startup screens (docs/FIRMWARE-V9.md, tools/fw/build_v9.py):
// ROMFS only (bootlogo.png, the logo places in startup.xml, stock gzip files deflated again, lossless). The same code.
CODE_PATCHES.v9 = CODE_PATCHES.v8;
// v10 = v9 plus its own version string (docs/FIRMWARE-V10.md, tools/fw/build_v10.py): the app's compiled "0.53.8" (the
// version it compares with a manifest's <v> and reports as appversion) becomes "0.54.10". A different version is what
// makes the remote take NEEO's own update path, which installs by itself (src/fwauto.js decides when it is offered).
CODE_PATCHES.v10 = sorted([...CODE_PATCHES.v9,
  P(0x853d4, '302e35332e380000', '302e35342e313000', 'P21 the app version string "0.53.8" -> "0.54.10" (8-byte slot)')
]);
// v11 = v10 plus the timing patches (docs/FIRMWARE-V11.md, tools/fw/build_v11.py): the StateManager ticks every 200 ms
// (was 400) and its four periodic jobs count twice as many ticks (same real-time period); the first poll after a
// command is due at once (was +200 ms); the idle dim fades out in 150 ms (was 500); and its own version "0.54.11".
// v10's P3 and P21 sites carry other bytes in v11, so they are replaced, not added.
CODE_PATCHES.v11 = sorted([...CODE_PATCHES.v10.filter((p) => p.at !== 0x0dc40 && p.at !== 0x853d4),
  P(0x0b98a, '6307', '2307', 'P22a ambient light every 16 ticks (was 8): 3.2 s kept'),
  P(0x0b994, '9b09', 'db09', 'P22b logs and memory info: n / 240 (was 120): 48 s kept'),
  P(0x0b99a, 'b4ebc30f', 'b4eb031f', 'P22b logs and memory info: n == q * 240'),
  P(0x0b9ae, '9b09', 'db09', 'P22c TR2_STATS: n / 1200 (was 600): 240 s kept'),
  P(0x0b9b0, '4ff41672', '4ff49662', 'P22c TR2_STATS: n - q * 1200'),
  P(0x0b9c2, '5b0c', '9b0c', 'P22d logSlabInfo: n / 345600 (was 172800): 19.2 h kept'),
  P(0x0b9ce, '4ff4c870', '4ff0c800', 'P22 StateManager tick 200 ms (was 400)'),
  P(0x0ba06, '6307', '2307', 'P22a ambient light every 16 ticks (second path)'),
  P(0x0ba94, '00a30200', '00460500', 'P22d logSlabInfo literal 345600 (was 172800)'),
  P(0x0dc40, '4ff4fa72', '4ff00002', 'P3 first poll after a key at +0 ms (next 200 ms tick)'),
  P(0x10bbc, '4ff4fa71', '4ff09601', 'P23 idle dim fade-out 150 ms (was 500)'),
  P(0x853d4, '302e35332e380000', '302e35342e313100', 'P21 the app version string "0.53.8" -> "0.54.11" (8-byte slot)')
]);
// v12 = v11 plus the picture and drawing patches (docs/FIRMWARE-V12.md, tools/fw/build_v12.py): the picture threads
// sleep 1 ms (was 300) before they wait for work; a slide step pauses pictures 50 ms (was 300); tr2.wifi_rssi is no
// longer set every tick; the drawing thread sleeps in 1 ms ticks until 2 ms before the vsync instead of busy-polling the
// whole frame (new code after v8's cave); and its own version "0.54.12". v11's P21 site carries other bytes.
CODE_PATCHES.v12 = sorted([...CODE_PATCHES.v11.filter((p) => p.at !== 0x853d4),
  P(0x0b4c4, '34f0ccf8', 'aff30080', 'P26 no SetVariable tr2.wifi_rssi each StateManager tick (nop.w)'),
  P(0x0df9e, '4ff49670', '4ff00100', 'P24 picture threads: cyg_thread_delay(1) (was 300) before waiting for work'),
  P(0x28ecc, '10b5054c', '52f07eba', 'P27 vsync wait: b.w to the P28 code'),
  P(0x36fe6, '4ff49670', '4ff03200', 'P25 slide step: SetPause(50) on the picture queue (was 300)'),
  P(0x7b3cc,
    '7f4118bf494292ea030f3fd0a2f1010241fa03fc10eb0c00c3f1200301fa03f100f0004302d5494260eb4000b0f5000f13d3b0f1807f06d340084fea',
    '70b50d4ca36c5b070ed46569c5f30a05666cb6b25f36ae4207d201200021e0f7c3f9a36c5b07f0d570bda36c5b07fbd4ebf7c0fcf9e700bf00680140',
    'P28 vsync wait: sleep 1 ms ticks until 2 ms before the vsync, then poll as stock (dead __aeabi_fadd body)'),
  P(0x853d4, '302e35332e380000', '302e35342e313200', 'P21 the app version string "0.53.8" -> "0.54.12" (8-byte slot)')
]);
// v13 = v12 with a smaller start-up logo (docs/FIRMWARE-V13.md, tools/fw/build_v13.py): v9's logo at 90 x 86 decodes to
// 30 960 bytes (the Generic32k class) instead of 152 800 (a Generic300k slot the start-up screens kept from boot, one of
// the four the image download needs); ROMFS only, plus its own version "0.54.13". v12's P21 site carries other bytes.
CODE_PATCHES.v13 = sorted([...CODE_PATCHES.v12.filter((p) => p.at !== 0x853d4),
  P(0x853d4, '302e35332e380000', '302e35342e313300', 'P21 the app version string "0.53.8" -> "0.54.13" (8-byte slot)')
]);
// v14 = v13 with its own update made independent of the 300k picture class (docs/FIRMWARE-V14.md, tools/fw/build_v14.py):
// the app image is downloaded whole into one Generic1200k slot instead of a chain of four Generic300k ones, and a failed
// update asks for the project GUI again (the ReloadGUI action) instead of leaving the "Remote upgrade" screen; "0.54.14".
CODE_PATCHES.v14 = sorted([...CODE_PATCHES.v13.filter((p) => p.at !== 0x853d4),
  P(0x16d12, '04900690089006ab04aacdf8008012a920468df814708df81c708df82470', 'cde904000690089006ab04aacdf8008012a920468df81c708df8247000bf',
    'P29 Upgrade: the app image holder split 0 (strd r0, r0, [sp, #0x10]); recovery and bootloader split 1 as stock'),
  P(0x16d42, '02f083fd', '64f061fb', 'P30 Upgrade failure: bl P31 instead of the logger'),
  P(0x7b408, '310102f10102fe2a51d2b1f1004f40ebc25008bf', '10b5029c82b000949ef71cfa02b096f7f5ff10bd',
    'P31 the failure log line, then the ReloadGUI action (dead __aeabi_fadd body after P28)'),
  P(0x853d4, '302e35332e380000', '302e35342e313400', 'P21 the app version string "0.53.8" -> "0.54.14" (8-byte slot)')
]);
// v15 = v14 with a live picture (docs/FIRMWARE-V15.md, tools/fw/build_v15.py): a picture whose address ends in "live"
// keeps its picture thread: the same address is downloaded again and again and each new frame is copied over the stored
// picture (same size, same slot, same cache entry) and redrawn, until the server answers 204 (or anything that is not a
// picture of that size, or the picture left the cache); "0.54.15".
CODE_PATCHES.v15 = sorted([...CODE_PATCHES.v14.filter((p) => p.at !== 0x853d4),
  P(0xe150, 'faf7f2ff', '6df064f9', 'P32 the picture loop: the queue item\'s "done" goes through P33'),
  P(0x7b41c,
    '20f0010040ea03007047490040eb000010f4000fa2f10102edd1b0fa80fcacf1080cb2eb0c0200fa0cf0aabf00ebc25052421843bcbfd0401843704792f0000f81f4000106bf80f400000132013bb5e74fea41037fea226c18bf7fea236c21d092ea030f04d092f0000f08bf0846704790ea010f1cbf0020704712f07f4f04d1400028bf40f00040704712f100723cbf00f50000704700f0004343f0fe4040f4000070477fea226216bf08467fea23630146420206bf5fea412390ea010f40f4800070474ff0000304e000bf10f0004348bf40425fea000c08bf704743f0964301464ff000001ce0',
    '2de9ff418846364f4a69042a60d30b69134453f8043c314a934259d1d7f8940194f7eaff07f2141095f752fc002000900190384608f10c016a4695f72ff92046694692f7c5fc0546009810b103685b689847002d3cd02348ebf710fcd7f8b000406800f6d00606f1240008f10c01cdf775feb16af26a1144884222d006692846cdf7b0fd02903046cdf7acfd0299884217d1706803689b689847014668680668f66a0022029bb0470e48ebf7fdfb284603685b689847d7f8b0004068bcf790fcace70848ebf7f0fb284603685b689847206841468df722febde8ff816c69766560140020f0220020',
    'P33 the live picture loop (dead __aeabi_fadd/fsub bodies after P31, to 0x0815B500)'),
  P(0x853d4, '302e35332e380000', '302e35342e313500', 'P21 the app version string "0.53.8" -> "0.54.15" (8-byte slot)')
]);
// v16 = v15 with the live picture redrawn alone (docs/FIRMWARE-V16.md, tools/fw/build_v16.py): each frame marks the
// stored picture (ImageContent +0x39, a padding byte) instead of asking for a redraw of the whole screen, and ShouldDraw
// (v4's P12 site) first lets a Button whose picture is marked draw at once, alone (as a focus change does); "0.54.16".
CODE_PATCHES.v16 = sorted([...CODE_PATCHES.v15.filter((p) => ![0x3a294, 0x7b41c, 0x853d4].includes(p.at)),
  P(0x3a294, '90f87300', '42f09ab8', 'P34 ShouldDraw\'s layer-0 path: P35 first, then v4\'s P12'),
  P(0x7b41c,
    '20f0010040ea03007047490040eb000010f4000fa2f10102edd1b0fa80fcacf1080cb2eb0c0200fa0cf0aabf00ebc25052421843bcbfd0401843704792f0000f81f4000106bf80f400000132013bb5e74fea41037fea226c18bf7fea236c21d092ea030f04d092f0000f08bf0846704790ea010f1cbf0020704712f07f4f04d1400028bf40f00040704712f100723cbf00f50000704700f0004343f0fe4040f4000070477fea226216bf08467fea23630146420206bf5fea412390ea010f40f4800070474ff0000304e000bf10f0004348bf40425fea000c08bf704743f0964301464ff000001ce0',
    '2de9ff418846364f4a69042a5fd30b69134453f8043c314a934258d1d7f8940194f7eaff07f2141095f752fc002000900190384608f10c016a4695f72ff92046694692f7c5fc0546009810b103685b689847002d3bd02348ebf710fcd7f8b000406800f6d00606f1240008f10c01cdf775feb16af26a1144884221d006692846cdf7b0fd02903046cdf7acfd0299884216d1706803689b689847014668680368d3f82cc00022029be047012386f839300c48ebf7f9fb284603685b689847ade70848ebf7f1fb284603685b689847206841468df723febde8ff8100bf6c69766560140020f0220020',
    'P33 the live picture loop: each frame copied, then the stored picture marked (no redraw of the whole screen)'),
  P(0x7c3cc, 'e0ec0201e0ec0211e0ec0221e0ec0231e0ec0241e0ec0251e0ec0261e0ec0271e0ec0281e0ec0291', '1868084a90420ad1d3f8300138b190f8392022b1002280f83920bdf750bf0022fef75cbc687f1d08',
    'P35 ShouldDraw: a Button whose picture is marked draws now (dead __gnu_Unwind_Save_WMMXD: iWMMXt, never reached)'),
  P(0x853d4, '302e35332e380000', '302e35342e313600', 'P21 the app version string "0.53.8" -> "0.54.16" (8-byte slot)')
]);
// v17 = v16 with the remote's Wi-Fi changed from our server, without the brain (docs/FIRMWARE-V17.md,
// tools/fw/build_v17.py): gui_xml can no longer set the Wi-Fi name or password (appConfig "wifiSsid" / "wifiPass" are not
// read; "wifiMove", a token, marks an offer in config key 0x20, memory only); the StateManager's connection check then
// fetches neeo/wifimove from its server, tries the network it names, keeps it only if the server answers there and goes
// back to the old one otherwise (P39, MOVE, in the ROMFS region's padding: ROM_CODE below); "0.54.17".
CODE_PATCHES.v17 = sorted([...CODE_PATCHES.v16.filter((p) => p.at !== 0x853d4),
  P(0x1074a, '11f0d1fa', 'd9f059fc', 'P38 the StateManager\'s connection check: MOVE first (it ends in CheckConnection)'),
  P(0x19144, '0021', '2021', 'P36 UpdateFromGuiXml: appConfig "wifiMove" -> config key 0x20 (was "wifiSsid" -> key 0)'),
  P(0x19154, 'fff7a6fa', 'aff30080', 'P37 UpdateFromGuiXml: appConfig "wifiPass" no longer read (nop.w)'),
  P(0x1920c, '5c8e1608', '54a21c08', 'P36 the attribute name: "wifiMove" (P39\'s string)'),
  P(0x853d4, '302e35332e380000', '302e35342e313700', 'P21 the app version string "0.53.8" -> "0.54.17" (8-byte slot)')
]);
// v18 = v17 with the docked screensaver's firmware part (docs/FIRMWARE-V18.md, tools/fw/build_v18.py): appConfig
// dockLcdOff (key 11: 0 keeps the LCD on in DOCKED), dockMin / dockMax (keys 0x21 / 0x22); in DOCKED with dockMax the
// StateManager's brightness is dockMin + (dockMax - dockMin) * room light (0..8) / 8, else stock SetBrightness; "0.54.18".
CODE_PATCHES.v18 = sorted([...CODE_PATCHES.v17.filter((p) => ![0x19154, 0x853d4].includes(p.at)),
  P(0x0ba2e, '0af029fa', 'def059fc', 'P41 the StateManager\'s brightness call: BRIGHT (P42)'),
  P(0x19154, 'fff7a6fa', 'd1f0b2f8', 'P40 UpdateFromGuiXml: also dockLcdOff, dockMin, dockMax (READS, P42)'),
  P(0x853d4, '302e35332e380000', '302e35342e313800', 'P21 the app version string "0.53.8" -> "0.54.18" (8-byte slot)')
]);
// v19 = v18 with the LTDC underrun made visible and a DMA2D gap knob (docs/FIRMWARE-V19.md, tools/fw/build_v19.py): the
// firmware's own "LTDC FIFO Underrun Interrupt" line is logged at the uploaded error level (6, as DrawIco's) instead of
// INF, so each underrun reaches /guilogger/tr2/error; appConfig dma2dGap (key 0x23, 0..999) sets the DMA2D's dead time
// between AHB accesses (DMA2D_AMTCR; 0 = off as stock, absent = untouched) so the LTDC gets the SDRAM it needs; "0.54.19".
CODE_PATCHES.v19 = sorted([...CODE_PATCHES.v18.filter((p) => ![0x19154, 0x853d4].includes(p.at)),
  P(0x19154, 'fff7a6fa', 'd1f038f9', 'P40 UpdateFromGuiXml: GAP (v18\'s READS, then dma2dGap -> DMA2D_AMTCR; P44)'),
  P(0x28f18, '0949074b22220320', '0649074b23220620', 'P43 checkForError: the LTDC FIFO underrun logged as ERR (level 6, uploaded), not INF'),
  P(0x853d4, '302e35332e380000', '302e35342e313900', 'P21 the app version string "0.53.8" -> "0.54.19" (8-byte slot)')
]);
// v20 = v19 with the live picture swapped in, not copied, and varLocal (docs/FIRMWARE-V20.md, tools/fw/build_v20.py):
// the picture loop's "done" goes to LIVE (P46) instead of v16's P33: an address ending in "live" is copied over the
// stored picture as before, one ending in "swap" gives the stored picture the new frame's slot (the two ImageContents'
// slot pointers exchanged under the ContentManager mutex: no memcpy of the frame); appConfig varLocal (key 0x24) = 1:
// a changed guidata variable clears the scope's flag without the full redraw (layer-1 widgets are drawn every frame
// anyway); "0.54.20".
CODE_PATCHES.v20 = sorted([...CODE_PATCHES.v19.filter((p) => ![0x0e150, 0x19154, 0x853d4].includes(p.at)),
  P(0x0e150, 'faf7f2ff', 'dcf064f9', 'P32 the picture loop\'s "done": LIVE (P46: copy or swap) instead of v16\'s P33'),
  P(0x19154, 'fff7a6fa', 'd1f0e1f9', 'P40 UpdateFromGuiXml: RD20 (v19\'s GAP, then varLocal -> key 0x24; P46)'),
  P(0x39710, '7ff459af', '70f00d8f', 'P45 the render: a changed guidata variable goes through VARLOC (varLocal 1: no full redraw)'),
  P(0x853d4, '302e35332e380000', '302e35342e323000', 'P21 the app version string "0.53.8" -> "0.54.20" (8-byte slot)')
]);
// v21 = v20 with 24 more glyphs in the icon font ico28 (docs/FIRMWARE-V21.md, tools/fw/build_v21.py): only the ROMFS
// and the version string change; "0.54.21". Its code (here and in ROM_CODE) is v20's.
CODE_PATCHES.v21 = sorted([...CODE_PATCHES.v20.filter((p) => p.at !== 0x853d4),
  P(0x853d4, '302e35332e380000', '302e35342e323100', 'P21 the app version string "0.53.8" -> "0.54.21" (8-byte slot)')
]);
Object.freeze(CODE_PATCHES);

/** Code a build keeps in the ROMFS region's zero padding (after its own ROMFS files, or from v21 between them, before
 *  the stock ROMFS end: the bytes the gate lets differ from stock). Pinned here byte for byte, as the code patches are. */
const P39 = P(0xea000, '', 'f0b5a1b00446814b59689a680a44914280f0f6800878202801d01431f7e7c868002800f0ed800f46202800f2e48008a8784920222ef70afc381d7549002288f779fa41f7ddfd032840f0d18004a8724988f72cfa0ca86f4907222ef7f7fb00200290039008a8009002a80190204600210caa04ab37f786f906460ca887f714fb08a887f711fb04a887f70efb029d002e40f0a680002d00f0b380284603689b689847074628460368db68984706460c2ec0f096806a2e00f29380b81910f8010c002840f08d803846544978f777fd002840f0868007f1090078f7f0fd411e1f2900f27e8007f10a0101442091084678f7e5fd3f2800f2748020990144491cba19914240f06d8018a807f1090188f7cef91ca8209988f7caf910a83e4900222ef795fb14a83b4901222ef790fb07f1090001903e48009003203a4922223a4b2ff785fb3448002118aa2ef794fa314801211caa2ef78ffa18a887f7a6fa1ca887f7a3fa284603685b689847002541f714fd204636f741ff0646002840f01380204637f7cafb0646002840f00c8021482ef7b5fd27480090032022492222224b2ff755fb17e01b48002110aa2ef763fa1948012114aa2ef75efa01961e480090032018492222184b2ff741fb41f7e5fc204636f712ff10a887f767fa14a887f764fa002d0dd0284603685b68984708e008a887f75afa04e0381d0549002288f79af9204621b0bde8f04037f772bd1c1600201cc316080816002038a21c0848a21c0854a21c0860a21c0864a21c0870a21c0878a21c0894a21c086e65656f2f776966696d6f76650000004e45454f5749464900000000776966694d6f766500000000494e4600576966694d6f766500000000746f205b25735d0073617665643a206f6e20746865206e6577206e6574776f726b0000006661696c656420282564293a206261636b20746f20746865206f6c64206e6574776f726b00000000', 'P39 MOVE: the Wi-Fi move, its literals and strings');
const P42 = P(0xea2bc, '', '08b5384b22460b2128462ef7edf9364b2246212128462ef7e7f9344b2246222128462ef7e1f908bd70b504460d462b4b9b7f052b27d1637923bb222000f029f800f036f8064601301dd0642e00d96426212000f01ef800f02bf8411c00d10020b04200d93046082d00d90825311a6943c90846183ff7c6fdb04203d03046fa213ff778fd70bd20462946bde870402bf79bbd134b59689a680a44914206d20b78834201d01431f8e7081d70470020704710b580b18168426869b103290bd800200a241378303b092b05d86043c01801320139f6d110bd0020013810bd741500201c160020aca31c08b8a31c08c0a31c08646f636b4c63644f66660000646f636b4d696e00646f636b4d617800', 'P42 READS, BRIGHT: the docked screensaver');
const P44 = P(0xea3c8, '', '08b5fff777ff0f4b2246232128462ef765f92320fff7b7fffff7c4ff411c0bd0ff2800d9ff20054b1b681b0204d5010200b10131024b196008bd00bf303802404cb0024010a41c08646d61326447617000000000', 'P44 GAP: dma2dGap -> DMA2D_AMTCR, its literals and string');
const P46 = P(0xea41c, '', '2de9ff4188464c4f4a69042a71d30b69134453f8043c464a934204d0454a934267d1012200e000220392d7f8940125f7e3ff07f2141026f74bfc002000900190384608f10c016a4626f728f92046694623f7befc0546009810b103685b689847002d46d035487cf709fcd7f8b000406800f6d00606f1240008f10c015ef76efeb16af26a114488422cd0066928465ef7a9fd029030465ef7a5fd0299884221d1039b43b1287a317a084304d168687168706069600be0706803689b689847014668680368d3f82cc00022029be047012386f8393019487cf7e7fb284603685b689847a2e715487cf7dffb284603685b689847206841461ef711febde8ff8108b5fff754ff0e4b2246242128462ef7bcf808bd2420fff70dfffff71aff012801d04ff743b828464ff7abff4ff747b800bf6c6976657377617060140020f022002060a51c087661724c6f63616c00000000', 'P46 LIVE (the live loop: copy or swap), RD20, VARLOC, literals and string');
export const ROM_CODE = Object.freeze({
  v17: Object.freeze([P39]),
  v18: Object.freeze([P39, P42]),
  v19: Object.freeze([P39, P42, P44]),
  v20: Object.freeze([P39, P42, P44, P46]),
  v21: Object.freeze([P39, P42, P44, P46])   // v21's ROMFS lays its files round this code (one file after it)
});


/** The version each build reports and is offered as (its compiled string). Builds before v10 all say 0.53.8. */
export const FW_VERSIONS = Object.freeze({ v10: '0.54.10', v11: '0.54.11', v12: '0.54.12', v13: '0.54.13', v14: '0.54.14', v15: '0.54.15', v16: '0.54.16', v17: '0.54.17', v18: '0.54.18', v19: '0.54.19', v20: '0.54.20', v21: '0.54.21' });
export const buildVersion = (build) => (build && FW_VERSIONS[build]) || STOCK.version;
const VERSION_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
/** A version the remote reads right: three numbers, each 0..127 (it keeps them as int8). */
export const goodVersion = (v) => { const m = VERSION_RE.exec(String(v ?? '')); return !!m && m.slice(1).every((n) => +n <= 127); };

/** The manifest with only the text of <v> changed to `v` (refused unless rcrc, bcrc, the paths and the empty <rec>
 *  and <git> read back unchanged: <rec> or <git> filled would make the remote reset or boot into recovery). */
export function manifestWithVersion(xml, v) {
  if (!goodVersion(v)) refuse(`bad manifest version ${v}`);
  const m = parseManifest(xml);
  if (m.v === v) return xml;
  const tag = `<v>${m.v}</v>`, at = xml.indexOf(tag);
  if (at < 0 || xml.indexOf('<v>', at + 1) >= 0) refuse('no single <v> element');
  const out = xml.slice(0, at) + `<v>${v}</v>` + xml.slice(at + tag.length);
  const o = parseManifest(out);
  if (o.v !== v || o.f !== m.f || o.r !== m.r || o.b !== m.b || o.crc !== m.crc || o.rcrc !== STOCK.recovery.crc || o.bcrc !== STOCK.bootloader.crc) refuse('manifest with version does not read back right');
  return out;
}

export class FwRefused extends Error {}
const refuse = (why) => { throw new FwRefused(why); };

const TABLE = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i << 24; for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04C11DB7 : c << 1; t[i] = c >>> 0; } return t; })();
/** POSIX cksum of a buffer, as `cksum` prints it and as the manifest's crc/rcrc/bcrc give it. */
export function cksum(buf) {
  let c = 0;
  for (let i = 0; i < buf.length; i++) c = ((c << 8) ^ TABLE[(c >>> 24) ^ buf[i]]) >>> 0;
  for (let n = buf.length; n > 0; n = Math.floor(n / 256)) c = ((c << 8) ^ TABLE[(c >>> 24) ^ (n & 0xFF)]) >>> 0;
  return (~c) >>> 0;
}
const hex8 = (n) => '0x' + n.toString(16).padStart(8, '0');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

const MANIFEST = /^<fw xv="1"><v>([0-9.]+)<\/v><f>(\/[0-9a-f]{40}\/neeo_release\.bin)<\/f><crc>(0x[0-9a-f]{8})<\/crc><r>(\/[0-9a-f]{40}\/recovery_release\.bin)<\/r><rcrc>(0x[0-9a-f]{8})<\/rcrc><b>(\/[0-9a-f]{40}\/bootloader_release\.bin)<\/b><bcrc>(0x[0-9a-f]{8})<\/bcrc><rec><\/rec><git><\/git><\/fw>\n?$/;
/** The manifest's fields, or a refusal if it is not exactly the shape the brain serves. */
export function parseManifest(xml) {
  const m = MANIFEST.exec(xml);
  if (!m) refuse('the manifest is not in the expected form');
  const [, v, f, crc, r, rcrc, b, bcrc] = m;
  if (f.slice(0, 41) !== r.slice(0, 41) || f.slice(0, 41) !== b.slice(0, 41)) refuse('the three firmware paths are not in one folder');
  return { v, f, crc, r, rcrc, b, bcrc };
}

/** The manifest to offer instead of the brain's: the brain's own bytes with only the text inside <crc> changed.
 *  Refuses unless version, rcrc, bcrc (and the brain's app crc) are the stock values. */
export function patchedManifest(brainXml, patchedCrc) {
  if (typeof brainXml !== 'string') refuse('no manifest');
  const m = parseManifest(brainXml);
  if (m.v !== STOCK.version) refuse(`manifest version ${m.v}, not ${STOCK.version}`);
  if (m.rcrc !== STOCK.recovery.crc) refuse(`manifest rcrc ${m.rcrc} is not the stock recovery's ${STOCK.recovery.crc}`);
  if (m.bcrc !== STOCK.bootloader.crc) refuse(`manifest bcrc ${m.bcrc} is not the stock bootloader's ${STOCK.bootloader.crc}`);
  if (m.crc !== STOCK.app.crc) refuse(`the brain's app crc ${m.crc} is not the stock ${STOCK.app.crc}`);
  if (!/^0x[0-9a-f]{8}$/.test(patchedCrc) || patchedCrc === STOCK.app.crc) refuse(`bad patched crc ${patchedCrc}`);
  const at = brainXml.indexOf(`<crc>${m.crc}</crc>`);
  if (at < 0 || brainXml.indexOf(`<crc>`, at + 1) >= 0) refuse('no single <crc> element');
  const out = brainXml.slice(0, at + 5) + patchedCrc + brainXml.slice(at + 5 + m.crc.length);
  // belt and braces: read back what will be sent
  const o = parseManifest(out);
  if (o.v !== m.v || o.f !== m.f || o.r !== m.r || o.b !== m.b || o.rcrc !== STOCK.recovery.crc || o.bcrc !== STOCK.bootloader.crc || o.crc !== patchedCrc) refuse('patched manifest does not read back right');
  if (out.length !== brainXml.length) refuse('patched manifest changed length');
  for (let i = 0; i < out.length; i++) if (out[i] !== brainXml[i] && (i < at + 5 || i >= at + 5 + patchedCrc.length)) refuse(`patched manifest differs from the brain's outside <crc> at ${i}`);
  return out;
}

/** A recovery or bootloader image as the brain serves it must be the pinned stock file, bit for bit. */
export function checkStockFile(kind, buf) {
  const s = STOCK[kind];
  if (!s || !s.sha256) refuse(`unknown image ${kind}`);
  if (!Buffer.isBuffer(buf)) refuse(`${s.file}: no data`);
  if (buf.length !== s.size) refuse(`${s.file}: ${buf.length} bytes, stock is ${s.size}`);
  if (hex8(cksum(buf)) !== s.crc) refuse(`${s.file}: cksum ${hex8(cksum(buf))}, stock is ${s.crc}`);
  if (sha(buf) !== s.sha256) refuse(`${s.file}: sha256 is not the stock file's`);
  return true;
}

/** The patched app image: stock everywhere outside the ROMFS (bar the pinned code patches `codePatches`, if any), a
 *  right header, the stock version, the offline verification passed for exactly this file. Returns its manifest crc. */
export function checkPatchedImage(img, stockApp, verify, codePatches = [], romCode = []) {
  checkStockFile('app', stockApp);
  if (!Buffer.isBuffer(img)) refuse('no patched image');
  if (img.length !== STOCK.app.size || img.length > STOCK.slot) refuse(`patched image is ${img.length} bytes, stock is ${STOCK.app.size}`);
  if (img.subarray(8, 12).toString('hex') !== STOCK.versionBytes) refuse('patched image does not carry version 0.53.8');
  if (img.readUInt32LE(4) !== img.length - 12) refuse('patched image: header length wrong');
  if (img.readUInt32LE(0) !== cksum(img.subarray(12))) refuse('patched image: header cksum wrong');
  const a = STOCK.romOff, b = STOCK.romOff + STOCK.romUsed;
  if (img.subarray(a, a + 4).toString('latin1') !== '.moR' || stockApp.subarray(a, a + 4).toString('latin1') !== '.moR') refuse('no ROMFS where it should be');
  const want = Buffer.from(stockApp.subarray(0, a));
  let end = 0x1000;                                   // never the header or the vector table; sites in order, no overlap
  for (const p of codePatches) {
    const old = Buffer.from(p.old, 'hex'), nu = Buffer.from(p.new, 'hex');
    if (!Number.isInteger(p.at) || p.at < end || p.at + old.length > a || old.length !== nu.length || !old.length) refuse(`bad code patch at ${p.at}`);
    if (!want.subarray(p.at, p.at + old.length).equals(old)) refuse(`code patch at ${p.at}: stock bytes are not ${p.old}`);
    nu.copy(want, p.at);
    end = p.at + old.length;
  }
  if (!img.subarray(4, a).equals(want.subarray(4, a))) refuse('patched image differs from stock before the ROMFS (code!)');
  if (!img.subarray(b).equals(stockApp.subarray(b))) refuse('patched image differs from stock after the ROMFS');
  if (img.equals(stockApp)) refuse('the "patched" image is the stock image');
  // code in the ROMFS region's padding (ROM_CODE): there, byte for byte, inside the stock ROMFS region (v21's files lie round it)
  for (const p of romCode) {
    const nu = Buffer.from(p.new, 'hex');
    if (!Number.isInteger(p.at) || p.at < a || p.at + nu.length > b || !nu.length) refuse(`bad ROMFS-region code at ${p.at}`);
    if (!img.subarray(p.at, p.at + nu.length).equals(nu)) refuse(`ROMFS-region code at ${p.at} is not the pinned bytes`);
  }
  const crc = hex8(cksum(img));
  if (!verify || verify.passed !== true || verify.sha256 !== sha(img) || verify.crc !== crc) refuse('the offline verification (tools/fw/verify_poc.py, verify_v2.py, verify_v3.py, verify_v4.py, verify_v5.py, verify_v6.py, verify_v7.py, verify_v8.py, verify_v9.py, verify_v10.py, verify_v11.py, verify_v12.py, verify_v13.py, verify_v14.py, verify_v15.py, verify_v16.py, verify_v17.py, verify_v18.py, verify_v19.py, verify_v20.py or verify_v21.py) has not passed for this exact file');
  return crc;
}

/** The whole gate. `get(path)` fetches a path from the real brain (Buffer). Returns what to serve, or throws FwRefused. */
export async function fwGate({ get, manifestPath, patchedImage, verify, codePatches = [], romCode = [] }) {
  const xml = (await get(manifestPath)).toString('latin1');
  const m = parseManifest(xml);
  if (!manifestPath.startsWith(m.f.slice(0, 41))) refuse('the manifest names another folder than the one asked for');
  const [recovery, bootloader, stockApp] = await Promise.all([get(m.r), get(m.b), get(m.f)]);
  checkStockFile('recovery', recovery);
  checkStockFile('bootloader', bootloader);
  const crc = checkPatchedImage(patchedImage, stockApp, verify, codePatches, romCode);
  const manifest = patchedManifest(xml, crc);
  return { manifest: Buffer.from(manifest, 'latin1'), brainManifest: xml, image: patchedImage, crc, paths: m, recovery, bootloader };
}

const DIR = new URL('../data/', import.meta.url);
/** The switch, data/brain/fw-patch, read on every request. `on` = the first patched image (data/firmware/poc, the
 *  PoC of 2026-12-15), `v2` = data/firmware/v2 (adds the app logo fonts and the two disc fonts), `v3` = data/firmware/v3
 *  (v2 plus the pinned CODE_PATCHES.v3), `v4` = data/firmware/v4 (v3 plus CODE_PATCHES.v4, see-through widgets), `v5` =
 *  data/firmware/v5 (v4 plus the Wi-Fi LOW_LATENCY policy), `v3w` = data/firmware/v3w (v3 plus the same), `v6` =
 *  data/firmware/v6 (v5 with three more glyphs in ico28: sofa, lbpause, lbrestore), `v7` = data/firmware/v7 (v6 plus
 *  the JN keepalive reset only while the 6LoWPAN flag is on), `v8` = data/firmware/v8 (v7 plus the dock patches: fast
 *  polls and a wake on ChangeScreen while docked, when powerSaveTimeout is odd), `v9` = data/firmware/v9 (v8 with the
 *  NEEO Reborn logo on the startup screens), `v10` = data/firmware/v10 (v9 reporting version 0.54.10), `v11` = data/firmware/v11 (v10 with a 200 ms StateManager
 *  tick, the first poll after a key at once and a 150 ms idle dim, reporting 0.54.11), `v12` = data/firmware/v12 (v11 with
 *  quicker picture wake-ups, no per-tick Wi-Fi RSSI variable and a drawing thread that sleeps until 2 ms before the
 *  vsync, reporting 0.54.12), `v13` = data/firmware/v13 (v12 with a start-up logo small enough for the 32k picture
 *  class, reporting 0.54.13), `v14` = data/firmware/v14 (v13 downloading the app image into one Generic1200k slot and
 *  reloading the project GUI after a failed update, reporting 0.54.14), `v15` = data/firmware/v15 (v14 with a live
 *  picture: an address ending in "live" is fetched again and copied over itself until the server answers 204,
 *  reporting 0.54.15), `v16` = data/firmware/v16 (v15 drawing only the live picture's button for each frame, not the
 *  whole screen, reporting 0.54.16), `v17` = data/firmware/v17 (v16 with the Wi-Fi changed from our server, tested
 *  before it is kept, reporting 0.54.17), `v18` = data/firmware/v18 (v17 with the docked screensaver: the LCD kept on and
 *  its brightness set from appConfig on the dock, reporting 0.54.18), `v19` = data/firmware/v19 (v18 with each LTDC
 *  underrun uploaded and the DMA2D gap from appConfig dma2dGap, reporting 0.54.19), `v20` = data/firmware/v20 (v19
 *  with the live frame swapped in instead of copied, for addresses ending in "swap", and appConfig varLocal, reporting
 *  0.54.20), `v21` = data/firmware/v21 (v20 with 24 more glyphs in ico28, reporting 0.54.21). Anything
 *  else, or no file: stock is served when the remote asks. Returns the folder under data/firmware/ to serve from, or null.
 *  What may be OFFERED for an install by itself is fwPatchOffer's: only a build word or `stock`. */
export const FW_BUILDS = { on: 'poc', v2: 'v2', v3: 'v3', v4: 'v4', v5: 'v5', v3w: 'v3w', v6: 'v6', v7: 'v7', v8: 'v8', v9: 'v9', v10: 'v10', v11: 'v11', v12: 'v12', v13: 'v13', v14: 'v14', v15: 'v15', v16: 'v16', v17: 'v17', v18: 'v18', v19: 'v19', v20: 'v20', v21: 'v21' };
export function fwPatchWhich(file = new URL('brain/fw-patch', DIR)) {
  try { const w = readFileSync(file, 'utf8').trim(); return Object.hasOwn(FW_BUILDS, w) ? FW_BUILDS[w] : null; } catch { return null; }
}
export const fwPatchOn = (file) => fwPatchWhich(file) !== null;
/** 21 Dec (reliability review): what fw-patch offers for an install by itself (fwauto.js). { build }: a build folder, or
 *  build null for the explicit word `stock`. null when the file names neither: missing, unreadable, empty, `off` or a
 *  word it does not know. null offers nothing, so the remote keeps the build it runs. Before, all of those meant stock,
 *  and a remote on v10 left on its dock installed stock firmware by itself (blank icons, no dock or radio patches). */
export function fwPatchOffer(file = new URL('brain/fw-patch', DIR)) {
  let w;
  try { w = readFileSync(file, 'utf8').trim(); } catch { return null; }
  if (w === 'stock') return { build: null };
  return Object.hasOwn(FW_BUILDS, w) ? { build: FW_BUILDS[w] } : null;
}
export function loadPatched(build = 'poc') {
  if (!Object.values(FW_BUILDS).includes(build)) refuse(`no such patched build: ${build}`);
  const dir = new URL(`firmware/${build}/`, DIR);
  return { patchedImage: readFileSync(new URL('neeo_release.bin', dir)), verify: JSON.parse(readFileSync(new URL('verify.json', dir), 'utf8')), codePatches: CODE_PATCHES[build] ?? [], romCode: ROM_CODE[build] ?? [] };
}
export const FW_PATH = /^\/[0-9a-f]{40}\/(neeo\.xml|neeo_release\.bin|recovery_release\.bin|bootloader_release\.bin)$/;

/** What to do with the brain's answer `buf` (status, Content-Range) to a firmware GET while the switch is on.
 *  Returns the body to send; throws FwRefused if a recovery/bootloader answer is not stock (the caller answers 502). */
export function fwBody(kind, gate, status, contentRange, buf) {
  // 21 Dec: our manifest may differ in length from the brain's (fwauto changes <v>): the brain's answer is checked
  // against the brain's own manifest, whole, and ours is sent whole (the remote never asks for part of a manifest)
  if (kind === 'neeo.xml') {
    const brain = Buffer.from(gate.brainManifest, 'latin1');
    if (status !== 200) refuse(`${kind}: brain answered ${status}`);
    if (!buf.equals(brain)) refuse(`${kind}: the brain's bytes changed since the check`);
    return gate.manifest;
  }
  const want = kind === 'neeo.xml' ? gate.manifest : kind === 'neeo_release.bin' ? gate.image : kind === 'recovery_release.bin' ? gate.recovery : gate.bootloader;
  const stock = kind === 'neeo.xml' ? Buffer.from(gate.brainManifest, 'latin1') : kind === 'neeo_release.bin' ? null : want;
  let a = 0, b = want.length;
  if (status === 206) {
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange ?? '');
    if (!m || +m[3] !== want.length || +m[2] < +m[1] || +m[2] >= want.length) refuse(`${kind}: unexpected Content-Range ${contentRange}`);
    a = +m[1]; b = +m[2] + 1;
  } else if (status !== 200) refuse(`${kind}: brain answered ${status}`);
  if (buf.length !== b - a) refuse(`${kind}: brain sent ${buf.length} bytes, expected ${b - a}`);
  if (stock && !buf.equals(stock.subarray(a, b))) refuse(`${kind}: the brain's bytes changed since the check`);
  return want.subarray(a, b);
}
