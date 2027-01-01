/* FrostVoice — Native On-Device TinyASR WebAssembly Worker
 * Uses TelegramMessenger/TinyASR (Apache 2.0) running 100% locally in the browser.
 * No API key, no server upload, zero cost.
 */

let MEM = null;
let x = null;
let vad = null;
let para = null;
const models = {}; // url -> tinyasr_models ptr
let S = 0;
let M = 0;
const BEAM = 1; // greedy for fast real-time browser speed

const mem = () => new Uint8Array(MEM.buffer);
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function readCString(ptr) {
  if (!ptr) return null;
  const m = mem();
  let end = ptr;
  while (m[end]) end++;
  return decoder.decode(m.slice(ptr, end));
}

function putBytes(bytes) {
  const ptr = x.tinyasr_alloc(bytes.length);
  mem().set(bytes, ptr);
  return [ptr, bytes.length];
}

function putCStr(str) {
  return putBytes(encoder.encode(str + '\0'));
}

function freeBuf([ptr, len]) {
  x.tinyasr_dealloc(ptr, len);
}

function withPcm(float32, fn) {
  const ptr = x.tinyasr_alloc(float32.length * 4);
  new Float32Array(MEM.buffer, ptr, float32.length).set(float32);
  try {
    return fn(ptr);
  } finally {
    x.tinyasr_dealloc(ptr, float32.length * 4);
  }
}

function loadModel(key, arrayBuffer) {
  if (models[key]) return;
  const a = putBytes(new Uint8Array(arrayBuffer));
  const v = putBytes(vad);
  const err = x.tinyasr_alloc(256);
  const m = x.tinyasr_load(a[0], a[1], v[0], v[1], err, 256);
  freeBuf(a);
  freeBuf(v);
  const errText = readCString(err);
  x.tinyasr_dealloc(err, 256);
  if (!m) throw new Error(errText || 'Failed to load TinyASR model');

  if (para) {
    const pb = putBytes(para);
    const pe = x.tinyasr_alloc(256);
    x.tinyasr_set_para(m, pb[0], pb[1], pe, 256);
    freeBuf(pb);
    x.tinyasr_dealloc(pe, 256);
  }
  models[key] = m;
}

function createWithErr(makeFn, lang) {
  const l = putCStr(lang || '');
  const err = x.tinyasr_alloc(512);
  mem()[err] = 0;
  const ptr = makeFn(l[0], err, 512);
  const errText = readCString(err);
  freeBuf(l);
  x.tinyasr_dealloc(err, 512);
  if (!ptr) throw new Error(errText || 'Could not start TinyASR session');
  return ptr;
}

function stopSession() {
  if (!S) return;
  const evStr = readCString(x.tinyasr_session_finish(S));
  if (evStr) {
    postMessage({ type: 'events', ev: JSON.parse(evStr) });
  }
  x.tinyasr_session_free(S);
  S = 0;
}

self.onmessage = async (event) => {
  const msg = event.data;
  try {
    if (msg.type === 'init') {
      vad = new Uint8Array(msg.vad);
      para = msg.para ? new Uint8Array(msg.para) : null;
      const nowFn = () => performance.now();
      const mod = new WebAssembly.Module(msg.wasm);
      const inst = new WebAssembly.Instance(mod, { env: { now: nowFn } });
      x = inst.exports;
      MEM = x.memory;
      postMessage({ type: 'ready' });
    } else if (msg.type === 'model') {
      const t0 = performance.now();
      loadModel(msg.key, msg.buf);
      postMessage({ type: 'loaded', key: msg.key, ms: Math.round(performance.now() - t0) });
    } else if (msg.type === 'start') {
      stopSession();
      M = models[msg.key];
      if (!M) throw new Error('Model not loaded');
      S = createWithErr((l, err, n) => x.tinyasr_session_new(M, l, x.tinyasr_clock(), BEAM, 0, err, n), msg.lang);
      postMessage({ type: 'started' });
    } else if (msg.type === 'audio') {
      if (S && msg.pcm && msg.pcm.length > 0) {
        const res = withPcm(msg.pcm, (p) => x.tinyasr_session_push(S, p, msg.pcm.length));
        const evStr = readCString(res);
        if (evStr) {
          const parsed = JSON.parse(evStr);
          if (parsed.length > 0) postMessage({ type: 'events', ev: parsed });
        }
      }
    } else if (msg.type === 'stop') {
      stopSession();
      postMessage({ type: 'stopped' });
    } else if (msg.type === 'file') {
      stopSession();
      const modelPtr = models[msg.key];
      if (!modelPtr) throw new Error('Model not loaded');
      const totalSec = msg.pcm.length / 16000;
      const f = createWithErr((l, err, n) => x.tinyasr_file_new(modelPtr, l, BEAM, err, n), msg.lang);
      const drain = () => {
        let r;
        while ((r = x.tinyasr_file_next(f))) {
          const wordsStr = readCString(r);
          if (wordsStr) {
            postMessage({ type: 'events', ev: [{ type: 'commit', words: JSON.parse(wordsStr) }] });
          }
          const done = totalSec > 0 ? Math.min(1, x.tinyasr_file_position(f) / totalSec) : 1;
          postMessage({ type: 'progress', done });
        }
      };
      for (let off = 0; off < msg.pcm.length; off += 80000) {
        const chunk = msg.pcm.subarray(off, Math.min(off + 80000, msg.pcm.length));
        withPcm(chunk, (p) => x.tinyasr_file_push(f, p, chunk.length));
        drain();
      }
      x.tinyasr_file_finish(f);
      drain();
      x.tinyasr_file_free(f);
      postMessage({ type: 'filedone' });
    }
  } catch (err) {
    postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
