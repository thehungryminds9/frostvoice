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
  Snowflake,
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
import type {
  AppSettings,
  SavedSession,
  SpeechRecognitionConstructor,
  SpeechRecognitionLike,
  TranscriptSegment,
} from '@/types/transcript';

const STORAGE_KEYS = {
  settings: 'frostvoice_next_settings_v2',
  sessions: 'frostvoice_next_sessions_v2',
  theme: 'frostvoice_next_theme_v2',
  snow: 'frostvoice_next_snow_v2',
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
  apiKey: '',
  whisperModel: 'whisper-1',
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

/** O(N + M) KMP-based JSX highlighter (no dynamic regex / backtracking). */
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
  // UI & Theme (Default: 'pearl' — White Transparent Liquid Glass)
  const [theme, setTheme] = useState<'pearl' | 'midnight'>('pearl');
  const [snowEnabled, setSnowEnabled] = useState(true);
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

  // Modals & Archive
  const [exportOpen, setExportOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [draftSettings, setDraftSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [sessions, setSessions] = useState<SavedSession[]>([]);

  // Refs & DSA structures
  const snowCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const shouldRestartRef = useRef(false);
  const isPausedRef = useRef(false);
  const isRecordingRef = useRef(false);
  const elapsedMsRef = useRef(0);
  const startedAtMsRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const waveRafRef = useRef<number | null>(null);
  const snowEnabledRef = useRef(true);
  const themeRef = useRef<'pearl' | 'midnight'>('pearl');
  const ringBufferRef = useRef<AudioRingBuffer>(new AudioRingBuffer(10));
  const refineCacheRef = useRef<LRUCache<string, string>>(new LRUCache<string, string>(160));
  const segmentsRef = useRef<TranscriptSegment[]>([]);
  const lastFinalTextRef = useRef<string>('');
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMobileRef = useRef(false);

  useEffect(() => {
    const ua = navigator.userAgent || '';
    isMobileRef.current = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || window.innerWidth <= 768;
  }, []);

  // Build Trie only when custom vocabulary rules change (O(R * L_rule))
  const vocabTrie = useMemo(() => {
    refineCacheRef.current.clear();
    return new VocabTrie(settings.vocabRaw);
  }, [settings.vocabRaw]);

  // Clear LRU cache when post-processing flags change
  useEffect(() => {
    refineCacheRef.current.clear();
  }, [autoPunct, stripFillers]);

  // Build KMP LPS table once per query change (O(M))
  const trimmedQuery = searchQuery.trim();
  const kmpLps = useMemo(() => buildKmpLps(trimmedQuery.toLowerCase()), [trimmedQuery]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 2500);
  }, []);

  useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);

  useEffect(() => {
    isRecordingRef.current = isRecording;
  }, [isRecording]);

  useEffect(() => {
    snowEnabledRef.current = snowEnabled;
  }, [snowEnabled]);

  useEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);

  useEffect(() => {
    themeRef.current = theme;
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Load persisted state
  useEffect(() => {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    setSpeechSupported(Boolean(SpeechRec));

    try {
      const savedTheme = localStorage.getItem(STORAGE_KEYS.theme);
      if (savedTheme === 'pearl' || savedTheme === 'midnight') {
        setTheme(savedTheme);
      }
      const savedSnow = localStorage.getItem(STORAGE_KEYS.snow);
      if (savedSnow === '0') setSnowEnabled(false);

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

  // Graceful cleanup of audio blob URLs
  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  // Snowfall canvas (only runs rAF loop when enabled — zero idle CPU/GPU cost!)
  useEffect(() => {
    const canvas = snowCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (!snowEnabled) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    let width = 0;
    let height = 0;
    let rafId = 0;
    let flakes: Array<{ x: number; y: number; r: number; speed: number; drift: number; alpha: number }> = [];

    const resize = () => {
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
      const isMobile = width <= 700;
      const maxFlakes = isMobile ? 26 : 60;
      const density = isMobile ? 32000 : 24000;
      const count = Math.min(maxFlakes, Math.floor((width * height) / density));
      flakes = Array.from({ length: count }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        r: Math.random() * 2.4 + 0.8,
        speed: Math.random() * 0.6 + 0.2,
        drift: Math.random() * 0.36 - 0.18,
        alpha: Math.random() * 0.52 + 0.2,
      }));
    };

    const step = () => {
      ctx.clearRect(0, 0, width, height);
      const rgb = themeRef.current === 'pearl' ? '255, 255, 255' : '235, 248, 255';
      ctx.fillStyle = `rgb(${rgb})`;
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        ctx.globalAlpha = f.alpha;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
        f.y += f.speed;
        f.x += f.drift + Math.sin(f.y * 0.01) * 0.15;
        if (f.y > height + 6) {
          f.y = -6;
          f.x = Math.random() * width;
        }
        if (f.x > width + 6) f.x = -6;
        if (f.x < -6) f.x = width + 6;
      }
      ctx.globalAlpha = 1;
      rafId = requestAnimationFrame(step);
    };

    window.addEventListener('resize', resize);
    resize();
    step();
    return () => {
      window.removeEventListener('resize', resize);
      cancelAnimationFrame(rafId);
    };
  }, [snowEnabled]);

  // O(L) Trie + O(1) Set + O(1) LRU Cache text refinement pipeline
  const refineText = useCallback(
    (raw: string): string => {
      const normalized = raw.trim();
      if (!normalized) return '';

      const cached = refineCacheRef.current.get(normalized);
      if (cached !== undefined) return cached;

      let tokens = normalized.split(/\s+/);
      if (stripFillers) {
        tokens = stripFillerTokens(tokens);
      }
      tokens = vocabTrie.replace(tokens);

      let text = tokens.join(' ').trim();
      if (autoPunct && text.length > 0) {
        text = text.charAt(0).toUpperCase() + text.slice(1);
        if (!/[.!?।]$/.test(text)) text += '.';
      }

      refineCacheRef.current.set(normalized, text);
      return text;
    },
    [autoPunct, stripFillers, vocabTrie]
  );

  // Idle glass waveform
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

    const isPearl = themeRef.current === 'pearl';
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, isPearl ? 'rgba(59,130,246,0.22)' : 'rgba(56,189,248,0.22)');
    grad.addColorStop(0.5, isPearl ? 'rgba(139,92,246,0.68)' : 'rgba(167,139,250,0.68)');
    grad.addColorStop(1, isPearl ? 'rgba(236,72,153,0.28)' : 'rgba(244,114,182,0.26)');

    ctx.strokeStyle = grad;
    ctx.lineWidth = Math.max(2, dpr * 2);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.62);
    for (let x = 0; x <= w; x += 6) {
      const y = h * 0.62 + Math.sin(x * 0.022) * (h * 0.048);
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }, []);

  useEffect(() => {
    if (!isRecording) drawIdleWave();
  }, [theme, isRecording, mode, drawIdleWave]);

  // Lightweight smooth ambient wave for mobile (never locks mic hardware)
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
      const grad = ctx.createLinearGradient(0, targetH, 0, 0);
      grad.addColorStop(0, '#3b82f6');
      grad.addColorStop(0.55, '#8b5cf6');
      grad.addColorStop(1, '#ec4899');
      ctx.fillStyle = grad;

      phase += isPausedRef.current ? 0.01 : 0.1;
      for (let i = 0; i < barCount; i++) {
        const amp = isPausedRef.current
          ? 0.08
          : 0.18 + 0.34 * Math.abs(Math.sin(phase + i * 0.42)) * (0.65 + 0.35 * Math.sin(phase * 0.5 + i));
        const barH = amp * (targetH * 0.62);
        const x = i * (barW + gap);
        const y = targetH * 0.88 - barH;
        ctx.beginPath();
        ctx.roundRect(x, y, barW, barH, Math.min(barW / 2, 6));
        ctx.fill();
      }
      waveRafRef.current = requestAnimationFrame(draw);
    };
    draw();
  }, []);

  // Live visualizer: desktop uses Web Audio API; mobile skips getUserMedia so SpeechRecognition keeps exclusive mic access
  const startAudioVisualizer = useCallback(async () => {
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
        setMicLevelLabel(isPausedRef.current ? 'Paused' : smoothed > 20 ? 'Voice Active' : 'Listening');

        const barCount = 34;
        const gap = targetW * 0.012;
        const barW = (targetW - gap * (barCount - 1)) / barCount;
        const grad = ctx.createLinearGradient(0, targetH, 0, 0);
        grad.addColorStop(0, '#3b82f6');
        grad.addColorStop(0.55, '#8b5cf6');
        grad.addColorStop(1, '#ec4899');
        ctx.fillStyle = grad;

        for (let i = 0; i < barCount; i++) {
          const val = isPausedRef.current ? 6 : data[Math.floor((i / barCount) * data.length * 0.78)] || 6;
          const barH = Math.max(0.06, val / 255) * (targetH * 0.56);
          const x = i * (barW + gap);
          const y = targetH * 0.88 - barH;
          ctx.beginPath();
          ctx.roundRect(x, y, barW, barH, Math.min(barW / 2, 6));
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

  const stopRecording = useCallback(() => {
    setIsRecording(false);
    setIsPaused(false);
    isRecordingRef.current = false;
    isPausedRef.current = false;
    shouldRestartRef.current = false;
    lastFinalTextRef.current = '';
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    pauseTimer();

    try {
      recognitionRef.current?.stop();
    } catch {
      // Ignore
    }
    recognitionRef.current = null;

    stopAudioVisualizer();
    setInterimText('');
    setMicLevelLabel('Standby');
    setStatusKind('');
    setStatusLabel('Ready');
  }, [pauseTimer, stopAudioVisualizer]);

  const appendSegment = useCallback((seg: TranscriptSegment) => {
    const hadPrevious = segmentsRef.current.length > 0;
    setSegments((prev) => [...prev, seg]);
    // O(1) incremental stats update
    setStats((prev) => addSegmentStats(prev, seg, hadPrevious));
  }, []);

  const buildRecognition = useCallback(
    (langOverride?: string): SpeechRecognitionLike | null => {
      const Ctor: SpeechRecognitionConstructor | undefined =
        window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!Ctor) return null;

      const rec = new Ctor();
      rec.lang = langOverride || language;
      // On mobile Chrome/Safari, non-continuous mode with clean fresh restarts prevents stuck sessions & duplicated text
      rec.continuous = !isMobileRef.current;
      rec.interimResults = true;
      rec.maxAlternatives = 3;

      rec.onstart = () => {
        setStatusKind(isPausedRef.current ? 'paused' : 'listening');
        setStatusLabel(isPausedRef.current ? 'Paused' : 'Listening Live');
      };

      rec.onresult = (event) => {
        if (isPausedRef.current) return;
        let interim = '';

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const primary = result[0];
          if (!primary) continue;

          if (result.isFinal) {
            const rawFinal = primary.transcript.trim();
            if (!rawFinal) continue;

            // Deduplicate consecutive identical/repeated Android Chrome finalized outputs
            const normalizedKey = rawFinal.toLowerCase();
            if (normalizedKey === lastFinalTextRef.current) continue;
            lastFinalTextRef.current = normalizedKey;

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
            interim += primary.transcript;
          }
        }
        setInterimText(interim.trim());
      };

      rec.onerror = (event) => {
        if (event.error === 'no-speech' || event.error === 'aborted') return;
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          shouldRestartRef.current = false;
          stopRecording();
          setStatusKind('error');
          setStatusLabel('Mic Blocked');
          showToast('Microphone permission denied. Please allow mic access.');
          return;
        }
        setStatusKind('error');
        setStatusLabel(`Error: ${event.error}`);
      };

      rec.onend = () => {
        if (!shouldRestartRef.current || isPausedRef.current) return;
        if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
        // Fresh instance + gentle delay avoids InvalidStateError & dead sessions on Android/iOS
        restartTimerRef.current = setTimeout(() => {
          if (!shouldRestartRef.current || isPausedRef.current) return;
          lastFinalTextRef.current = '';
          const nextRec = buildRecognition(langOverride || language);
          recognitionRef.current = nextRec;
          try {
            nextRec?.start();
          } catch {
            // Will retry on next user tap if browser blocked auto-restart
          }
        }, isMobileRef.current ? 180 : 220);
      };

      return rec;
    },
    [language, refineText, getCurrentElapsedSec, appendSegment, stopRecording, showToast]
  );

  const startRecording = useCallback(() => {
    if (!speechSupported) {
      showToast('Use Chrome, Edge, or Safari for live mic transcription.');
      return;
    }

    setIsRecording(true);
    setIsPaused(false);
    isRecordingRef.current = true;
    isPausedRef.current = false;
    shouldRestartRef.current = true;

    const rec = buildRecognition();
    recognitionRef.current = rec;
    try {
      rec?.start();
    } catch {
      // Ignore
    }

    setStatusKind('listening');
    setStatusLabel('Listening Live');
    startTimer();
    startAudioVisualizer();
  }, [speechSupported, buildRecognition, startTimer, startAudioVisualizer, showToast]);

  const togglePause = useCallback(() => {
    if (!isRecording) return;
    const nextPaused = !isPaused;
    setIsPaused(nextPaused);
    isPausedRef.current = nextPaused;

    if (nextPaused) {
      pauseTimer();
      setInterimText('');
      setStatusKind('paused');
      setStatusLabel('Paused');
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore
      }
    } else {
      startTimer();
      setStatusKind('listening');
      setStatusLabel('Listening Live');
      const rec = buildRecognition();
      recognitionRef.current = rec;
      try {
        rec?.start();
      } catch {
        // Ignore
      }
    }
  }, [isRecording, isPaused, pauseTimer, startTimer, buildRecognition]);

  useEffect(() => {
    if (autoScroll && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [segments, interimText, autoScroll]);

  useEffect(() => {
    return () => {
      shouldRestartRef.current = false;
      if (timerRef.current) clearInterval(timerRef.current);
      if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
      if (waveRafRef.current) cancelAnimationFrame(waveRafRef.current);
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      audioCtxRef.current?.close().catch(() => {});
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore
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
      if (!(e.target as HTMLElement).closest('.export-menu-wrap')) {
        setExportOpen(false);
      }
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [exportOpen]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.mobile-menu-wrap')) {
        setMobileMenuOpen(false);
      }
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [mobileMenuOpen]);

  // Derived O(1) display metrics from incremental stats accumulator
  const wpm = useMemo(() => {
    const mins = elapsedSec / 60;
    return mins > 0.08 && stats.words > 0 ? Math.round(stats.words / mins) : 0;
  }, [elapsedSec, stats.words]);

  const avgConfidence = useMemo(
    () => (stats.confCount > 0 ? `${Math.round((stats.confSum / stats.confCount) * 100)}%` : '—'),
    [stats.confSum, stats.confCount]
  );

  // KMP O(N + M) search match map (single pass)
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
    setStatusLabel('Transcribing File');

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('model', settings.whisperModel);
      formData.append('language', language.split('-')[0] || '');

      const headers: Record<string, string> = {};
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
      setStatusLabel('Complete');
      showToast('Audio file transcribed successfully');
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
    // Delay cleanup so mobile/Safari/Firefox browsers complete the download stream
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 1500);
  };

  const handleExport = (format: 'txt' | 'srt' | 'vtt' | 'json') => {
    if (segments.length === 0) return showToast('Nothing to export yet');
    const stamp = new Date().toISOString().slice(0, 10);

    if (format === 'txt') {
      const content = segments
        .map((s) => (showTimestamps ? `[${formatHMS(s.startSec)}] ${s.text}` : s.text))
        .join('\n\n');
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
            app: 'FrostVoice (Next.js)',
            developer: 'Vignesh Parmar',
            language,
            exportedAt: new Date().toISOString(),
            wordCount: stats.words,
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
    showToast(`Exported as .${format}`);
  };

  const handleSaveSession = () => {
    if (segments.length === 0) return;
    const first = segments[0].text;
    const entry: SavedSession = {
      id: Date.now(),
      title: first.slice(0, 48) + (first.length > 48 ? '…' : ''),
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
      return showToast('Storage full — delete older sessions first');
    }
    showToast('Session saved to Archive');
  };

  const handleSaveSettings = () => {
    setSettings(draftSettings);
    try {
      localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(draftSettings));
    } catch {
      // Ignore
    }
    setSettingsOpen(false);
    showToast('Settings saved locally');
  };

  const handleLanguageChange = (nextLang: string) => {
    setLanguage(nextLang);
    if (isRecording && !isPaused) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore
      }
      const rec = buildRecognition(nextLang);
      recognitionRef.current = rec;
      try {
        rec?.start();
      } catch {
        // Ignore
      }
      const label = LANGUAGES.find((l) => l.value === nextLang)?.label || nextLang;
      showToast(`Switched language to ${label}`);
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
    showToast(next === 'pearl' ? 'Aurora Pearl (White Glass)' : 'Midnight Aurora');
  };

  const toggleSnow = () => {
    const next = !snowEnabled;
    setSnowEnabled(next);
    try {
      localStorage.setItem(STORAGE_KEYS.snow, next ? '1' : '0');
    } catch {
      // Ignore
    }
  };

  return (
    <>
      {/* Vibrant Smooth Background Behind Transparent Liquid Glass */}
      <div className="arctic-backdrop" aria-hidden="true">
        <div className="aurora aurora-1" />
        <div className="aurora aurora-2" />
        <div className="aurora aurora-3" />
        <div className="aurora aurora-4" />
        <div className="frost-orb orb-1" />
        <div className="frost-orb orb-2" />
        <div className="frost-orb orb-3" />
        <canvas ref={snowCanvasRef} className="snow-canvas" />
      </div>

      <div className="app-shell">
        {/* Floating Liquid Glass Header */}
        <header className="glass-header liquid-glass">
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 32 32" width="24" height="24" fill="none" xmlns="http://www.w3.org/2000/svg">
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
            <div className={`status-pill liquid-pill ${statusKind}`} role="status" aria-live="polite">
              <span className="status-dot" />
              <span className="status-label-text">{statusLabel}</span>
            </div>

            {/* Desktop inline icon actions */}
            <div className="desktop-header-icons">
              <button
                className="icon-btn liquid-pill"
                onClick={toggleSnow}
                aria-pressed={snowEnabled}
                title="Toggle Snowfall"
                aria-label="Toggle Snowfall"
              >
                <Snowflake size={17} />
              </button>

              <button
                className="icon-btn liquid-pill"
                onClick={toggleTheme}
                title="Switch Aurora Pearl / Midnight theme"
                aria-label="Switch theme"
              >
                {theme === 'pearl' ? <Sun size={17} /> : <Moon size={17} />}
              </button>

              <button
                className="icon-btn liquid-pill"
                onClick={() => setHistoryOpen(true)}
                title="Saved Sessions"
                aria-label="Open saved sessions"
              >
                <History size={17} />
              </button>

              <button
                className="icon-btn liquid-pill"
                onClick={() => {
                  setDraftSettings(settings);
                  setSettingsOpen(true);
                }}
                title="Accuracy & API Settings"
                aria-label="Open settings"
              >
                <Settings size={17} />
              </button>
            </div>

            {/* Mobile dropdown menu */}
            <div className="mobile-menu-wrap">
              <button
                className="icon-btn liquid-pill mobile-menu-btn"
                aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
                aria-expanded={mobileMenuOpen}
                onClick={() => setMobileMenuOpen((v) => !v)}
              >
                {mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
              </button>

              {mobileMenuOpen && (
                <div className="mobile-dropdown liquid-glass" role="menu">
                  <button
                    role="menuitem"
                    onClick={() => {
                      toggleSnow();
                      setMobileMenuOpen(false);
                    }}
                  >
                    <Snowflake size={16} />
                    <span>Snowfall: {snowEnabled ? 'On' : 'Off'}</span>
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      toggleTheme();
                      setMobileMenuOpen(false);
                    }}
                  >
                    {theme === 'pearl' ? <Moon size={16} /> : <Sun size={16} />}
                    <span>{theme === 'pearl' ? 'Midnight Theme' : 'Aurora Pearl Theme'}</span>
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
          <div className="notice-banner liquid-glass" role="alert">
            <AlertTriangle size={22} className="notice-icon" />
            <div>
              <strong>Live browser speech recognition isn&apos;t available in this browser.</strong> Use{' '}
              <strong>Google Chrome</strong>, <strong>Microsoft Edge</strong>, or <strong>Safari</strong> for instant
              real-time mic transcription — or upload an audio file via <code>/api/transcribe</code>.
            </div>
          </div>
        )}

        <main className="workspace">
          {/* Left Control Deck */}
          <section className="control-deck liquid-glass" aria-label="Recording Controls">
            <div className="deck-header">
              <span className="eyebrow">Capture Studio</span>
              <div className="mode-switch liquid-inset" role="tablist" aria-label="Input Source">
                <button
                  role="tab"
                  aria-selected={mode === 'mic'}
                  className={`mode-tab ${mode === 'mic' ? 'active' : ''}`}
                  onClick={() => setMode('mic')}
                >
                  Live Mic
                </button>
                <button
                  role="tab"
                  aria-selected={mode === 'file'}
                  className={`mode-tab ${mode === 'file' ? 'active' : ''}`}
                  onClick={() => setMode('file')}
                >
                  Audio File
                </button>
              </div>
            </div>

            {mode === 'mic' ? (
              <div className="input-panel">
                <div className="visualizer-frame liquid-inset">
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
                    aria-label={isRecording ? 'Stop transcription' : 'Start real-time transcription'}
                  >
                    <span className="orb-ring ring-1" />
                    <span className="orb-ring ring-2" />
                    <span className="orb-surface">
                      {isRecording ? <Square size={26} fill="currentColor" /> : <Mic size={30} />}
                    </span>
                  </button>
                  <div className="record-caption">
                    <strong>
                      {isRecording
                        ? isPaused
                          ? 'Paused — Tap to Stop'
                          : 'Listening… Tap to Stop'
                        : 'Tap to Start Listening'}
                    </strong>
                    <span>
                      Press <kbd>Space</kbd> anytime to toggle
                    </span>
                  </div>
                </div>

                <div className="quick-controls">
                  <button className="glass-btn" disabled={!isRecording} onClick={togglePause}>
                    {isPaused ? <Play size={15} /> : <Pause size={15} />}
                    <span>{isPaused ? 'Resume' : 'Pause'}</span>
                  </button>
                  <button className="glass-btn" disabled={segments.length === 0} onClick={handleSaveSession}>
                    <Save size={15} />
                    <span>Save</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="input-panel">
                <div
                  className={`dropzone liquid-inset ${isDragging ? 'dragover' : ''}`}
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
                    <Upload size={22} />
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
                  className="glass-btn primary full-width"
                  disabled={!selectedFile || isTranscribingFile}
                  onClick={handleTranscribeFile}
                >
                  <Sparkles size={16} />
                  <span>{isTranscribingFile ? 'Transcribing…' : 'Transcribe via Whisper API'}</span>
                </button>

                <p className="panel-note">
                  Add <code>OPENAI_API_KEY</code> in <code>.env.local</code> or open{' '}
                  <button
                    className="inline-link"
                    onClick={() => {
                      setDraftSettings(settings);
                      setSettingsOpen(true);
                    }}
                  >
                    Settings
                  </button>
                  .
                </p>
              </div>
            )}

            <div className="settings-stack">
              <div className="field-group">
                <label htmlFor="langSelect">Recognition Language</label>
                <div className="select-wrap liquid-inset">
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
                <label className="toggle-chip liquid-inset">
                  <input type="checkbox" checked={autoPunct} onChange={(e) => setAutoPunct(e.target.checked)} />
                  <span className="chip-track" />
                  <span className="chip-label">Auto Punctuation</span>
                </label>
                <label className="toggle-chip liquid-inset">
                  <input type="checkbox" checked={stripFillers} onChange={(e) => setStripFillers(e.target.checked)} />
                  <span className="chip-track" />
                  <span className="chip-label">Strip Fillers</span>
                </label>
                <label className="toggle-chip liquid-inset">
                  <input
                    type="checkbox"
                    checked={showTimestamps}
                    onChange={(e) => setShowTimestamps(e.target.checked)}
                  />
                  <span className="chip-track" />
                  <span className="chip-label">Timestamps</span>
                </label>
                <label className="toggle-chip liquid-inset">
                  <input type="checkbox" checked={autoScroll} onChange={(e) => setAutoScroll(e.target.checked)} />
                  <span className="chip-track" />
                  <span className="chip-label">Auto-Scroll</span>
                </label>
              </div>
            </div>

            <div className="metrics-bar">
              <div className="metric-card liquid-inset">
                <span className="metric-value">{stats.words}</span>
                <span className="metric-label">Words</span>
              </div>
              <div className="metric-card liquid-inset">
                <span className="metric-value">{wpm}</span>
                <span className="metric-label">WPM</span>
              </div>
              <div className="metric-card liquid-inset">
                <span className="metric-value">{avgConfidence}</span>
                <span className="metric-label">Confidence</span>
              </div>
            </div>
          </section>

          {/* Right Transcript Stage */}
          <section className="transcript-stage liquid-glass" aria-label="Live Transcript">
            <div className="stage-toolbar">
              <div className="search-box liquid-inset">
                <Search size={15} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search transcript (KMP fast search)..."
                  aria-label="Search transcript"
                />
                {trimmedQuery && <span className="search-count">{searchMeta.count}</span>}
              </div>

              <div className="toolbar-actions">
                <button
                  className="glass-btn compact"
                  onClick={() => {
                    if (segments.length === 0) return showToast('Nothing to copy yet');
                    navigator.clipboard?.writeText(segments.map((s) => s.text).join(' '));
                    showToast('Full transcript copied');
                  }}
                >
                  <Copy size={15} />
                  <span>Copy</span>
                </button>

                <div className="export-menu-wrap">
                  <button
                    className="glass-btn compact primary"
                    aria-haspopup="menu"
                    aria-expanded={exportOpen}
                    onClick={(e) => {
                      e.stopPropagation();
                      setExportOpen((v) => !v);
                    }}
                  >
                    <Download size={15} />
                    <span>Export</span>
                  </button>
                  {exportOpen && (
                    <div className="dropdown-menu liquid-glass" role="menu">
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
                        Structured Data (.json)
                      </button>
                    </div>
                  )}
                </div>

                <button
                  className="glass-btn compact danger"
                  title="Clear transcript"
                  aria-label="Clear transcript"
                  onClick={() => {
                    if (segments.length === 0) return;
                    replaceSegments([]);
                    elapsedMsRef.current = 0;
                    setElapsedSec(0);
                    showToast('Transcript cleared');
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>

            <div className="transcript-scroll" ref={scrollRef}>
              {segments.length === 0 && !isRecording && (
                <div className="empty-state">
                  <div className="empty-crystal" aria-hidden="true">
                    <Snowflake size={38} className="spin-slow" />
                  </div>
                  <h2>Crystal-clear words, instantly.</h2>
                  <p>
                    Tap the glowing orb to start real-time transcription. Click any finalized line to edit it, or switch
                    alternate predictions for maximum accuracy.
                  </p>
                  <div className="feature-chips">
                    <span className="mini-chip">Trie Vocab Engine</span>
                    <span className="mini-chip">KMP Fast Search</span>
                    <span className="mini-chip">LRU Memo Cache</span>
                    <span className="mini-chip">Ring Buffer Audio</span>
                  </div>
                </div>
              )}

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
                          {confPct !== null && <span className={`seg-conf ${confClass}`}>{confPct}% conf</span>}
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

                      {seg.alternatives.length > 1 && (
                        <div className="alternatives-row">
                          <span className="alt-label">Alternates:</span>
                          {seg.alternatives.slice(1, 3).map((alt, i) => (
                            <button
                              key={i}
                              className="alt-chip"
                              title="Use this interpretation"
                              onClick={() => {
                                const cleaned = refineText(alt);
                                replaceSegments(
                                  segments.map((s) => {
                                    if (s.id !== seg.id) return s;
                                    const nextAlts = [...s.alternatives];
                                    nextAlts[i + 1] = s.text;
                                    nextAlts[0] = cleaned;
                                    return { ...s, text: cleaned, alternatives: nextAlts };
                                  })
                                );
                                showToast('Updated to alternate interpretation');
                              }}
                            >
                              {alt}
                            </button>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>

              {interimText && (
                <div className="interim-card" aria-live="polite">
                  <div className="interim-meta">
                    <span className="live-wave">
                      <span />
                      <span />
                      <span />
                    </span>
                    <span>Listening live...</span>
                  </div>
                  <p className="interim-text">{interimText}</p>
                </div>
              )}
            </div>

            <div className="stage-footer">
              <span className="accuracy-tip">
                <strong>Accuracy Tip:</strong> Click any line to edit or pick alternates. Quiet mic input + custom
                vocabulary gives the highest accuracy.
              </span>
              <span className="char-counter">{stats.chars} chars</span>
            </div>
          </section>
        </main>

        {/* Footer with Website Name & Developer Credit */}
        <footer className="app-footer liquid-glass">
          <div className="footer-left">
            <strong className="footer-brand">FrostVoice</strong>
          </div>
          <div className="developer-badge">
            <span className="dev-label">Developed by</span>
            <strong className="dev-name">Vignesh Parmar</strong>
          </div>
        </footer>
      </div>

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
          <div className="modal-card liquid-glass">
            <div className="modal-header">
              <div>
                <span className="eyebrow">Precision Engine</span>
                <h2 id="settingsTitle">Accuracy &amp; API Settings</h2>
              </div>
              <button
                className="icon-btn liquid-pill"
                aria-label="Close settings"
                onClick={() => setSettingsOpen(false)}
              >
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              <div className="field-group">
                <label htmlFor="apiKeyInput">OpenAI API Key (Optional — for /api/transcribe)</label>
                <input
                  id="apiKeyInput"
                  type="password"
                  className="glass-input liquid-inset"
                  placeholder="sk-..."
                  autoComplete="off"
                  value={draftSettings.apiKey}
                  onChange={(e) => setDraftSettings((d) => ({ ...d, apiKey: e.target.value }))}
                />
                <small className="field-hint">
                  Stored locally in your browser only (or set <code>OPENAI_API_KEY</code> in <code>.env.local</code>).
                </small>
              </div>

              <div className="field-group">
                <label htmlFor="whisperModel">Whisper Model</label>
                <div className="select-wrap liquid-inset">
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
                    <option value="whisper-1">whisper-1 (Balanced)</option>
                    <option value="gpt-4o-transcribe">gpt-4o-transcribe (Highest Accuracy)</option>
                    <option value="gpt-4o-mini-transcribe">gpt-4o-mini-transcribe (Fast)</option>
                  </select>
                </div>
              </div>

              <div className="field-group">
                <label htmlFor="vocabInput">Custom Vocabulary (Trie Auto-Replace)</label>
                <textarea
                  id="vocabInput"
                  rows={4}
                  className="glass-input liquid-inset"
                  placeholder={'One rule per line:\nvignesh farmer => Vignesh Parmar\nfrost voice => FrostVoice'}
                  value={draftSettings.vocabRaw}
                  onChange={(e) => setDraftSettings((d) => ({ ...d, vocabRaw: e.target.value }))}
                />
                <small className="field-hint">
                  Matched in single-pass <code>O(L)</code> time using a Prefix Tree (Trie). Format:{' '}
                  <code>heard =&gt; correct</code>.
                </small>
              </div>
            </div>

            <div className="modal-footer">
              <button className="glass-btn" onClick={() => setSettingsOpen(false)}>
                Cancel
              </button>
              <button className="glass-btn primary" onClick={handleSaveSettings}>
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
          <div className="modal-card liquid-glass wide">
            <div className="modal-header">
              <div>
                <span className="eyebrow">Archive</span>
                <h2 id="historyTitle">Saved Sessions</h2>
              </div>
              <button
                className="icon-btn liquid-pill"
                aria-label="Close history"
                onClick={() => setHistoryOpen(false)}
              >
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              {sessions.length === 0 ? (
                <p className="empty-history">No saved sessions yet. Record a transcript and hit Save.</p>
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
                        className="glass-btn compact"
                        onClick={() => {
                          replaceSegments(s.segments || []);
                          setHistoryOpen(false);
                          showToast('Session loaded');
                        }}
                      >
                        Load
                      </button>
                      <button
                        className="glass-btn compact danger"
                        onClick={() => {
                          const next = sessions.filter((item) => item.id !== s.id);
                          setSessions(next);
                          try {
                            localStorage.setItem(STORAGE_KEYS.sessions, JSON.stringify(next));
                          } catch {
                            // Ignore
                          }
                          showToast('Session deleted');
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
        <div className="toast liquid-glass" role="status" aria-live="polite">
          {toastMsg}
        </div>
      )}
    </>
  );
}
