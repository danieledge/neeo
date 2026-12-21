// 21 Dec: a worker thread for fourzl.js packOff: one 4ZL picture's pixel work, off the event loop.
import { parentPort } from 'node:worker_threads';
import { pack4zl } from './pixels.js';
parentPort.on('message', ({ id, ab, w, h, bpp, opt }) => {
  try {
    const out = pack4zl(Buffer.from(ab), w, h, bpp, opt);
    const copy = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
    parentPort.postMessage({ id, out: new Uint8Array(copy) }, [copy]);
  } catch (e) { parentPort.postMessage({ id, error: e.message }); }
});
