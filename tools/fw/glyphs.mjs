// The glyphs of the firmware-patch icon fonts ico28 and ico40 (pure data; used by tools/fw/icons.mjs and src/fwfont.js).
// our name -> [Lucide name, filled]; the order fixes the code points (U+E100 + index): only ever append.
// 'custom:<name>' is our own drawing, tools/fw/custom-icons/<name>.svg (same 24-unit viewBox, stroke 2, round caps).
export const GLYPHS = [
  ['play', 'play', 1], ['pause', 'pause', 1], ['prev', 'skip-back', 1], ['next', 'skip-forward', 1], ['rew', 'rewind', 1], ['fwd', 'fast-forward', 1],
  ['plus', 'plus', 0], ['minus', 'minus', 0], ['check', 'check', 0], ['x', 'x', 0], ['power', 'power', 0], ['cog', 'settings', 0],
  ['bell', 'bell', 0], ['camera', 'video', 0], ['music', 'music', 0], ['library', 'library-big', 0], ['light', 'lightbulb', 0], ['tv', 'tv', 0],
  ['apps', 'layout-grid', 0], ['queue', 'list-music', 0], ['speaker', 'speaker', 0], ['home', 'house', 0], ['scene', 'sparkles', 0],
  ['shuffle', 'shuffle', 0], ['repeat', 'repeat', 0], ['vol-', 'volume-1', 0], ['vol+', 'volume-2', 0], ['mute', 'volume-x', 0],
  ['refresh', 'refresh-cw', 0], ['back', 'chevron-left', 0], ['right', 'chevron-right', 0], ['up', 'chevron-up', 0], ['down', 'chevron-down', 0],
  ['sun', 'sun', 0], ['clear', 'list-x', 0], ['playing', 'audio-lines', 0], ['bellring', 'bell-ring', 0], ['offline', 'cloud-off', 0],
  // firmware v6 (tools/fw/build_v6.py): ico28 of v2 to v5 holds only the 38 above
  ['sofa', 'sofa', 0], ['lbpause', 'custom:lightbulb-pause-b', 0], ['lbrestore', 'custom:lightbulb-restore-c', 0]
];
export const ICO28_V5_COUNT = 38; // ico28 in firmware v2 to v5 holds only the first 38 glyphs (play … offline)
export const ICO_BASE = 0xE100;   // glyph i is U+E100 + i, written in gui_xml as icoChar="#e1xx"
export const DISC_BASE = 0xE200;  // font `disc`: U+E200 = 72 px solid disc, U+E201 = 104 px
export const DISCS = [72, 104];
export const ICO40_COUNT = 12;    // ico40 holds only the first 12 glyphs (play … cog)
