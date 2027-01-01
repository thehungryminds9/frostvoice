'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  Download,
  History,
  Menu,
  Mic,
  Moon,
  Pause,
  Play,
  Save,
  Search,
  Settings,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  AudioRingBuffer,
  LRUCache,
  VocabTrie,
  addSegmentStats,
  buildKmpLps,
  computeStatsFromSegments,
  kmpFindAll,
  stripFillerTokens,
  type TranscriptStats,
} from '@/lib/dsa';
import {
  TinyAsrEngine,
  joinTinyAsrWords,
  resampleTo16k,
  type TinyAsrEvent,
  type TinyAsrPack,
} from '@/lib/tinyasr';
import type {
  AppSettings,
  SavedSession,
  SpeechRecognitionConstructor,
  SpeechRecognitionLike,
  TranscriptSegment,
} from '@/types/transcript';

const STORAGE_KEYS = {
  settings: 'frostvoice_settings_v4',
  sessions: 'frostvoice_sessions_v3',
  theme: 'frostvoice_theme_v3',
  viewMode: 'frostvoice_view_v3',
};

const LANGUAGES = [
  { value: 'en-IN', label: 'English (India)' },
  { value: 'en-US', label: 'English (United States)' },
  { value: 'en-GB', label: 'English (United Kingdom)' },
  { value: 'hi-IN', label: 'हिन्दी — Hindi' },
  { value: 'gu-IN', label: 'ગુજરાતી — Gujarati' },
  { value: 'mr-IN', label: 'मराठी — Marathi' },
  { value: 'ta-IN', label: 'தமிழ் — Tamil' },
  { value: 'te-IN', label: 'తెలుగు — Telugu' },
  { value: 'bn-IN', label: 'বাংলা — Bengali' },
  { value: 'es-ES', label: 'Español — Spanish' },
  { value: 'fr-FR', label: 'Français — French' },
  { value: 'de-DE', label: 'Deutsch — German' },
  { value: 'pt-BR', label: 'Português — Portuguese' },
  { value: 'it-IT', label: 'Italiano — Italian' },
  { value: 'ja-JP', label: '日本語 — Japanese' },
  { value: 'ko-KR', label: '한국어 — Korean' },
  { value: 'zh-CN', label: '中文 — Chinese (Simplified)' },
  { value: 'ar-SA', label: 'العربية — Arabic' },
];

const DEFAULT_SETTINGS: AppSettings = {
  provider: 'tinyasr',
  groqApiKey: '',
  apiKey: '',
  whisperModel: 'whisper-large-v3-turbo',
  vocabRaw: 'vignesh farmer => Vignesh Parmar\nfrost voice => FrostVoice',
};

const EMPTY_STATS: TranscriptStats = { words: 0, chars: 0, confSum: 0, confCount: 0 };

function formatHMS(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = String(Math.floor(s / 3600)).padStart(2, '0');
  const mins = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const secs = String(s % 60).padStart(2, '0');
  return `${hrs}:${mins}:${secs}`;
}

function formatSrtTime(totalSeconds: number): string {
  const msTotal = Math.max(0, Math.round(totalSeconds * 1000));
  const h = String(Math.floor(msTotal / 3600000)).padStart(2, '0');
  const m = String(Math.floor((msTotal % 3600000) / 60000)).padStart(2, '0');
  const s = String(Math.floor((msTotal % 60000) / 1000)).padStart(2, '0');
  const ms = String(msTotal % 1000).padStart(3, '0');
  return `${h}:${m}:${s},${ms}`;
}

/** O(N + M) KMP-based highlighter (zero dynamic regex / backtracking). */
function renderHighlightedKmp(text: string, query: string, lps: number[]): React.ReactNode {
  const qLen = query.length;
  if (qLen === 0) return text;
  const indices = kmpFindAll(text, query, lps);
  if (indices.length === 0) return text;

  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < indices.length; i++) {
    const start = indices[i];
    if (start > cursor) nodes.push(text.slice(cursor, start));
    nodes.push(<mark key={start}>{text.slice(start, start + qLen)}</mark>);
    cursor = start + qLen;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

export default function FrostVoiceStudio() {
  // Default: Professional Porcelain Light theme + Continuous Single Paragraph view
  const [theme, setTheme] = useState<'pearl' | 'midnight'>('pearl');
  const [viewMode, setViewMode] = useState<'paragraph' | 'lines'>('paragraph');
  const [mode, setMode] = useState<'mic' | 'file'>('mic');
  const [speechSupported, setSpeechSupported] = useState(true);
  const [statusKind, setStatusKind] = useState<'' | 'listening' | 'paused' | 'processing' | 'error'>('');
  const [statusLabel, setStatusLabel] = useState('Ready');
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Recording & Transcript
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [micLevelLabel, setMicLevelLabel] = useState('Standby');
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [stats, setStats] = useState<TranscriptStats>(EMPTY_STATS);
  const [interimText, setInterimText] = useState('');

  // Options
  const [language, setLanguage] = useState('en-IN');
  const [autoPunct, setAutoPunct] = useState(true);
  const [stripFillers, setStripFillers] = useState(false);
  const [showTimestamps, setShowTimestamps] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');

  // File Upload
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isTranscribingFile, setIsTranscribingFile] = useState(false);

  // Menus & Modals
  const [exportOpen, setExportOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [draftSettings, setDraftSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [sessions, setSessions] = useState<SavedSession[]>([]);
  const [tinyAsrPacks, setTinyAsrPacks] = useState<TinyAsrPack[]>([]);
  const [tinyAsrLoading, setTinyAsrLoading] = useState(false);
  const [tinyAsrProgress, setTinyAsrProgress] = useState<number | null>(null);
  const [tinyAsrStatus, setTinyAsrStatus] = useState<string>('');

  // Refs & DSA structures
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const shouldKeepListeningRef = useRef(false);
  const isPausedRef = useRef(false);
  const isRecordingRef = useRef(false);
  const elapsedMsRef = useRef(0);
  const startedAtMsRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const waveRafRef = useRef<number | null>(null);
  const ringBufferRef = useRef<AudioRingBuffer>(new AudioRingBuffer(10));
  const refineCacheRef = useRef<LRUCache<string, string>>(new LRUCache<string, string>(160));
  const segmentsRef = useRef<TranscriptSegment[]>([]);
  const lastFinalKeyRef = useRef<string>('');
  const interimTextRef = useRef<string>('');
  const isMobileRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordStreamRef = useRef<MediaStream | null>(null);
  const activeChunksRef = useRef<Blob[]>([]);
  const chunkSeqRef = useRef(0);
  const nextCommitSeqRef = useRef(0);
  const completedChunksRef = useRef<Map<number, string>>(new Map());
  const tinyAsrEngineRef = useRef<TinyAsrEngine | null>(null);
  const tinyAsrCtxRef = useRef<AudioContext | null>(null);
  const tinyAsrProcRef = useRef<ScriptProcessorNode | null>(null);
  const tinyAsrStreamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    const ua = navigator.userAgent || '';
    isMobileRef.current = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  }, []);

  const vocabTrie = useMemo(() => {
    refineCacheRef.current.clear();
    return new VocabTrie(settings.vocabRaw);
  }, [settings.vocabRaw]);

  useEffect(() => {
    refineCacheRef.current.clear();
  }, [autoPunct, stripFillers]);

  const trimmedQuery = searchQuery.trim();
  const kmpLps = useMemo(() => buildKmpLps(trimmedQuery.toLowerCase()), [trimmedQuery]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 2400);
  }, []);

  useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);

  useEffect(() => {
    isRecordingRef.current = isRecording;
  }, [isRecording]);

  useEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    setSpeechSupported(Boolean(SpeechRec));

    try {
      const savedTheme = localStorage.getItem(STORAGE_KEYS.theme);
      if (savedTheme === 'pearl' || savedTheme === 'midnight') setTheme(savedTheme);

      const savedView = localStorage.getItem(STORAGE_KEYS.viewMode);
      if (savedView === 'paragraph' || savedView === 'lines') setViewMode(savedView);

      const savedSettings = JSON.parse(localStorage.getItem(STORAGE_KEYS.settings) || 'null');
      if (savedSettings) {
        const merged = { ...DEFAULT_SETTINGS, ...savedSettings };
        setSettings(merged);
        setDraftSettings(merged);
      }

      const savedSessions = JSON.parse(localStorage.getItem(STORAGE_KEYS.sessions) || '[]');
      if (Array.isArray(savedSessions)) setSessions(savedSessions);
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  // O(L) Trie + O(1) Set + O(1) LRU Cache text refinement (no forced line-break periods when continuous)
  const refineText = useCallback(
    (raw: string): string => {
      const normalized = raw.trim();
      if (!normalized) return '';

      const cached = refineCacheRef.current.get(normalized);
      if (cached !== undefined) return cached;

      let tokens = normalized.split(/\s+/);
      if (stripFillers) tokens = stripFillerTokens(tokens);
      tokens = vocabTrie.replace(tokens);

      let text = tokens.join(' ').trim();
      if (autoPunct && text.length > 0) {
        text = text.charAt(0).toUpperCase() + text.slice(1);
        if (!/[.!?।,;:]$/.test(text)) text += '.';
      }

      refineCacheRef.current.set(normalized, text);
      return text;
    },
    [autoPunct, stripFillers, vocabTrie]
  );

  const drawIdleWave = useCallback(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.42)';
    ctx.lineWidth = Math.max(2, dpr * 1.8);
    ctx.beginPath();
    ctx.moveTo(0, h * 0.56);
    for (let x = 0; x <= w; x += 8) {
      const y = h * 0.56 + Math.sin(x * 0.025) * (h * 0.045);
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }, []);

  useEffect(() => {
    if (!isRecording) drawIdleWave();
  }, [theme, isRecording, mode, drawIdleWave]);

  const startMobileAmbientWave = useCallback(() => {
    if (waveRafRef.current) cancelAnimationFrame(waveRafRef.current);
    setMicLevelLabel('Listening');
    let phase = 0;

    const draw = () => {
      const canvas = waveCanvasRef.current;
      if (!canvas || !isRecordingRef.current) return;
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(1, Math.floor(rect.width * dpr));
      const targetH = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.clearRect(0, 0, targetW, targetH);
      const barCount = 24;
      const gap = targetW * 0.018;
      const barW = (targetW - gap * (barCount - 1)) / barCount;
      ctx.fillStyle = '#2563eb';

      phase += isPausedRef.current ? 0.01 : 0.09;
      for (let i = 0; i < barCount; i++) {
        const amp = isPausedRef.current
          ? 0.08
          : 0.16 + 0.34 * Math.abs(Math.sin(phase + i * 0.45));
        const barH = amp * (targetH * 0.6);
        const x = i * (barW + gap);
        const y = targetH * 0.85 - barH;
        ctx.beginPath();
        ctx.roundRect(x, y, barW, barH, Math.min(barW / 2, 4));
        ctx.fill();
      }
      waveRafRef.current = requestAnimationFrame(draw);
    };
    draw();
  }, []);

  const startAudioVisualizer = useCallback(async () => {
    // Never open getUserMedia alongside SpeechRecognition on mobile (avoids exclusive mic lock)
    if (isMobileRef.current) {
      startMobileAmbientWave();
      return;
    }
    try {
      ringBufferRef.current.reset();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctxAudio = new AudioCtx();
      audioCtxRef.current = ctxAudio;
      const source = ctxAudio.createMediaStreamSource(stream);
      const analyser = ctxAudio.createAnalyser();
      analyser.fftSize = 128;
      source.connect(analyser);
      analyserRef.current = analyser;

      const data = new Uint8Array(analyser.frequencyBinCount);
      const draw = () => {
        const canvas = waveCanvasRef.current;
        const an = analyserRef.current;
        if (!canvas || !an) return;
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.getBoundingClientRect();
        const targetW = Math.max(1, Math.floor(rect.width * dpr));
        const targetH = Math.max(1, Math.floor(rect.height * dpr));
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        an.getByteFrequencyData(data);
        ctx.clearRect(0, 0, targetW, targetH);

        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const smoothed = ringBufferRef.current.push(sum / data.length);
        setMicLevelLabel(isPausedRef.current ? 'Paused' : smoothed > 18 ? 'Speaking' : 'Listening');

        const barCount = 30;
        const gap = targetW * 0.014;
        const barW = (targetW - gap * (barCount - 1)) / barCount;
        ctx.fillStyle = '#2563eb';

        for (let i = 0; i < barCount; i++) {
          const val = isPausedRef.current ? 6 : data[Math.floor((i / barCount) * data.length * 0.78)] || 6;
          const barH = Math.max(0.06, val / 255) * (targetH * 0.56);
          const x = i * (barW + gap);
          const y = targetH * 0.85 - barH;
          ctx.beginPath();
          ctx.roundRect(x, y, barW, barH, Math.min(barW / 2, 4));
          ctx.fill();
        }
        waveRafRef.current = requestAnimationFrame(draw);
      };
      draw();
    } catch {
      startMobileAmbientWave();
    }
  }, [startMobileAmbientWave]);

  const stopAudioVisualizer = useCallback(() => {
    if (waveRafRef.current) cancelAnimationFrame(waveRafRef.current);
    waveRafRef.current = null;
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
    audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
    analyserRef.current = null;
    drawIdleWave();
  }, [drawIdleWave]);

  const getCurrentElapsedSec = useCallback(() => {
    if (isRecordingRef.current && !isPausedRef.current && startedAtMsRef.current) {
      return (elapsedMsRef.current + (Date.now() - startedAtMsRef.current)) / 1000;
    }
    return elapsedMsRef.current / 1000;
  }, []);

  const startTimer = useCallback(() => {
    startedAtMsRef.current = Date.now();
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => setElapsedSec(getCurrentElapsedSec()), 500);
  }, [getCurrentElapsedSec]);

  const pauseTimer = useCallback(() => {
    if (startedAtMsRef.current) {
      elapsedMsRef.current += Date.now() - startedAtMsRef.current;
      startedAtMsRef.current = null;
    }
    if (timerRef.current) clearInterval(timerRef.current);
    setElapsedSec(elapsedMsRef.current / 1000);
  }, []);

  const appendSegment = useCallback((seg: TranscriptSegment) => {
    const hadPrevious = segmentsRef.current.length > 0;
    setSegments((prev) => [...prev, seg]);
    setStats((prev) => addSegmentStats(prev, seg, hadPrevious));
  }, []);

  // Flushes any uncommitted live interim words into the saved transcript so ZERO words are ever lost on mobile restarts
  const flushInterim = useCallback(() => {
    const pending = interimTextRef.current.trim();
    if (!pending) return;
    interimTextRef.current = '';
    setInterimText('');

    const key = pending.toLowerCase();
    if (key === lastFinalKeyRef.current) return;
    lastFinalKeyRef.current = key;

    const cleaned = refineText(pending);
    if (!cleaned) return;
    const nowSec = getCurrentElapsedSec();
    const prevSegs = segmentsRef.current;
    const prevEnd = prevSegs.length > 0 ? prevSegs[prevSegs.length - 1].endSec : 0;
    appendSegment({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      text: cleaned,
      startSec: Math.max(prevEnd, Math.max(0, nowSec - 2)),
      endSec: nowSec,
      confidence: null,
      alternatives: [cleaned],
    });
  }, [refineText, getCurrentElapsedSec, appendSegment]);

  // Ordered FIFO commit helper so fast parallel chunks never scramble sentence order
  const commitOrderedChunk = useCallback(
    (seq: number, text: string) => {
      completedChunksRef.current.set(seq, text);
      while (completedChunksRef.current.has(nextCommitSeqRef.current)) {
        const nextText = completedChunksRef.current.get(nextCommitSeqRef.current) || '';
        completedChunksRef.current.delete(nextCommitSeqRef.current);
        nextCommitSeqRef.current++;
        if (nextText) {
          const nowSec = getCurrentElapsedSec();
          const prevSegs = segmentsRef.current;
          const prevEnd = prevSegs.length > 0 ? prevSegs[prevSegs.length - 1].endSec : 0;
          appendSegment({
            id: `${Date.now()}_${seq}`,
            text: nextText,
            startSec: Math.max(prevEnd, Math.max(0, nowSec - 2.2)),
            endSec: nowSec,
            confidence: 0.97,
            alternatives: [nextText],
          });
        }
      }
    },
    [getCurrentElapsedSec, appendSegment]
  );

  // Upload a recorded live chunk to /api/transcribe (fast parallel upload + ordered FIFO commit)
  const transcribeLiveChunk = useCallback(
    async (blob: Blob, seq: number) => {
      if (blob.size < 1400) {
        commitOrderedChunk(seq, '');
        return;
      }
      setInterimText('Transcribing…');
      try {
        const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
        const formData = new FormData();
        formData.append('file', new File([blob], `c_${seq}.${ext}`, { type: blob.type || 'audio/webm' }));
        formData.append(
          'model',
          settings.provider === 'groq'
            ? settings.whisperModel.startsWith('whisper-large')
              ? settings.whisperModel
              : 'whisper-large-v3-turbo'
            : settings.whisperModel
        );
        formData.append('language', language.split('-')[0] || '');

        const headers: Record<string, string> = {
          'x-provider': settings.provider === 'groq' ? 'groq' : 'openai',
        };
        if (settings.groqApiKey.trim()) headers['x-groq-key'] = settings.groqApiKey.trim();
        if (settings.apiKey.trim()) headers['x-openai-key'] = settings.apiKey.trim();

        const res = await fetch('/api/transcribe', { method: 'POST', headers, body: formData });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          commitOrderedChunk(seq, '');
          if (res.status === 400) {
            showToast(data.error || 'Add your free Groq API key in Settings.');
            setSettingsOpen(true);
            stopRecordingRef.current?.();
          } else if (res.status === 429) {
            showToast('Groq rate limit reached — pausing briefly.');
          }
          return;
        }

        const text = refineText(String(data.text || ''));
        commitOrderedChunk(seq, text);
      } catch {
        commitOrderedChunk(seq, '');
      } finally {
        if (completedChunksRef.current.size === 0) {
          setInterimText('');
        }
      }
    },
    [
      settings.provider,
      settings.groqApiKey,
      settings.apiKey,
      settings.whisperModel,
      language,
      refineText,
      commitOrderedChunk,
      showToast,
    ]
  );

  const stopRecordingRef = useRef<(() => void) | null>(null);

  const stopCloudRecording = useCallback(() => {
    if (chunkTimerRef.current) {
      clearTimeout(chunkTimerRef.current);
      chunkTimerRef.current = null;
    }
    const mr = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (mr && mr.state !== 'inactive') {
      try {
        mr.stop();
      } catch {
        // Ignore
      }
    }
    recordStreamRef.current?.getTracks().forEach((t) => t.stop());
    recordStreamRef.current = null;
  }, []);

  // Records lightweight 2.2s standalone 24kbps speech chunks for ultra-fast mobile upload & low latency
  const startCloudChunkLoop = useCallback(async () => {
    try {
      if (!recordStreamRef.current) {
        recordStreamRef.current = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      }
    } catch {
      stopRecordingRef.current?.();
      setStatusKind('error');
      setStatusLabel('Mic Blocked');
      showToast('Microphone permission denied. Please allow mic access.');
      return;
    }

    chunkSeqRef.current = 0;
    nextCommitSeqRef.current = 0;
    completedChunksRef.current.clear();

    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : '';

    const runCycle = () => {
      if (!shouldKeepListeningRef.current || isPausedRef.current || !recordStreamRef.current) return;
      const mySeq = chunkSeqRef.current++;
      activeChunksRef.current = [];
      let mr: MediaRecorder;
      try {
        mr = mimeType
          ? new MediaRecorder(recordStreamRef.current, { mimeType, audioBitsPerSecond: 24000 })
          : new MediaRecorder(recordStreamRef.current);
      } catch {
        return;
      }
      mediaRecorderRef.current = mr;

      mr.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) activeChunksRef.current.push(e.data);
      };

      mr.onstop = () => {
        const blob = new Blob(activeChunksRef.current, { type: mr.mimeType || mimeType || 'audio/webm' });
        activeChunksRef.current = [];
        void transcribeLiveChunk(blob, mySeq);
      };

      mr.start();
      chunkTimerRef.current = setTimeout(() => {
        if (mr.state !== 'inactive') {
          try {
            mr.stop();
          } catch {
            // Ignore
          }
        }
        if (shouldKeepListeningRef.current && !isPausedRef.current) {
          runCycle();
        }
      }, 2200);
    };

    runCycle();
  }, [transcribeLiveChunk, showToast]);

  const stopTinyAsrMic = useCallback(() => {
    try {
      tinyAsrProcRef.current?.disconnect();
    } catch {
      // Ignore
    }
    tinyAsrProcRef.current = null;
    tinyAsrStreamRef.current?.getTracks().forEach((t) => t.stop());
    tinyAsrStreamRef.current = null;
    tinyAsrCtxRef.current?.close().catch(() => {});
    tinyAsrCtxRef.current = null;
    tinyAsrEngineRef.current?.stopSession();
  }, []);

  const handleTinyAsrEvents = useCallback(
    (events: TinyAsrEvent[]) => {
      for (const ev of events) {
        if (ev.type === 'commit') {
          const text = joinTinyAsrWords(ev.words);
          if (text) {
            const nowSec = getCurrentElapsedSec();
            const prevSegs = segmentsRef.current;
            const prevEnd = prevSegs.length > 0 ? prevSegs[prevSegs.length - 1].endSec : 0;
            appendSegment({
              id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              text,
              startSec: Math.max(prevEnd, Math.max(0, nowSec - 2)),
              endSec: nowSec,
              confidence: 0.96,
              alternatives: [text],
            });
          }
          setInterimText('');
        } else if (ev.type === 'partial') {
          const openText = joinTinyAsrWords(ev.open);
          const tailText = joinTinyAsrWords(ev.tail);
          const combined = [openText, tailText].filter(Boolean).join(' ').trim();
          setInterimText(combined);
        } else if (ev.type === 'replace') {
          const fullText = joinTinyAsrWords(ev.words);
          if (fullText) {
            const nowSec = getCurrentElapsedSec();
            const next: TranscriptSegment[] = [
              {
                id: `${Date.now()}_rep`,
                text: fullText,
                startSec: 0,
                endSec: nowSec,
                confidence: 0.97,
                alternatives: [fullText],
              },
            ];
            setSegments(next);
            setStats(computeStatsFromSegments(next));
          }
          setInterimText('');
        }
      }
    },
    [appendSegment, getCurrentElapsedSec]
  );

  const ensureTinyAsrEngine = useCallback(async () => {
    let packs = tinyAsrPacks;
    if (packs.length === 0) {
      setTinyAsrStatus('Fetching language pack catalog…');
      const res = await fetch('/api/tinyasr-models');
      const data = await res.json();
      if (!res.ok || !Array.isArray(data.packs)) {
        throw new Error(data?.error || 'Could not load TinyASR catalog');
      }
      packs = data.packs as TinyAsrPack[];
      setTinyAsrPacks(packs);
    }

    const baseLang = language.split('-')[0].toLowerCase();
    const pack =
      packs.find((p) => p.languages.some((l) => l.split('-')[0].toLowerCase() === baseLang)) ||
      packs.find((p) => p.languages.includes('en'));
    if (!pack) throw new Error(`No TinyASR pack found for "${language}"`);

    const resolvedLang =
      pack.languages.find((l) => l.split('-')[0].toLowerCase() === baseLang) || pack.languages[0];

    if (!tinyAsrEngineRef.current) {
      tinyAsrEngineRef.current = new TinyAsrEngine({
        onEvents: handleTinyAsrEvents,
        onError: (msg) => {
          setStatusKind('error');
          setStatusLabel('Error');
          setTinyAsrProgress(null);
          setTinyAsrStatus('');
          showToast(msg);
        },
        onStatus: (msg) => {
          setTinyAsrStatus(msg);
          setStatusLabel(msg.length > 18 ? 'Loading…' : msg);
        },
        onProgress: (pct) => setTinyAsrProgress(pct),
        onFileDone: () => {
          setIsTranscribingFile(false);
          setStatusKind('');
          setStatusLabel('Ready');
          setTinyAsrStatus('');
          showToast('Offline TinyASR transcription complete');
        },
      });
    }

    await tinyAsrEngineRef.current.ensureReady(pack);
    setTinyAsrStatus('');
    return { engine: tinyAsrEngineRef.current, pack, resolvedLang };
  }, [tinyAsrPacks, language, handleTinyAsrEvents, showToast]);

  const stopRecording = useCallback(() => {
    shouldKeepListeningRef.current = false;
    isRecordingRef.current = false;
    isPausedRef.current = false;
    flushInterim();
    stopCloudRecording();
    stopTinyAsrMic();
    setIsRecording(false);
    setIsPaused(false);
    lastFinalKeyRef.current = '';
    setTinyAsrProgress(null);
    setTinyAsrStatus('');
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    pauseTimer();

    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onend = null;
      rec.onerror = null;
      rec.onresult = null;
      try {
        rec.stop();
      } catch {
        // Ignore
      }
    }

    stopAudioVisualizer();
    interimTextRef.current = '';
    setInterimText('');
    setMicLevelLabel('Standby');
    setStatusKind('');
    setStatusLabel('Ready');
  }, [flushInterim, stopCloudRecording, stopTinyAsrMic, pauseTimer, stopAudioVisualizer]);

  useEffect(() => {
    stopRecordingRef.current = stopRecording;
  }, [stopRecording]);

  // Stable SpeechRecognition factory — flushes interim words on every cycle so Android Chrome never drops speech
  const launchRecognition = useCallback(
    (langOverride?: string) => {
      const Ctor: SpeechRecognitionConstructor | undefined =
        window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!Ctor) return;

      if (recognitionRef.current) {
        recognitionRef.current.onend = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.onresult = null;
        try {
          recognitionRef.current.stop();
        } catch {
          // Ignore
        }
      }

      const rec = new Ctor();
      rec.lang = langOverride || language;
      // On mobile Chrome/Safari, continuous=false + flushInterim + fast restart is dramatically faster & more reliable
      rec.continuous = !isMobileRef.current;
      rec.interimResults = true;
      rec.maxAlternatives = 2;

      rec.onresult = (event) => {
        if (!shouldKeepListeningRef.current || isPausedRef.current) return;
        let interim = '';

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const primary = result[0];
          if (!primary) continue;

          if (result.isFinal) {
            const rawFinal = primary.transcript.trim();
            if (!rawFinal) continue;
            const key = rawFinal.toLowerCase();
            if (key === lastFinalKeyRef.current) continue;
            lastFinalKeyRef.current = key;
            interimTextRef.current = '';

            const alts = Array.from({ length: result.length }, (_, idx) => result[idx]?.transcript.trim() || '').filter(
              Boolean
            );
            const cleaned = refineText(rawFinal);
            if (cleaned) {
              const nowSec = getCurrentElapsedSec();
              const prevSegs = segmentsRef.current;
              const prevEnd = prevSegs.length > 0 ? prevSegs[prevSegs.length - 1].endSec : 0;
              appendSegment({
                id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                text: cleaned,
                startSec: Math.max(prevEnd, Math.max(0, nowSec - 2.5)),
                endSec: nowSec,
                confidence: typeof primary.confidence === 'number' ? primary.confidence : null,
                alternatives: alts,
              });
            }
          } else {
            interim += (interim ? ' ' : '') + primary.transcript.trim();
          }
        }
        interimTextRef.current = interim.trim();
        setInterimText(interim.trim());
      };

      rec.onerror = (event) => {
        if (event.error === 'no-speech' || event.error === 'aborted') return;
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          stopRecording();
          setStatusKind('error');
          setStatusLabel('Mic Blocked');
          showToast('Microphone permission denied. Please allow mic access.');
          return;
        }
        if (event.error === 'audio-capture') {
          stopRecording();
          setStatusKind('error');
          setStatusLabel('No Mic');
          showToast('No microphone detected on this device.');
          return;
        }
      };

      rec.onend = () => {
        // CRITICAL: save any pending interim words BEFORE restarting so Android Chrome never drops speech!
        flushInterim();
        if (!shouldKeepListeningRef.current || isPausedRef.current) return;
        if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
        restartTimerRef.current = setTimeout(() => {
          if (!shouldKeepListeningRef.current || isPausedRef.current) return;
          lastFinalKeyRef.current = '';
          launchRecognition(langOverride || language);
        }, isMobileRef.current ? 120 : 220);
      };

      recognitionRef.current = rec;
      try {
        rec.start();
      } catch {
        // If browser is still releasing the previous mic handle, retry cleanly so recording never silently dies
        if (shouldKeepListeningRef.current && !isPausedRef.current) {
          if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
          restartTimerRef.current = setTimeout(() => {
            if (shouldKeepListeningRef.current && !isPausedRef.current) {
              try {
                rec.start();
              } catch {
                // Retry once more with a fresh instance
                launchRecognition(langOverride || language);
              }
            }
          }, 300);
        }
      }
    },
    [language, refineText, getCurrentElapsedSec, appendSegment, flushInterim, stopRecording, showToast]
  );

  // Fetch live Telegram TinyASR language packs from Hugging Face via our cached API route
  useEffect(() => {
    if (!settingsOpen && settings.provider !== 'tinyasr') return;
    if (tinyAsrPacks.length > 0 || tinyAsrLoading) return;
    setTinyAsrLoading(true);
    fetch('/api/tinyasr-models')
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data.packs)) setTinyAsrPacks(data.packs);
      })
      .catch(() => {
        // Ignore network error silently
      })
      .finally(() => setTinyAsrLoading(false));
  }, [settingsOpen, settings.provider, tinyAsrPacks.length, tinyAsrLoading]);

  const activeTinyAsrPack = useMemo(() => {
    const base = language.split('-')[0].toLowerCase();
    return tinyAsrPacks.find((p) => p.languages.some((l) => l.split('-')[0].toLowerCase() === base)) || null;
  }, [tinyAsrPacks, language]);

  const startTinyAsrLive = useCallback(async () => {
    try {
      setStatusKind('processing');
      setStatusLabel('Loading Model');
      const { engine, pack, resolvedLang } = await ensureTinyAsrEngine();
      if (!shouldKeepListeningRef.current) return;

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      tinyAsrStreamRef.current = stream;

      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      tinyAsrCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      tinyAsrProcRef.current = processor;

      engine.startSession(pack, resolvedLang);
      setStatusKind('listening');
      setStatusLabel('TinyASR Live');

      processor.onaudioprocess = (e) => {
        if (!shouldKeepListeningRef.current || isPausedRef.current) return;
        const input = e.inputBuffer.getChannelData(0);
        const pcm16k = resampleTo16k(input, ctx.sampleRate);
        engine.pushAudio(pcm16k);
      };

      source.connect(processor);
      processor.connect(ctx.destination);
    } catch (err) {
      stopRecordingRef.current?.();
      setStatusKind('error');
      setStatusLabel('Error');
      showToast(err instanceof Error ? err.message : 'Failed to start TinyASR');
    }
  }, [ensureTinyAsrEngine, showToast]);

  const startRecording = useCallback(() => {
    if (settings.provider === 'tinyasr') {
      shouldKeepListeningRef.current = true;
      isRecordingRef.current = true;
      isPausedRef.current = false;
      setIsRecording(true);
      setIsPaused(false);
      startTimer();
      startMobileAmbientWave();
      void startTinyAsrLive();
      return;
    }

    const useCloudLive = settings.provider === 'groq' || settings.provider === 'openai';

    if (!useCloudLive && !speechSupported) {
      showToast('Use Chrome/Edge/Safari, or enable free Groq Whisper in Settings.');
      return;
    }

    if (useCloudLive && settings.provider === 'groq' && !settings.groqApiKey.trim()) {
      // Allow server-side GROQ_API_KEY env var to handle it; API route returns clear error if missing
    }

    shouldKeepListeningRef.current = true;
    isRecordingRef.current = true;
    isPausedRef.current = false;
    setIsRecording(true);
    setIsPaused(false);
    setStatusKind('listening');
    setStatusLabel(useCloudLive ? (settings.provider === 'groq' ? 'Groq Live' : 'Whisper Live') : 'Recording');
    lastFinalKeyRef.current = '';

    startTimer();
    if (useCloudLive) {
      startMobileAmbientWave();
      void startCloudChunkLoop();
    } else {
      launchRecognition();
      startAudioVisualizer();
    }
  }, [
    settings.provider,
    settings.groqApiKey,
    speechSupported,
    startTimer,
    startMobileAmbientWave,
    startTinyAsrLive,
    startCloudChunkLoop,
    launchRecognition,
    startAudioVisualizer,
    showToast,
  ]);

  const togglePause = useCallback(() => {
    if (!isRecording) return;
    const useCloudLive = settings.provider === 'groq' || settings.provider === 'openai';
    const nextPaused = !isPaused;
    setIsPaused(nextPaused);
    isPausedRef.current = nextPaused;

    if (settings.provider === 'tinyasr') {
      if (nextPaused) {
        pauseTimer();
        setStatusKind('paused');
        setStatusLabel('Paused');
      } else {
        startTimer();
        setStatusKind('listening');
        setStatusLabel('TinyASR Live');
      }
      return;
    }

    if (nextPaused) {
      if (restartTimerRef.current) {
        clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      flushInterim();
      if (useCloudLive) stopCloudRecording();
      pauseTimer();
      setInterimText('');
      setStatusKind('paused');
      setStatusLabel('Paused');
      if (recognitionRef.current) {
        recognitionRef.current.onend = null;
        try {
          recognitionRef.current.stop();
        } catch {
          // Ignore
        }
      }
    } else {
      startTimer();
      setStatusKind('listening');
      setStatusLabel(useCloudLive ? (settings.provider === 'groq' ? 'Groq Live' : 'Whisper Live') : 'Recording');
      if (useCloudLive) void startCloudChunkLoop();
      else launchRecognition();
    }
  }, [isRecording, isPaused, settings.provider, flushInterim, stopCloudRecording, pauseTimer, startTimer, startCloudChunkLoop, launchRecognition]);

  useEffect(() => {
    if (autoScroll && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [segments, interimText, autoScroll]);

  useEffect(() => {
    return () => {
      shouldKeepListeningRef.current = false;
      if (timerRef.current) clearInterval(timerRef.current);
      if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
      if (waveRafRef.current) cancelAnimationFrame(waveRafRef.current);
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      audioCtxRef.current?.close().catch(() => {});
      if (recognitionRef.current) {
        recognitionRef.current.onend = null;
        try {
          recognitionRef.current.stop();
        } catch {
          // Ignore
        }
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const active = document.activeElement as HTMLElement | null;
      if (!active) return;
      const tag = active.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable) return;
      if (mode === 'mic' && !settingsOpen && !historyOpen) {
        e.preventDefault();
        if (isRecordingRef.current) stopRecording();
        else startRecording();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [mode, settingsOpen, historyOpen, startRecording, stopRecording]);

  useEffect(() => {
    if (!exportOpen) return;
    const onClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.export-menu-wrap')) setExportOpen(false);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [exportOpen]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.mobile-menu-wrap')) setMobileMenuOpen(false);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [mobileMenuOpen]);

  // Continuous paragraph text (one smooth paragraph!)
  const continuousText = useMemo(() => segments.map((s) => s.text).join(' '), [segments]);

  const wpm = useMemo(() => {
    const mins = elapsedSec / 60;
    return mins > 0.08 && stats.words > 0 ? Math.round(stats.words / mins) : 0;
  }, [elapsedSec, stats.words]);

  const avgConfidence = useMemo(
    () => (stats.confCount > 0 ? `${Math.round((stats.confSum / stats.confCount) * 100)}%` : '—'),
    [stats.confSum, stats.confCount]
  );

  const searchMeta = useMemo(() => {
    if (!trimmedQuery) return { count: 0, matchedIds: null as Set<string> | null };
    let total = 0;
    const matchedIds = new Set<string>();
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const hits = kmpFindAll(seg.text, trimmedQuery, kmpLps);
      if (hits.length > 0) {
        matchedIds.add(seg.id);
        total += hits.length;
      }
    }
    return { count: total, matchedIds };
  }, [segments, trimmedQuery, kmpLps]);

  const replaceSegments = useCallback((next: TranscriptSegment[]) => {
    setSegments(next);
    setStats(computeStatsFromSegments(next));
  }, []);

  const handleSelectFile = (file: File | null | undefined) => {
    if (!file) return;
    setSelectedFile(file);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(URL.createObjectURL(file));
  };

  const handleTranscribeFile = async () => {
    if (!selectedFile) return;
    setIsTranscribingFile(true);
    setStatusKind('processing');
    setStatusLabel('Transcribing');

    if (settings.provider === 'tinyasr') {
      try {
        const { engine, pack, resolvedLang } = await ensureTinyAsrEngine();
        const arrayBuf = await selectedFile.arrayBuffer();
        const AudioCtx =
          window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        const decoded = await ctx.decodeAudioData(arrayBuf);
        const mono = decoded.getChannelData(0);
        const pcm16k = resampleTo16k(mono, decoded.sampleRate);
        ctx.close().catch(() => {});
        replaceSegments([]);
        engine.transcribeFile(pack, resolvedLang, pcm16k);
      } catch (err) {
        setIsTranscribingFile(false);
        setStatusKind('error');
        setStatusLabel('Failed');
        showToast(err instanceof Error ? err.message : 'TinyASR file error');
      }
      return;
    }

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('model', settings.whisperModel);
      formData.append('language', language.split('-')[0] || '');

      const headers: Record<string, string> = {};
      if (settings.provider === 'groq' || settings.groqApiKey.trim()) {
        headers['x-provider'] = 'groq';
      } else if (settings.provider === 'openai' || settings.apiKey.trim()) {
        headers['x-provider'] = 'openai';
      }
      if (settings.groqApiKey.trim()) headers['x-groq-key'] = settings.groqApiKey.trim();
      if (settings.apiKey.trim()) headers['x-openai-key'] = settings.apiKey.trim();

      const res = await fetch('/api/transcribe', { method: 'POST', headers, body: formData });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 400 && String(data.error).includes('API key')) setSettingsOpen(true);
        throw new Error(data.error || `HTTP ${res.status}`);
      }

      if (Array.isArray(data.segments) && data.segments.length > 0) {
        const mapped: TranscriptSegment[] = data.segments
          .map((seg: { text?: string; start?: number; end?: number }) => {
            const text = refineText(seg.text || '');
            if (!text) return null;
            return {
              id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              text,
              startSec: seg.start || 0,
              endSec: seg.end || seg.start || 0,
              confidence: 0.98,
              alternatives: [text],
            };
          })
          .filter(Boolean) as TranscriptSegment[];
        replaceSegments(mapped);
      } else if (data.text) {
        const text = refineText(data.text);
        replaceSegments([
          {
            id: `${Date.now()}_file`,
            text,
            startSec: 0,
            endSec: audioRef.current?.duration || 0,
            confidence: 0.98,
            alternatives: [text],
          },
        ]);
      }

      setStatusKind('');
      setStatusLabel('Ready');
      showToast('Audio file transcribed');
    } catch (err) {
      setStatusKind('error');
      setStatusLabel('Failed');
      showToast(err instanceof Error ? err.message : 'Transcription failed');
    } finally {
      setIsTranscribingFile(false);
    }
  };

  const downloadFile = (content: string, filename: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 1500);
  };

  const handleExport = (format: 'txt' | 'srt' | 'vtt' | 'json') => {
    if (segments.length === 0) return showToast('Nothing to export yet');
    const stamp = new Date().toISOString().slice(0, 10);

    if (format === 'txt') {
      const content =
        viewMode === 'paragraph'
          ? continuousText
          : segments.map((s) => (showTimestamps ? `[${formatHMS(s.startSec)}] ${s.text}` : s.text)).join('\n\n');
      downloadFile(content, `frostvoice-transcript-${stamp}.txt`, 'text/plain;charset=utf-8');
    } else if (format === 'srt') {
      const content = segments
        .map(
          (s, i) =>
            `${i + 1}\n${formatSrtTime(s.startSec)} --> ${formatSrtTime(Math.max(s.endSec, s.startSec + 1.5))}\n${s.text}`
        )
        .join('\n\n');
      downloadFile(content, `frostvoice-subtitles-${stamp}.srt`, 'text/plain;charset=utf-8');
    } else if (format === 'vtt') {
      const body = segments
        .map(
          (s) =>
            `${formatSrtTime(s.startSec).replace(',', '.')} --> ${formatSrtTime(Math.max(s.endSec, s.startSec + 1.5)).replace(',', '.')}\n${s.text}`
        )
        .join('\n\n');
      downloadFile(`WEBVTT\n\n${body}`, `frostvoice-subtitles-${stamp}.vtt`, 'text/vtt;charset=utf-8');
    } else if (format === 'json') {
      downloadFile(
        JSON.stringify(
          {
            app: 'FrostVoice',
            developer: 'Vignesh Parmar',
            language,
            exportedAt: new Date().toISOString(),
            wordCount: stats.words,
            transcript: continuousText,
            segments,
          },
          null,
          2
        ),
        `frostvoice-transcript-${stamp}.json`,
        'application/json'
      );
    }

    setExportOpen(false);
    showToast(`Exported .${format}`);
  };

  const handleSaveSession = () => {
    if (segments.length === 0) return;
    const entry: SavedSession = {
      id: Date.now(),
      title: continuousText.slice(0, 48) + (continuousText.length > 48 ? '…' : ''),
      createdAt: new Date().toISOString(),
      language,
      wordCount: stats.words,
      segments,
    };
    const next = [entry, ...sessions].slice(0, 30);
    setSessions(next);
    try {
      localStorage.setItem(STORAGE_KEYS.sessions, JSON.stringify(next));
    } catch {
      return showToast('Storage full — delete old sessions first');
    }
    showToast('Session saved');
  };

  const handleSaveSettings = () => {
    setSettings(draftSettings);
    try {
      localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(draftSettings));
    } catch {
      // Ignore
    }
    setSettingsOpen(false);
    showToast('Settings saved');
  };

  const handleLanguageChange = (nextLang: string) => {
    setLanguage(nextLang);
    if (isRecording && !isPaused) {
      launchRecognition(nextLang);
      const label = LANGUAGES.find((l) => l.value === nextLang)?.label || nextLang;
      showToast(`Language: ${label}`);
    }
  };

  const toggleTheme = () => {
    const next = theme === 'pearl' ? 'midnight' : 'pearl';
    setTheme(next);
    try {
      localStorage.setItem(STORAGE_KEYS.theme, next);
    } catch {
      // Ignore
    }
  };

  const toggleViewMode = (next: 'paragraph' | 'lines') => {
    setViewMode(next);
    try {
      localStorage.setItem(STORAGE_KEYS.viewMode, next);
    } catch {
      // Ignore
    }
  };

  return (
    <div className="app-shell">
      {/* Header */}
      <header className="app-header card">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="22" height="22" fill="none" xmlns="http://www.w3.org/2000/svg">
              <rect x="6" y="13" width="3" height="6" rx="1.5" fill="currentColor" opacity="0.72" />
              <rect x="11" y="8" width="3" height="16" rx="1.5" fill="currentColor" opacity="0.92" />
              <rect x="16" y="5" width="3" height="22" rx="1.5" fill="currentColor" />
              <rect x="21" y="10" width="3" height="12" rx="1.5" fill="currentColor" opacity="0.86" />
              <rect x="26" y="13.5" width="2.5" height="5" rx="1.25" fill="currentColor" opacity="0.65" />
            </svg>
          </div>
          <div className="brand-text">
            <h1>FrostVoice</h1>
            <span className="brand-sub">Real-Time Transcript</span>
          </div>
        </div>

        <div className="header-actions">
          <div className={`status-pill ${statusKind}`} role="status" aria-live="polite">
            <span className="status-dot" />
            <span>{statusLabel}</span>
          </div>

          <div className="desktop-header-icons">
            <button className="icon-btn" onClick={toggleTheme} title="Switch theme" aria-label="Switch theme">
              {theme === 'pearl' ? <Moon size={17} /> : <Sun size={17} />}
            </button>
            <button
              className="icon-btn"
              onClick={() => setHistoryOpen(true)}
              title="Saved Sessions"
              aria-label="Open saved sessions"
            >
              <History size={17} />
            </button>
            <button
              className="icon-btn"
              onClick={() => {
                setDraftSettings(settings);
                setSettingsOpen(true);
              }}
              title="Settings"
              aria-label="Open settings"
            >
              <Settings size={17} />
            </button>
          </div>

          <div className="mobile-menu-wrap">
            <button
              className="icon-btn"
              aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((v) => !v)}
            >
              {mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
            </button>

            {mobileMenuOpen && (
              <div className="mobile-dropdown" role="menu">
                <button
                  role="menuitem"
                  onClick={() => {
                    toggleTheme();
                    setMobileMenuOpen(false);
                  }}
                >
                  {theme === 'pearl' ? <Moon size={16} /> : <Sun size={16} />}
                  <span>{theme === 'pearl' ? 'Dark Mode' : 'Light Mode'}</span>
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    setHistoryOpen(true);
                    setMobileMenuOpen(false);
                  }}
                >
                  <History size={16} />
                  <span>Saved Sessions</span>
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    setDraftSettings(settings);
                    setSettingsOpen(true);
                    setMobileMenuOpen(false);
                  }}
                >
                  <Settings size={16} />
                  <span>Settings &amp; Vocabulary</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {!speechSupported && (
        <div className="notice-banner card" role="alert">
          <AlertTriangle size={20} className="notice-icon" />
          <div>
            <strong>Live browser transcription is unavailable here.</strong> Use <strong>Chrome</strong>,{' '}
            <strong>Edge</strong>, or <strong>Safari</strong>, or switch to <strong>Audio File</strong> mode.
          </div>
        </div>
      )}

      <main className="workspace">
        {/* Left Control Deck */}
        <section className="control-deck card" aria-label="Recording Controls">
          <div className="deck-header">
            <span className="eyebrow">Input</span>
            <div className="segmented" role="tablist" aria-label="Input Source">
              <button
                role="tab"
                aria-selected={mode === 'mic'}
                className={`seg-tab ${mode === 'mic' ? 'active' : ''}`}
                onClick={() => setMode('mic')}
              >
                Live Mic
              </button>
              <button
                role="tab"
                aria-selected={mode === 'file'}
                className={`seg-tab ${mode === 'file' ? 'active' : ''}`}
                onClick={() => setMode('file')}
              >
                Audio File
              </button>
            </div>
          </div>

          {mode === 'mic' ? (
            <div className="input-panel">
              <div className="visualizer-frame inset">
                <canvas ref={waveCanvasRef} className="wave-canvas" />
                <div className="viz-overlay">
                  <span className="timer">{formatHMS(elapsedSec)}</span>
                  <span className="mic-level-label">{micLevelLabel}</span>
                </div>
              </div>

              <div className="record-core">
                <button
                  className={`record-orb ${isRecording ? 'recording' : ''}`}
                  onClick={() => (isRecording ? stopRecording() : startRecording())}
                  aria-label={isRecording ? 'Stop recording' : 'Start recording'}
                >
                  <span className="orb-ring" />
                  <span className="orb-surface">
                    {isRecording ? <Square size={24} fill="currentColor" /> : <Mic size={28} />}
                  </span>
                </button>
                <div className="record-caption">
                  <strong>
                    {isRecording
                      ? isPaused
                        ? 'Paused — Tap to Stop'
                        : 'Recording — Tap to Stop'
                      : 'Tap to Start Recording'}
                  </strong>
                  <span>
                    Shortcut: <kbd>Space</kbd>
                  </span>
                </div>
              </div>

              <div className="quick-controls">
                <button className="btn" disabled={!isRecording} onClick={togglePause}>
                  {isPaused ? <Play size={15} /> : <Pause size={15} />}
                  <span>{isPaused ? 'Resume' : 'Pause'}</span>
                </button>
                <button className="btn" disabled={segments.length === 0} onClick={handleSaveSession}>
                  <Save size={15} />
                  <span>Save</span>
                </button>
              </div>

              {(tinyAsrStatus || tinyAsrProgress !== null) && (
                <div className="inset" style={{ padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                    <span>{tinyAsrStatus || 'Working…'}</span>
                    {tinyAsrProgress !== null && <strong>{tinyAsrProgress}%</strong>}
                  </div>
                  {tinyAsrProgress !== null && (
                    <div style={{ height: '5px', borderRadius: '99px', background: 'var(--border)', overflow: 'hidden' }}>
                      <div
                        style={{
                          height: '100%',
                          width: `${tinyAsrProgress}%`,
                          background: 'var(--accent)',
                          transition: 'width 0.15s ease',
                        }}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="input-panel">
              <div
                className={`dropzone ${isDragging ? 'dragover' : ''}`}
                tabIndex={0}
                role="button"
                aria-label="Upload audio file"
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  handleSelectFile(e.dataTransfer.files[0]);
                }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="audio/*,video/webm,video/mp4"
                  hidden
                  onChange={(e) => handleSelectFile(e.target.files?.[0])}
                />
                <div className="dropzone-icon">
                  <Upload size={20} />
                </div>
                <strong>Drop an audio file here</strong>
                <span>MP3, WAV, M4A, OGG, or WebM</span>
                {selectedFile && (
                  <span className="file-name">
                    {selectedFile.name} ({(selectedFile.size / 1048576).toFixed(2)} MB)
                  </span>
                )}
              </div>

              {audioUrl && <audio ref={audioRef} src={audioUrl} controls className="glass-audio" />}

              <button
                className="btn primary full-width"
                disabled={!selectedFile || isTranscribingFile}
                onClick={handleTranscribeFile}
              >
                <Sparkles size={15} />
                <span>
                  {isTranscribingFile
                    ? 'Transcribing…'
                    : settings.provider === 'tinyasr'
                      ? 'Transcribe Offline (TinyASR)'
                      : settings.provider === 'groq'
                        ? 'Transcribe via Groq Whisper'
                        : 'Transcribe via Whisper API'}
                </span>
              </button>

              <p className="panel-note">
                {settings.provider === 'tinyasr' ? (
                  <>
                    Runs <strong>100% locally offline</strong> using Telegram TinyASR WebAssembly — no API key needed.
                  </>
                ) : (
                  <>
                    Add <code>GROQ_API_KEY</code> or <code>OPENAI_API_KEY</code> in Settings.
                  </>
                )}
              </p>
            </div>
          )}

          <div className="settings-stack">
            <div className="field-group">
              <label htmlFor="langSelect">Language</label>
              <div className="select-wrap inset">
                <select id="langSelect" value={language} onChange={(e) => handleLanguageChange(e.target.value)}>
                  {LANGUAGES.map((l) => (
                    <option key={l.value} value={l.value}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="toggles-grid">
              <label className="toggle-chip">
                <input type="checkbox" checked={autoPunct} onChange={(e) => setAutoPunct(e.target.checked)} />
                <span className="chip-track" />
                <span className="chip-label">Auto Punct.</span>
              </label>
              <label className="toggle-chip">
                <input type="checkbox" checked={stripFillers} onChange={(e) => setStripFillers(e.target.checked)} />
                <span className="chip-track" />
                <span className="chip-label">Strip Fillers</span>
              </label>
              <label className="toggle-chip">
                <input
                  type="checkbox"
                  checked={showTimestamps}
                  onChange={(e) => setShowTimestamps(e.target.checked)}
                />
                <span className="chip-track" />
                <span className="chip-label">Timestamps</span>
              </label>
              <label className="toggle-chip">
                <input type="checkbox" checked={autoScroll} onChange={(e) => setAutoScroll(e.target.checked)} />
                <span className="chip-track" />
                <span className="chip-label">Auto-Scroll</span>
              </label>
            </div>
          </div>

          <div className="metrics-bar">
            <div className="metric-card inset">
              <span className="metric-value">{stats.words}</span>
              <span className="metric-label">Words</span>
            </div>
            <div className="metric-card inset">
              <span className="metric-value">{wpm}</span>
              <span className="metric-label">WPM</span>
            </div>
            <div className="metric-card inset">
              <span className="metric-value">{avgConfidence}</span>
              <span className="metric-label">Conf.</span>
            </div>
          </div>
        </section>

        {/* Right Transcript Stage */}
        <section className="transcript-stage card" aria-label="Transcript">
          <div className="stage-toolbar">
            <div className="search-box inset">
              <Search size={15} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search transcript..."
                aria-label="Search transcript"
              />
              {trimmedQuery && <span className="search-count">{searchMeta.count}</span>}
            </div>

            <div className="toolbar-actions">
              {/* Paragraph vs Lines View Toggle */}
              <div className="segmented" role="tablist" aria-label="Transcript Layout">
                <button
                  role="tab"
                  aria-selected={viewMode === 'paragraph'}
                  className={`seg-tab ${viewMode === 'paragraph' ? 'active' : ''}`}
                  onClick={() => toggleViewMode('paragraph')}
                >
                  Paragraph
                </button>
                <button
                  role="tab"
                  aria-selected={viewMode === 'lines'}
                  className={`seg-tab ${viewMode === 'lines' ? 'active' : ''}`}
                  onClick={() => toggleViewMode('lines')}
                >
                  Lines
                </button>
              </div>

              <button
                className="btn compact"
                onClick={() => {
                  if (!continuousText) return showToast('Nothing to copy yet');
                  navigator.clipboard?.writeText(continuousText);
                  showToast('Transcript copied');
                }}
              >
                <Copy size={14} />
                <span>Copy</span>
              </button>

              <div className="export-menu-wrap">
                <button
                  className="btn compact primary"
                  aria-haspopup="menu"
                  aria-expanded={exportOpen}
                  onClick={(e) => {
                    e.stopPropagation();
                    setExportOpen((v) => !v);
                  }}
                >
                  <Download size={14} />
                  <span>Export</span>
                </button>
                {exportOpen && (
                  <div className="dropdown-menu" role="menu">
                    <button role="menuitem" onClick={() => handleExport('txt')}>
                      Plain Text (.txt)
                    </button>
                    <button role="menuitem" onClick={() => handleExport('srt')}>
                      Subtitles (.srt)
                    </button>
                    <button role="menuitem" onClick={() => handleExport('vtt')}>
                      WebVTT (.vtt)
                    </button>
                    <button role="menuitem" onClick={() => handleExport('json')}>
                      JSON Data (.json)
                    </button>
                  </div>
                )}
              </div>

              <button
                className="btn compact danger"
                title="Clear transcript"
                aria-label="Clear transcript"
                onClick={() => {
                  if (segments.length === 0) return;
                  replaceSegments([]);
                  elapsedMsRef.current = 0;
                  setElapsedSec(0);
                  showToast('Cleared');
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>

          <div className="transcript-scroll" ref={scrollRef}>
            {segments.length === 0 && !interimText && (
              <div className="empty-state">
                <div className="empty-icon" aria-hidden="true">
                  <Mic size={26} />
                </div>
                <h2>{isRecording ? 'Listening — start speaking…' : 'Ready to transcribe'}</h2>
                <p>
                  {isRecording
                    ? 'Your words will appear continuously in a single clean paragraph.'
                    : 'Tap the microphone button or press Space. Speech flows smoothly in one continuous paragraph.'}
                </p>
              </div>
            )}

            {/* Continuous Single-Paragraph View (Default) */}
            {viewMode === 'paragraph' && (segments.length > 0 || interimText) && (
              <div className="continuous-paragraph" aria-live="polite">
                {continuousText && renderHighlightedKmp(continuousText, trimmedQuery, kmpLps)}
                {interimText && (
                  <>
                    {continuousText ? ' ' : ''}
                    <span className="continuous-interim">{interimText}</span>
                  </>
                )}
                {isRecording && !isPaused && <span className="live-caret" aria-hidden="true" />}
              </div>
            )}

            {/* Timestamped Lines View (Optional) */}
            {viewMode === 'lines' && (
              <div className="segments-list">
                {segments.map((seg) => {
                  const dimmed = Boolean(searchMeta.matchedIds && !searchMeta.matchedIds.has(seg.id));
                  const confPct =
                    typeof seg.confidence === 'number' && seg.confidence > 0 ? Math.round(seg.confidence * 100) : null;
                  const confClass = confPct === null ? '' : confPct >= 88 ? 'high' : confPct >= 70 ? 'mid' : 'low';

                  return (
                    <article key={seg.id} className={`segment-card ${dimmed ? 'dimmed' : ''}`}>
                      <div className="segment-meta">
                        <div className="meta-left">
                          {showTimestamps && <span className="seg-time">{formatHMS(seg.startSec)}</span>}
                          {confPct !== null && <span className={`seg-conf ${confClass}`}>{confPct}%</span>}
                        </div>
                        <div className="seg-actions">
                          <button
                            className="seg-action-btn"
                            onClick={() => {
                              navigator.clipboard?.writeText(seg.text);
                              showToast('Line copied');
                            }}
                          >
                            Copy
                          </button>
                          <button
                            className="seg-action-btn"
                            onClick={() => replaceSegments(segments.filter((s) => s.id !== seg.id))}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                      <div
                        className="segment-text"
                        contentEditable
                        suppressContentEditableWarning
                        spellCheck
                        role="textbox"
                        aria-label="Transcript segment"
                        onBlur={(e) => {
                          const updated = (e.currentTarget.textContent || '').replace(/\s+/g, ' ').trim();
                          if (updated !== seg.text) {
                            replaceSegments(segments.map((s) => (s.id === seg.id ? { ...s, text: updated } : s)));
                          }
                        }}
                      >
                        {renderHighlightedKmp(seg.text, trimmedQuery, kmpLps)}
                      </div>
                    </article>
                  );
                })}
                {interimText && (
                  <div className="segment-card">
                    <span className="continuous-interim">{interimText}</span>
                    <span className="live-caret" aria-hidden="true" />
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="stage-footer">
            <span>
              Best accuracy: single speaker near mic. Browser speech API does not separate multiple voices — use{' '}
              <strong>Audio File (Whisper API)</strong> for noisy multi-speaker audio.
            </span>
            <span className="char-counter">{stats.chars} chars</span>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="app-footer card">
        <strong className="footer-brand">FrostVoice</strong>
        <div className="developer-badge">
          <span className="dev-label">Developed by</span>
          <strong className="dev-name">Vignesh Parmar</strong>
        </div>
      </footer>

      {/* Settings Modal */}
      {settingsOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settingsTitle"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSettingsOpen(false);
          }}
        >
          <div className="modal-card">
            <div className="modal-header">
              <div>
                <span className="eyebrow">Configuration</span>
                <h2 id="settingsTitle">Accuracy &amp; API Settings</h2>
              </div>
              <button className="icon-btn" aria-label="Close settings" onClick={() => setSettingsOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              <div className="field-group">
                <label htmlFor="providerSelect">Live Transcription Engine</label>
                <div className="select-wrap inset">
                  <select
                    id="providerSelect"
                    value={draftSettings.provider}
                    onChange={(e) => {
                      const next = e.target.value as AppSettings['provider'];
                      setDraftSettings((d) => ({
                        ...d,
                        provider: next,
                        whisperModel:
                          next === 'groq'
                            ? 'whisper-large-v3-turbo'
                            : next === 'openai'
                              ? 'whisper-1'
                              : d.whisperModel,
                      }));
                    }}
                  >
                    <option value="tinyasr">Telegram TinyASR (Native Offline · Free · No Key)</option>
                    <option value="groq">Groq Whisper Free (Cloud · Ultra Fast)</option>
                    <option value="browser">Browser Speech API (Instant · Zero Download)</option>
                    <option value="openai">OpenAI Whisper (Paid API Key)</option>
                  </select>
                </div>
                <small className="field-hint">
                  For <strong>free studio-grade Hindi &amp; English</strong> on phones, select{' '}
                  <strong>Groq Whisper Free</strong> and paste a free key from <code>console.groq.com</code> (no credit
                  card required).
                </small>
              </div>

              {draftSettings.provider === 'tinyasr' && (
                <div className="inset" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <strong style={{ fontSize: '0.84rem' }}>TelegramMessenger/TinyASR</strong>
                    <span className="eyebrow" style={{ color: 'var(--accent)' }}>
                      {tinyAsrLoading ? 'Loading…' : `${tinyAsrPacks.length || 37} packs`}
                    </span>
                  </div>
                  <p className="field-hint">
                    Runs <strong>directly inside FrostVoice</strong> via WebAssembly (no iframe, no redirect, no API
                    key, $0 cost). Language pack downloads once (~35 MB) and caches offline in your browser.
                  </p>
                  {activeTinyAsrPack && (
                    <div className="field-hint" style={{ color: 'var(--text-primary)' }}>
                      Ready for <strong>{language}</strong>: <code>{activeTinyAsrPack.model.split('/').pop()}</code>{' '}
                      (v{activeTinyAsrPack.version})
                    </div>
                  )}
                </div>
              )}

              <div className="field-group">
                <label htmlFor="groqKeyInput">Groq API Key (Free Tier — Recommended)</label>
                <input
                  id="groqKeyInput"
                  type="password"
                  className="input-field inset"
                  placeholder="gsk_..."
                  autoComplete="off"
                  value={draftSettings.groqApiKey}
                  onChange={(e) => setDraftSettings((d) => ({ ...d, groqApiKey: e.target.value }))}
                />
                <small className="field-hint">
                  Stored locally in your browser (or set <code>GROQ_API_KEY</code> in Vercel Env Vars).
                </small>
              </div>

              <div className="field-group">
                <label htmlFor="apiKeyInput">OpenAI API Key (Optional)</label>
                <input
                  id="apiKeyInput"
                  type="password"
                  className="input-field inset"
                  placeholder="sk-..."
                  autoComplete="off"
                  value={draftSettings.apiKey}
                  onChange={(e) => setDraftSettings((d) => ({ ...d, apiKey: e.target.value }))}
                />
              </div>

              <div className="field-group">
                <label htmlFor="whisperModel">Whisper Model</label>
                <div className="select-wrap inset">
                  <select
                    id="whisperModel"
                    value={draftSettings.whisperModel}
                    onChange={(e) =>
                      setDraftSettings((d) => ({
                        ...d,
                        whisperModel: e.target.value as AppSettings['whisperModel'],
                      }))
                    }
                  >
                    <option value="whisper-large-v3-turbo">Groq: whisper-large-v3-turbo (Fast &amp; Free)</option>
                    <option value="whisper-large-v3">Groq: whisper-large-v3 (Max Accuracy)</option>
                    <option value="whisper-1">OpenAI: whisper-1 (Balanced)</option>
                    <option value="gpt-4o-transcribe">OpenAI: gpt-4o-transcribe (High Accuracy)</option>
                    <option value="gpt-4o-mini-transcribe">OpenAI: gpt-4o-mini-transcribe (Fast)</option>
                  </select>
                </div>
              </div>

              <div className="field-group">
                <label htmlFor="vocabInput">Custom Vocabulary (Trie Auto-Replace)</label>
                <textarea
                  id="vocabInput"
                  rows={4}
                  className="input-field inset"
                  placeholder={'One rule per line:\nvignesh farmer => Vignesh Parmar\nfrost voice => FrostVoice'}
                  value={draftSettings.vocabRaw}
                  onChange={(e) => setDraftSettings((d) => ({ ...d, vocabRaw: e.target.value }))}
                />
                <small className="field-hint">
                  Format: <code>heard =&gt; correct</code> (fast single-pass Prefix Tree matching).
                </small>
              </div>
            </div>

            <div className="modal-footer">
              <button className="btn" onClick={() => setSettingsOpen(false)}>
                Cancel
              </button>
              <button className="btn primary" onClick={handleSaveSettings}>
                Save Settings
              </button>
            </div>
          </div>
        </div>
      )}

      {/* History Modal */}
      {historyOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="historyTitle"
          onClick={(e) => {
            if (e.target === e.currentTarget) setHistoryOpen(false);
          }}
        >
          <div className="modal-card wide">
            <div className="modal-header">
              <div>
                <span className="eyebrow">Archive</span>
                <h2 id="historyTitle">Saved Sessions</h2>
              </div>
              <button className="icon-btn" aria-label="Close history" onClick={() => setHistoryOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              {sessions.length === 0 ? (
                <p className="empty-history">No saved sessions yet. Record a transcript and click Save.</p>
              ) : (
                sessions.map((s) => (
                  <div key={s.id} className="history-item">
                    <div className="history-info">
                      <strong>{s.title}</strong>
                      <span>
                        {new Date(s.createdAt).toLocaleString()} · {s.wordCount} words · {s.language}
                      </span>
                    </div>
                    <div className="history-actions">
                      <button
                        className="btn compact"
                        onClick={() => {
                          replaceSegments(s.segments || []);
                          setHistoryOpen(false);
                          showToast('Session loaded');
                        }}
                      >
                        Load
                      </button>
                      <button
                        className="btn compact danger"
                        onClick={() => {
                          const next = sessions.filter((item) => item.id !== s.id);
                          setSessions(next);
                          try {
                            localStorage.setItem(STORAGE_KEYS.sessions, JSON.stringify(next));
                          } catch {
                            // Ignore
                          }
                          showToast('Deleted');
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {toastMsg && (
        <div className="toast" role="status" aria-live="polite">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
