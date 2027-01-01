/* FrostVoice — Native On-Device TinyASR Client Controller
 * Runs TelegramMessenger/TinyASR (Apache 2.0) directly in FrostVoice via WebAssembly.
 * ZERO iframe, ZERO redirect, ZERO API key, $0 cost.
 */

export interface TinyAsrWord {
  text: string;
  start?: number;
  end?: number;
  join?: boolean;
}

export interface TinyAsrEvent {
  type: 'commit' | 'partial' | 'replace' | 'eou';
  words?: TinyAsrWord[];
  open?: TinyAsrWord[];
  tail?: TinyAsrWord[];
  p?: number;
}

export interface TinyAsrPack {
  languages: string[];
  model: string;
  version: number;
}

const VAD_URL = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/silero_vad.onnx.gz';
const PARA_URL = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/tinypar.tpar.gz';

const DB_NAME = 'frostvoice_tinyasr_cache_v1';
const STORE_NAME = 'blobs';

function openCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getCachedBlob(key: string): Promise<ArrayBuffer | null> {
  try {
    const db = await openCacheDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve((req.result as ArrayBuffer | undefined) || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function setCachedBlob(key: string, buf: ArrayBuffer): Promise<void> {
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(buf, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore storage quota errors
  }
}

async function gunzipIfNeeded(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const head = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buf;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

export async function fetchAndCacheGzip(
  url: string,
  onProgress?: (pct: number) => void
): Promise<ArrayBuffer> {
  const cached = await getCachedBlob(url);
  if (cached) {
    onProgress?.(100);
    return cached;
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url.split('/').pop()}`);

  const total = Number(res.headers.get('content-length') || 0);
  if (!res.body || total === 0) {
    const raw = await res.arrayBuffer();
    const unpacked = await gunzipIfNeeded(raw);
    await setCachedBlob(url, unpacked);
    onProgress?.(100);
    return unpacked;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress?.(Math.min(99, Math.round((loaded / total) * 100)));
  }

  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }

  const unpacked = await gunzipIfNeeded(combined.buffer);
  await setCachedBlob(url, unpacked);
  onProgress?.(100);
  return unpacked;
}

/** Downsample any mono Float32 PCM buffer to 16 kHz mono Float32 [-1, 1]. */
export function resampleTo16k(input: Float32Array, sourceRate: number): Float32Array {
  const targetRate = 16000;
  if (sourceRate === targetRate) return input;
  const ratio = sourceRate / targetRate;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] || 0;
    const b = idx + 1 < input.length ? input[idx + 1] : a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export function joinTinyAsrWords(words: TinyAsrWord[] | undefined): string {
  if (!words || words.length === 0) return '';
  let out = '';
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w?.text) continue;
    if (i > 0 && !w.join && out.length > 0) out += ' ';
    out += w.text;
  }
  return out.trim();
}

export class TinyAsrEngine {
  private worker: Worker | null = null;
  private initialized = false;
  private loadedModels = new Set<string>();
  private onEvents: (ev: TinyAsrEvent[]) => void;
  private onError: (msg: string) => void;
  private onStatus: (msg: string) => void;
  private onProgress: (pct: number | null) => void;
  private onFileDone?: () => void;

  constructor(opts: {
    onEvents: (ev: TinyAsrEvent[]) => void;
    onError: (msg: string) => void;
    onStatus: (msg: string) => void;
    onProgress: (pct: number | null) => void;
    onFileDone?: () => void;
  }) {
    this.onEvents = opts.onEvents;
    this.onError = opts.onError;
    this.onStatus = opts.onStatus;
    this.onProgress = opts.onProgress;
    this.onFileDone = opts.onFileDone;
  }

  private async pickWasm(): Promise<ArrayBuffer> {
    try {
      const relaxed = await fetch('/tinyasr/tinyasr-relaxed.wasm');
      if (relaxed.ok) {
        const buf = await relaxed.arrayBuffer();
        if (WebAssembly.validate(buf)) return buf;
      }
    } catch {
      // Fallback to standard WASM
    }
    const standard = await fetch('/tinyasr/tinyasr.wasm');
    if (!standard.ok) throw new Error('Failed to load local /tinyasr/tinyasr.wasm');
    return standard.arrayBuffer();
  }

  private sendAndWait(payload: Record<string, unknown>, expectedType: string, transfer?: Transferable[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const w = this.worker;
      if (!w) return reject(new Error('Worker not ready'));
      const handler = (e: MessageEvent) => {
        if (e.data?.type === expectedType) {
          w.removeEventListener('message', handler);
          resolve();
        } else if (e.data?.type === 'error') {
          w.removeEventListener('message', handler);
          reject(new Error(e.data.message || 'TinyASR worker error'));
        }
      };
      w.addEventListener('message', handler);
      if (transfer) w.postMessage(payload, transfer);
      else w.postMessage(payload);
    });
  }

  async ensureReady(pack: TinyAsrPack): Promise<void> {
    if (!this.worker) {
      this.worker = new Worker('/tinyasr/worker.js');
      this.worker.onmessage = (e) => {
        const d = e.data;
        if (d.type === 'events' && Array.isArray(d.ev)) {
          this.onEvents(d.ev as TinyAsrEvent[]);
        } else if (d.type === 'progress') {
          this.onProgress(Math.round((d.done || 0) * 100));
        } else if (d.type === 'filedone') {
          this.onProgress(null);
          this.onFileDone?.();
        } else if (d.type === 'error') {
          this.onError(d.message || 'TinyASR error');
        }
      };
    }

    if (!this.initialized) {
      this.onStatus('Loading TinyASR runtime…');
      this.onProgress(5);
      const [wasm, vad, para] = await Promise.all([
        this.pickWasm(),
        fetchAndCacheGzip(VAD_URL),
        fetchAndCacheGzip(PARA_URL).catch(() => null),
      ]);
      await this.sendAndWait({ type: 'init', wasm, vad, para }, 'ready', [
        wasm,
        vad,
        ...(para ? [para] : []),
      ]);
      this.initialized = true;
    }

    if (!this.loadedModels.has(pack.model)) {
      const name = pack.model.split('/').pop() || 'model';
      this.onStatus(`Downloading ${name} (cached offline)…`);
      const buf = await fetchAndCacheGzip(pack.model, (pct) => this.onProgress(pct));
      this.onStatus('Initializing model…');
      await this.sendAndWait({ type: 'model', key: pack.model, buf }, 'loaded', [buf]);
      this.loadedModels.add(pack.model);
    }

    this.onProgress(null);
  }

  startSession(pack: TinyAsrPack, langCode: string): void {
    this.worker?.postMessage({ type: 'start', key: pack.model, lang: langCode });
  }

  pushAudio(pcm16k: Float32Array): void {
    this.worker?.postMessage({ type: 'audio', pcm: pcm16k }, [pcm16k.buffer]);
  }

  stopSession(): void {
    this.worker?.postMessage({ type: 'stop' });
  }

  transcribeFile(pack: TinyAsrPack, langCode: string, pcm16k: Float32Array): void {
    this.worker?.postMessage({ type: 'file', key: pack.model, lang: langCode, pcm: pcm16k }, [pcm16k.buffer]);
  }

  destroy(): void {
    this.worker?.terminate();
    this.worker = null;
    this.initialized = false;
    this.loadedModels.clear();
  }
}
