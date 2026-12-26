/* ============================================================
   FrostVoice — DSA-Based Performance Engine
   Developed by Vignesh Parmar

   Implements:
   1. Trie (Prefix Tree) for O(L) multi-word custom vocabulary replacement
   2. KMP (Knuth-Morris-Pratt) for O(N + M) exact substring search & highlighting
   3. O(1) LRU Cache (Map insertion-order) for memoized text refinement
   4. O(1) Hash Set lookup for single-pass filler-word stripping
   5. Ring Buffer (circular array) for O(1) smoothed audio level tracking
   6. Running Stats accumulator for O(1) incremental word/char/confidence deltas
   ============================================================ */

import type { TranscriptSegment } from '@/types/transcript';

// ---------- 1. Trie (Prefix Tree) for Custom Vocabulary ----------
interface TrieNode {
  children: Map<string, TrieNode>;
  replacement: string | null;
}

export class VocabTrie {
  private root: TrieNode = { children: new Map(), replacement: null };

  constructor(rawRules: string) {
    this.build(rawRules);
  }

  private createNode(): TrieNode {
    return { children: new Map(), replacement: null };
  }

  build(rawRules: string): void {
    this.root = this.createNode();
    const lines = rawRules.split('\n');
    for (const line of lines) {
      const idx = line.indexOf('=>');
      if (idx === -1) continue;
      const from = line.slice(0, idx).trim().toLowerCase();
      const to = line.slice(idx + 2).trim();
      if (!from || !to) continue;

      const tokens = from.split(/\s+/);
      let node = this.root;
      for (const token of tokens) {
        let next = node.children.get(token);
        if (!next) {
          next = this.createNode();
          node.children.set(token, next);
        }
        node = next;
      }
      node.replacement = to;
    }
  }

  /** Single-pass longest-match replacement in O(L) time. */
  replace(tokens: string[]): string[] {
    const out: string[] = [];
    const n = tokens.length;
    let i = 0;

    while (i < n) {
      let node: TrieNode | undefined = this.root;
      let matchEnd = -1;
      let matchReplacement: string | null = null;

      for (let j = i; j < n; j++) {
        const key = tokens[j].toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
        if (!key) break;
        node = node.children.get(key);
        if (!node) break;
        if (node.replacement !== null) {
          matchEnd = j;
          matchReplacement = node.replacement;
        }
      }

      if (matchReplacement !== null && matchEnd >= i) {
        const trailingPunct = tokens[matchEnd].match(/[^\p{L}\p{N}]+$/u)?.[0] || '';
        const leadingPunct = tokens[i].match(/^[^\p{L}\p{N}]+/u)?.[0] || '';
        out.push(leadingPunct + matchReplacement + trailingPunct);
        i = matchEnd + 1;
      } else {
        out.push(tokens[i]);
        i++;
      }
    }

    return out;
  }
}

// ---------- 2. KMP (Knuth-Morris-Pratt) Substring Search ----------
export function buildKmpLps(pattern: string): number[] {
  const m = pattern.length;
  const lps = new Array<number>(m).fill(0);
  let len = 0;
  let i = 1;

  while (i < m) {
    if (pattern[i] === pattern[len]) {
      len++;
      lps[i] = len;
      i++;
    } else if (len !== 0) {
      len = lps[len - 1];
    } else {
      lps[i] = 0;
      i++;
    }
  }
  return lps;
}

/** Returns start indices of all non-overlapping matches in O(N + M) time. */
export function kmpFindAll(text: string, query: string, lps?: number[]): number[] {
  const pat = query.toLowerCase();
  const src = text.toLowerCase();
  const m = pat.length;
  const n = src.length;
  if (m === 0 || m > n) return [];

  const table = lps || buildKmpLps(pat);
  const indices: number[] = [];
  let i = 0;
  let j = 0;

  while (i < n) {
    if (src[i] === pat[j]) {
      i++;
      j++;
      if (j === m) {
        indices.push(i - j);
        j = 0; // non-overlapping for clean highlighting
      }
    } else if (j !== 0) {
      j = table[j - 1];
    } else {
      i++;
    }
  }
  return indices;
}

// ---------- 3. O(1) LRU Cache ----------
export class LRUCache<K, V> {
  private map = new Map<K, V>();
  private readonly capacity: number;

  constructor(capacity = 128) {
    this.capacity = Math.max(1, capacity);
  }

  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    // Refresh recency in O(1)
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.capacity) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, value);
  }

  clear(): void {
    this.map.clear();
  }
}

// ---------- 4. O(1) Hash Set Filler-Word Filter ----------
const FILLER_WORDS = new Set([
  'um',
  'umm',
  'uh',
  'uhh',
  'er',
  'err',
  'ah',
  'ahh',
  'hmm',
  'hmmm',
]);

export function stripFillerTokens(tokens: string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const clean = tokens[i].toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    // Skip single-word fillers in O(1)
    if (FILLER_WORDS.has(clean)) continue;
    // Skip two-word filler "you know" in O(1)
    if (
      clean === 'you' &&
      i + 1 < tokens.length &&
      tokens[i + 1].toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') === 'know'
    ) {
      i++;
      continue;
    }
    result.push(tokens[i]);
  }
  return result;
}

// ---------- 5. Fixed-Size Ring Buffer for Smooth Audio Levels ----------
export class AudioRingBuffer {
  private readonly buffer: Float32Array;
  private index = 0;
  private count = 0;
  private sum = 0;

  constructor(size = 8) {
    this.buffer = new Float32Array(Math.max(1, size));
  }

  push(value: number): number {
    if (this.count === this.buffer.length) {
      this.sum -= this.buffer[this.index];
    } else {
      this.count++;
    }
    this.buffer[this.index] = value;
    this.sum += value;
    this.index = (this.index + 1) % this.buffer.length;
    return this.sum / this.count;
  }

  reset(): void {
    this.buffer.fill(0);
    this.index = 0;
    this.count = 0;
    this.sum = 0;
  }
}

// ---------- 6. Incremental Transcript Stats (O(1) deltas) ----------
export interface TranscriptStats {
  words: number;
  chars: number;
  confSum: number;
  confCount: number;
}

export function countTokensFast(text: string): number {
  let count = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    const isSpace = ch === 32 || ch === 9 || ch === 10 || ch === 13;
    if (!isSpace && !inWord) {
      count++;
      inWord = true;
    } else if (isSpace) {
      inWord = false;
    }
  }
  return count;
}

export function computeStatsFromSegments(segments: TranscriptSegment[]): TranscriptStats {
  let words = 0;
  let chars = 0;
  let confSum = 0;
  let confCount = 0;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    words += countTokensFast(seg.text);
    chars += seg.text.length + (i > 0 ? 1 : 0);
    if (typeof seg.confidence === 'number' && seg.confidence > 0) {
      confSum += seg.confidence;
      confCount++;
    }
  }

  return { words, chars, confSum, confCount };
}

export function addSegmentStats(prev: TranscriptStats, seg: TranscriptSegment, hadPrevious: boolean): TranscriptStats {
  return {
    words: prev.words + countTokensFast(seg.text),
    chars: prev.chars + seg.text.length + (hadPrevious ? 1 : 0),
    confSum: prev.confSum + (typeof seg.confidence === 'number' && seg.confidence > 0 ? seg.confidence : 0),
    confCount: prev.confCount + (typeof seg.confidence === 'number' && seg.confidence > 0 ? 1 : 0),
  };
}
