/* ============================================================
   FrostVoice — Real-Time Audio-to-Transcript Engine
   Developed by Vignesh Parmar
   ============================================================ */

(() => {
  'use strict';

  const STORAGE_KEYS = {
    settings: 'frostvoice_settings_v1',
    sessions: 'frostvoice_sessions_v1',
    theme: 'frostvoice_theme_v1',
    snow: 'frostvoice_snow_v1',
  };

  // ---------- DOM Cache ----------
  const el = {
    html: document.documentElement,
    snowCanvas: document.getElementById('snowCanvas'),
    waveCanvas: document.getElementById('waveCanvas'),
    statusPill: document.getElementById('statusPill'),
    statusText: document.getElementById('statusText'),
    compatBanner: document.getElementById('compatBanner'),
    snowToggleBtn: document.getElementById('snowToggleBtn'),
    themeToggleBtn: document.getElementById('themeToggleBtn'),
    historyBtn: document.getElementById('historyBtn'),
    settingsBtn: document.getElementById('settingsBtn'),
    openSettingsFromFile: document.getElementById('openSettingsFromFile'),

    tabMic: document.getElementById('tabMic'),
    tabFile: document.getElementById('tabFile'),
    micPanel: document.getElementById('micPanel'),
    filePanel: document.getElementById('filePanel'),

    recordBtn: document.getElementById('recordBtn'),
    recordTitle: document.getElementById('recordTitle'),
    recordHint: document.getElementById('recordHint'),
    pauseBtn: document.getElementById('pauseBtn'),
    saveSessionBtn: document.getElementById('saveSessionBtn'),
    sessionTimer: document.getElementById('sessionTimer'),
    micLevelLabel: document.getElementById('micLevelLabel'),

    dropzone: document.getElementById('dropzone'),
    audioFileInput: document.getElementById('audioFileInput'),
    selectedFileName: document.getElementById('selectedFileName'),
    audioPlayer: document.getElementById('audioPlayer'),
    transcribeFileBtn: document.getElementById('transcribeFileBtn'),

    langSelect: document.getElementById('langSelect'),
    autoPunctToggle: document.getElementById('autoPunctToggle'),
    fillerToggle: document.getElementById('fillerToggle'),
    timestampsToggle: document.getElementById('timestampsToggle'),
    autoScrollToggle: document.getElementById('autoScrollToggle'),

    wordCount: document.getElementById('wordCount'),
    wpmCount: document.getElementById('wpmCount'),
    confidenceScore: document.getElementById('confidenceScore'),
    charCount: document.getElementById('charCount'),

    searchInput: document.getElementById('searchInput'),
    searchCount: document.getElementById('searchCount'),
    copyBtn: document.getElementById('copyBtn'),
    exportBtn: document.getElementById('exportBtn'),
    exportMenu: document.getElementById('exportMenu'),
    clearBtn: document.getElementById('clearBtn'),

    transcriptScroll: document.getElementById('transcriptScroll'),
    emptyState: document.getElementById('emptyState'),
    segmentsList: document.getElementById('segmentsList'),
    interimCard: document.getElementById('interimCard'),
    interimText: document.getElementById('interimText'),

    settingsModal: document.getElementById('settingsModal'),
    apiKeyInput: document.getElementById('apiKeyInput'),
    whisperModelSelect: document.getElementById('whisperModelSelect'),
    vocabInput: document.getElementById('vocabInput'),
    saveSettingsBtn: document.getElementById('saveSettingsBtn'),

    historyModal: document.getElementById('historyModal'),
    historyList: document.getElementById('historyList'),
    toast: document.getElementById('toast'),
  };

  // ---------- App State ----------
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  const state = {
    isRecording: false,
    isPaused: false,
    shouldRestart: false,
    recognition: null,
    segments: [], // { id, text, startSec, endSec, confidence, alternatives: [] }
    selectedFile: null,
    audioCtx: null,
    analyser: null,
    mediaStream: null,
    waveRaf: null,
    timerInterval: null,
    elapsedMs: 0,
    startedAtMs: null,
    snowEnabled: true,
    toastTimer: null,
    settings: {
      apiKey: '',
      whisperModel: 'whisper-1',
      vocabRaw: 'vignesh farmer => Vignesh Parmar\nfrost voice => FrostVoice',
    },
  };

  // ---------- Utility Helpers ----------
  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.toast.classList.add('hidden'), 2600);
  }

  function setStatus(kind, label) {
    el.statusPill.className = 'status-pill liquid-pill' + (kind ? ` ${kind}` : '');
    el.statusText.textContent = label;
  }

  function formatHMS(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    const hrs = String(Math.floor(s / 3600)).padStart(2, '0');
    const mins = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const secs = String(s % 60).padStart(2, '0');
    return `${hrs}:${mins}:${secs}`;
  }

  function formatSrtTime(totalSeconds) {
    const msTotal = Math.max(0, Math.round(totalSeconds * 1000));
    const h = String(Math.floor(msTotal / 3600000)).padStart(2, '0');
    const m = String(Math.floor((msTotal % 3600000) / 60000)).padStart(2, '0');
    const s = String(Math.floor((msTotal % 60000) / 1000)).padStart(2, '0');
    const ms = String(msTotal % 1000).padStart(3, '0');
    return `${h}:${m}:${s},${ms}`;
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function parseVocabRules(raw) {
    return raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.includes('=>'))
      .map((line) => {
        const [from, ...rest] = line.split('=>');
        return { from: from.trim(), to: rest.join('=>').trim() };
      })
      .filter((r) => r.from.length > 0);
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function refineText(raw) {
    let text = raw.replace(/\s+/g, ' ').trim();
    if (!text) return '';

    if (el.fillerToggle.checked) {
      text = text
        .replace(/\b(um+|uh+|er+|ah+|hmm+|you know|like,)\b\s*/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
    }

    const rules = parseVocabRules(state.settings.vocabRaw);
    for (const rule of rules) {
      const re = new RegExp(`\\b${escapeRegex(rule.from)}\\b`, 'gi');
      text = text.replace(re, rule.to);
    }

    if (el.autoPunctToggle.checked && text.length > 0) {
      text = text.charAt(0).toUpperCase() + text.slice(1);
      if (!/[.!?।]$/.test(text)) {
        text += '.';
      }
    }

    return text;
  }

  function getCurrentElapsedSec() {
    if (state.isRecording && !state.isPaused && state.startedAtMs) {
      return (state.elapsedMs + (Date.now() - state.startedAtMs)) / 1000;
    }
    return state.elapsedMs / 1000;
  }

  // ---------- Persistence ----------
  function loadPersisted() {
    try {
      const savedTheme = localStorage.getItem(STORAGE_KEYS.theme);
      if (savedTheme === 'alpine' || savedTheme === 'glacier') {
        el.html.setAttribute('data-theme', savedTheme);
      }
      const savedSnow = localStorage.getItem(STORAGE_KEYS.snow);
      if (savedSnow === '0') {
        state.snowEnabled = false;
        el.snowToggleBtn.setAttribute('aria-pressed', 'false');
      }
      const savedSettings = JSON.parse(localStorage.getItem(STORAGE_KEYS.settings) || 'null');
      if (savedSettings) {
        state.settings = { ...state.settings, ...savedSettings };
      }
    } catch {
      // Ignore storage errors
    }
    el.apiKeyInput.value = state.settings.apiKey;
    el.whisperModelSelect.value = state.settings.whisperModel;
    el.vocabInput.value = state.settings.vocabRaw;
  }

  function saveSettings() {
    state.settings.apiKey = el.apiKeyInput.value.trim();
    state.settings.whisperModel = el.whisperModelSelect.value;
    state.settings.vocabRaw = el.vocabInput.value;
    try {
      localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(state.settings));
    } catch {
      // Ignore storage errors
    }
    closeModal('settingsModal');
    showToast('Settings saved locally');
  }

  function getSavedSessions() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEYS.sessions) || '[]');
    } catch {
      return [];
    }
  }

  function saveCurrentSession() {
    if (state.segments.length === 0) return;
    const sessions = getSavedSessions();
    const firstLine = state.segments[0].text.slice(0, 48);
    const entry = {
      id: Date.now(),
      title: firstLine + (state.segments[0].text.length > 48 ? '…' : ''),
      createdAt: new Date().toISOString(),
      language: el.langSelect.value,
      wordCount: countWords(),
      segments: state.segments,
    };
    sessions.unshift(entry);
    try {
      localStorage.setItem(STORAGE_KEYS.sessions, JSON.stringify(sessions.slice(0, 30)));
    } catch {
      showToast('Storage full — delete old sessions first');
      return;
    }
    showToast('Session saved to Archive');
  }

  // ---------- Metrics & Rendering ----------
  function getFullText() {
    return state.segments.map((s) => s.text).join(' ');
  }

  function countWords() {
    const txt = getFullText().trim();
    return txt ? txt.split(/\s+/).length : 0;
  }

  function updateMetrics() {
    const full = getFullText();
    const words = countWords();
    el.wordCount.textContent = String(words);
    el.charCount.textContent = `${full.length} chars`;

    const mins = getCurrentElapsedSec() / 60;
    const wpm = mins > 0.08 && words > 0 ? Math.round(words / mins) : 0;
    el.wpmCount.textContent = String(wpm);

    const confs = state.segments
      .map((s) => s.confidence)
      .filter((c) => typeof c === 'number' && c > 0);
    if (confs.length > 0) {
      const avg = Math.round((confs.reduce((a, b) => a + b, 0) / confs.length) * 100);
      el.confidenceScore.textContent = `${avg}%`;
    } else {
      el.confidenceScore.textContent = '—';
    }

    el.saveSessionBtn.disabled = state.segments.length === 0;
  }

  function highlightMatches(text, query) {
    const safe = escapeHtml(text);
    if (!query) return safe;
    const re = new RegExp(`(${escapeRegex(escapeHtml(query))})`, 'gi');
    return safe.replace(re, '<mark>$1</mark>');
  }

  function renderSegments() {
    const query = el.searchInput.value.trim();
    const hasSegments = state.segments.length > 0;
    el.emptyState.classList.toggle('hidden', hasSegments || state.isRecording);
    el.segmentsList.innerHTML = '';

    let matchCount = 0;

    state.segments.forEach((seg) => {
      const card = document.createElement('article');
      card.className = 'segment-card';
      card.dataset.id = seg.id;

      const matchesQuery = !query || seg.text.toLowerCase().includes(query.toLowerCase());
      if (query && !matchesQuery) {
        card.classList.add('dimmed');
      } else if (query && matchesQuery) {
        const re = new RegExp(escapeRegex(query), 'gi');
        matchCount += (seg.text.match(re) || []).length;
      }

      const confPct = typeof seg.confidence === 'number' && seg.confidence > 0
        ? Math.round(seg.confidence * 100)
        : null;
      const confClass = confPct === null ? '' : confPct >= 88 ? 'high' : confPct >= 70 ? 'mid' : 'low';

      const altHtml =
        seg.alternatives && seg.alternatives.length > 1
          ? `<div class="alternatives-row">
               <span class="alt-label">Alternates:</span>
               ${seg.alternatives
                 .slice(1, 3)
                 .map(
                   (alt, i) =>
                     `<button class="alt-chip" data-action="alt" data-alt-index="${i + 1}" title="Use this interpretation">${escapeHtml(alt)}</button>`
                 )
                 .join('')}
             </div>`
          : '';

      card.innerHTML = `
        <div class="segment-meta">
          <div class="meta-left">
            <span class="seg-time">${formatHMS(seg.startSec)}</span>
            ${confPct !== null ? `<span class="seg-conf ${confClass}">${confPct}% conf</span>` : ''}
          </div>
          <div class="seg-actions">
            <button class="seg-action-btn" data-action="copy" title="Copy line">Copy</button>
            <button class="seg-action-btn" data-action="delete" title="Delete line">Delete</button>
          </div>
        </div>
        <div class="segment-text" contenteditable="true" spellcheck="true" role="textbox" aria-label="Transcript segment">${highlightMatches(seg.text, query)}</div>
        ${altHtml}
      `;

      const textEl = card.querySelector('.segment-text');
      textEl.addEventListener('blur', () => {
        const updated = textEl.textContent.replace(/\s+/g, ' ').trim();
        if (updated !== seg.text) {
          seg.text = updated;
          updateMetrics();
        }
      });

      card.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;
        if (action === 'copy') {
          navigator.clipboard?.writeText(seg.text);
          showToast('Line copied');
        } else if (action === 'delete') {
          state.segments = state.segments.filter((s) => s.id !== seg.id);
          renderSegments();
          updateMetrics();
        } else if (action === 'alt') {
          const idx = Number(btn.dataset.altIndex);
          const chosen = seg.alternatives[idx];
          if (chosen) {
            const oldText = seg.text;
            seg.text = refineText(chosen);
            seg.alternatives[idx] = oldText;
            seg.alternatives[0] = seg.text;
            renderSegments();
            updateMetrics();
            showToast('Updated to alternate interpretation');
          }
        }
      });

      el.segmentsList.appendChild(card);
    });

    if (query) {
      el.searchCount.textContent = String(matchCount);
      el.searchCount.classList.remove('hidden');
    } else {
      el.searchCount.classList.add('hidden');
    }

    if (el.autoScrollToggle.checked) {
      el.transcriptScroll.scrollTop = el.transcriptScroll.scrollHeight;
    }
  }

  // ---------- Audio Visualizer (Web Audio API) ----------
  async function startAudioVisualizer() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.mediaStream = stream;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      state.audioCtx = new AudioCtx();
      const source = state.audioCtx.createMediaStreamSource(stream);
      state.analyser = state.audioCtx.createAnalyser();
      state.analyser.fftSize = 128;
      source.connect(state.analyser);
      drawWave();
    } catch {
      el.micLevelLabel.textContent = 'No viz';
      drawIdleWave();
    }
  }

  function stopAudioVisualizer() {
    if (state.waveRaf) cancelAnimationFrame(state.waveRaf);
    state.waveRaf = null;
    if (state.mediaStream) {
      state.mediaStream.getTracks().forEach((t) => t.stop());
      state.mediaStream = null;
    }
    if (state.audioCtx) {
      state.audioCtx.close().catch(() => {});
      state.audioCtx = null;
      state.analyser = null;
    }
    drawIdleWave();
  }

  function resizeWaveCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const rect = el.waveCanvas.getBoundingClientRect();
    el.waveCanvas.width = Math.max(1, Math.floor(rect.width * dpr));
    el.waveCanvas.height = Math.max(1, Math.floor(rect.height * dpr));
  }

  function drawIdleWave() {
    resizeWaveCanvas();
    const ctx = el.waveCanvas.getContext('2d');
    const w = el.waveCanvas.width;
    const h = el.waveCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const isLight = el.html.getAttribute('data-theme') === 'alpine';
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, isLight ? 'rgba(14,165,233,0.18)' : 'rgba(103,232,249,0.22)');
    grad.addColorStop(0.5, isLight ? 'rgba(99,102,241,0.48)' : 'rgba(103,232,249,0.62)');
    grad.addColorStop(1, isLight ? 'rgba(14,165,233,0.18)' : 'rgba(165,180,252,0.22)');

    ctx.strokeStyle = grad;
    ctx.lineWidth = Math.max(2, (window.devicePixelRatio || 1) * 1.8);
    ctx.beginPath();
    ctx.moveTo(0, h * 0.62);
    for (let x = 0; x <= w; x += 6) {
      const y = h * 0.62 + Math.sin(x * 0.025) * (h * 0.045);
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  function drawWave() {
    if (!state.analyser) return;
    resizeWaveCanvas();
    const ctx = el.waveCanvas.getContext('2d');
    const w = el.waveCanvas.width;
    const h = el.waveCanvas.height;
    const bufferLength = state.analyser.frequencyBinCount;
    const data = new Uint8Array(bufferLength);
    state.analyser.getByteFrequencyData(data);

    ctx.clearRect(0, 0, w, h);

    const avg = data.reduce((a, b) => a + b, 0) / bufferLength;
    el.micLevelLabel.textContent = state.isPaused
      ? 'Paused'
      : avg > 24
        ? 'Voice Active'
        : 'Listening';

    const barCount = 34;
    const gap = w * 0.012;
    const barW = (w - gap * (barCount - 1)) / barCount;
    const isLight = el.html.getAttribute('data-theme') === 'alpine';

    const grad = ctx.createLinearGradient(0, h, 0, 0);
    grad.addColorStop(0, isLight ? '#0284c7' : '#38bdf8');
    grad.addColorStop(0.65, isLight ? '#0ea5e9' : '#67e8f9');
    grad.addColorStop(1, isLight ? '#6366f1' : '#c7d2fe');
    ctx.fillStyle = grad;

    for (let i = 0; i < barCount; i++) {
      const val = state.isPaused ? 6 : data[Math.floor((i / barCount) * bufferLength * 0.78)] || 6;
      const norm = Math.max(0.06, val / 255);
      const barH = norm * (h * 0.56);
      const x = i * (barW + gap);
      const y = h * 0.88 - barH;
      const r = Math.min(barW / 2, 6);

      ctx.beginPath();
      ctx.roundRect(x, y, barW, barH, r);
      ctx.fill();
    }

    state.waveRaf = requestAnimationFrame(drawWave);
  }

  // ---------- Timer ----------
  function startTimer() {
    state.startedAtMs = Date.now();
    clearInterval(state.timerInterval);
    state.timerInterval = setInterval(() => {
      el.sessionTimer.textContent = formatHMS(getCurrentElapsedSec());
      updateMetrics();
    }, 500);
  }

  function pauseTimer() {
    if (state.startedAtMs) {
      state.elapsedMs += Date.now() - state.startedAtMs;
      state.startedAtMs = null;
    }
    clearInterval(state.timerInterval);
    el.sessionTimer.textContent = formatHMS(getCurrentElapsedSec());
  }

  // ---------- Real-Time Speech Recognition ----------
  function buildRecognition() {
    const rec = new SpeechRecognition();
    rec.lang = el.langSelect.value;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 3;

    rec.onstart = () => {
      setStatus('listening', state.isPaused ? 'Paused' : 'Listening Live');
    };

    rec.onresult = (event) => {
      if (state.isPaused) return;
      let interim = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const primary = result[0];
        if (!primary) continue;

        if (result.isFinal) {
          const alts = Array.from(result).map((r) => r.transcript.trim()).filter(Boolean);
          const cleaned = refineText(primary.transcript);
          if (cleaned) {
            const nowSec = getCurrentElapsedSec();
            const prevEnd = state.segments.length > 0 ? state.segments[state.segments.length - 1].endSec : 0;
            state.segments.push({
              id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              text: cleaned,
              startSec: Math.max(prevEnd, Math.max(0, nowSec - 2.5)),
              endSec: nowSec,
              confidence: typeof primary.confidence === 'number' ? primary.confidence : null,
              alternatives: alts,
            });
            renderSegments();
            updateMetrics();
          }
        } else {
          interim += primary.transcript;
        }
      }

      if (interim.trim()) {
        el.interimText.textContent = interim;
        el.interimCard.classList.remove('hidden');
        if (el.autoScrollToggle.checked) {
          el.transcriptScroll.scrollTop = el.transcriptScroll.scrollHeight;
        }
      } else {
        el.interimCard.classList.add('hidden');
      }
    };

    rec.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        state.shouldRestart = false;
        stopRecording();
        setStatus('error', 'Mic Blocked');
        showToast('Microphone permission denied. Please allow mic access in your browser.');
        return;
      }
      setStatus('error', `Error: ${event.error}`);
    };

    rec.onend = () => {
      if (state.shouldRestart && !state.isPaused) {
        try {
          rec.start();
        } catch {
          setTimeout(() => {
            if (state.shouldRestart && !state.isPaused) {
              try { rec.start(); } catch {}
            }
          }, 250);
        }
      } else if (!state.isRecording) {
        el.interimCard.classList.add('hidden');
      }
    };

    return rec;
  }

  function startRecording() {
    if (!SpeechRecognition) {
      showToast('Use Chrome, Edge, or Safari for live mic transcription.');
      return;
    }

    state.isRecording = true;
    state.isPaused = false;
    state.shouldRestart = true;
    state.recognition = buildRecognition();

    try {
      state.recognition.start();
    } catch {
      // May already be running
    }

    el.recordBtn.classList.add('recording');
    el.recordBtn.setAttribute('aria-label', 'Stop transcription');
    el.recordTitle.textContent = 'Listening… Tap to Stop';
    el.pauseBtn.disabled = false;
    el.pauseBtn.querySelector('span').textContent = 'Pause';
    el.emptyState.classList.add('hidden');
    setStatus('listening', 'Listening Live');
    startTimer();
    startAudioVisualizer();
  }

  function togglePause() {
    if (!state.isRecording) return;
    state.isPaused = !state.isPaused;
    if (state.isPaused) {
      pauseTimer();
      el.interimCard.classList.add('hidden');
      el.pauseBtn.querySelector('span').textContent = 'Resume';
      el.recordTitle.textContent = 'Paused — Tap to Stop';
      setStatus('paused', 'Paused');
      try { state.recognition?.stop(); } catch {}
    } else {
      startTimer();
      el.pauseBtn.querySelector('span').textContent = 'Pause';
      el.recordTitle.textContent = 'Listening… Tap to Stop';
      setStatus('listening', 'Listening Live');
      state.recognition = buildRecognition();
      try { state.recognition.start(); } catch {}
    }
  }

  function stopRecording() {
    state.isRecording = false;
    state.isPaused = false;
    state.shouldRestart = false;
    pauseTimer();

    if (state.recognition) {
      try { state.recognition.stop(); } catch {}
      state.recognition = null;
    }

    stopAudioVisualizer();
    el.recordBtn.classList.remove('recording');
    el.recordBtn.setAttribute('aria-label', 'Start real-time transcription');
    el.recordTitle.textContent = 'Tap to Start Listening';
    el.pauseBtn.disabled = true;
    el.pauseBtn.querySelector('span').textContent = 'Pause';
    el.interimCard.classList.add('hidden');
    el.micLevelLabel.textContent = 'Standby';
    setStatus('', 'Ready');
    renderSegments();
    updateMetrics();
  }

  // ---------- Audio File Transcription (OpenAI Whisper API) ----------
  function handleSelectedFile(file) {
    if (!file) return;
    state.selectedFile = file;
    el.selectedFileName.textContent = `${file.name} (${(file.size / 1048576).toFixed(2)} MB)`;
    el.selectedFileName.classList.remove('hidden');
    el.audioPlayer.src = URL.createObjectURL(file);
    el.audioPlayer.classList.remove('hidden');
    el.transcribeFileBtn.disabled = false;
  }

  async function transcribeUploadedFile() {
    if (!state.selectedFile) return;
    const key = state.settings.apiKey;
    if (!key) {
      openModal('settingsModal');
      showToast('Add your OpenAI API key to transcribe audio files');
      return;
    }

    el.transcribeFileBtn.disabled = true;
    const originalText = el.transcribeFileBtn.querySelector('span').textContent;
    el.transcribeFileBtn.querySelector('span').textContent = 'Transcribing…';
    setStatus('processing', 'Transcribing File');

    try {
      const formData = new FormData();
      formData.append('file', state.selectedFile);
      formData.append('model', state.settings.whisperModel);
      const langCode = el.langSelect.value.split('-')[0];
      if (langCode) formData.append('language', langCode);
      if (state.settings.whisperModel === 'whisper-1') {
        formData.append('response_format', 'verbose_json');
      }

      const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: formData,
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error?.message || `HTTP ${res.status}`);
      }

      const data = await res.json();
      state.segments = [];

      if (Array.isArray(data.segments) && data.segments.length > 0) {
        for (const seg of data.segments) {
          const text = refineText(seg.text || '');
          if (text) {
            state.segments.push({
              id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              text,
              startSec: seg.start || 0,
              endSec: seg.end || seg.start || 0,
              confidence: 0.98,
              alternatives: [text],
            });
          }
        }
      } else if (data.text) {
        state.segments.push({
          id: `${Date.now()}_file`,
          text: refineText(data.text),
          startSec: 0,
          endSec: el.audioPlayer.duration || 0,
          confidence: 0.98,
          alternatives: [data.text],
        });
      }

      renderSegments();
      updateMetrics();
      setStatus('', 'Complete');
      showToast('Audio file transcribed successfully');
    } catch (err) {
      setStatus('error', 'Failed');
      showToast(`Transcription error: ${err.message}`);
    } finally {
      el.transcribeFileBtn.disabled = false;
      el.transcribeFileBtn.querySelector('span').textContent = originalText;
    }
  }

  // ---------- Exports ----------
  function downloadFile(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportTranscript(format) {
    if (state.segments.length === 0) {
      showToast('Nothing to export yet');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);

    if (format === 'txt') {
      const content = state.segments
        .map((s) => (el.timestampsToggle.checked ? `[${formatHMS(s.startSec)}] ${s.text}` : s.text))
        .join('\n\n');
      downloadFile(content, `frostvoice-transcript-${stamp}.txt`, 'text/plain;charset=utf-8');
    } else if (format === 'srt') {
      const content = state.segments
        .map((s, i) => `${i + 1}\n${formatSrtTime(s.startSec)} --> ${formatSrtTime(Math.max(s.endSec, s.startSec + 1.5))}\n${s.text}`)
        .join('\n\n');
      downloadFile(content, `frostvoice-subtitles-${stamp}.srt`, 'text/plain;charset=utf-8');
    } else if (format === 'vtt') {
      const body = state.segments
        .map((s) => `${formatSrtTime(s.startSec).replace(',', '.')} --> ${formatSrtTime(Math.max(s.endSec, s.startSec + 1.5)).replace(',', '.')}\n${s.text}`)
        .join('\n\n');
      downloadFile(`WEBVTT\n\n${body}`, `frostvoice-subtitles-${stamp}.vtt`, 'text/vtt;charset=utf-8');
    } else if (format === 'json') {
      const payload = {
        app: 'FrostVoice',
        developer: 'Vignesh Parmar',
        language: el.langSelect.value,
        exportedAt: new Date().toISOString(),
        wordCount: countWords(),
        segments: state.segments,
      };
      downloadFile(JSON.stringify(payload, null, 2), `frostvoice-transcript-${stamp}.json`, 'application/json;charset=utf-8');
    }
    el.exportMenu.classList.add('hidden');
    showToast(`Exported as .${format}`);
  }

  // ---------- Modals & History ----------
  function openModal(id) {
    document.getElementById(id)?.classList.remove('hidden');
  }

  function closeModal(id) {
    document.getElementById(id)?.classList.add('hidden');
  }

  function renderHistory() {
    const sessions = getSavedSessions();
    if (sessions.length === 0) {
      el.historyList.innerHTML = '<p class="empty-history">No saved sessions yet. Record a transcript and hit Save.</p>';
      return;
    }

    el.historyList.innerHTML = sessions
      .map(
        (s) => `
        <div class="history-item" data-session-id="${s.id}">
          <div class="history-info">
            <strong>${escapeHtml(s.title)}</strong>
            <span>${new Date(s.createdAt).toLocaleString()} · ${s.wordCount} words · ${s.language}</span>
          </div>
          <div class="history-actions">
            <button class="glass-btn compact" data-h-action="load">Load</button>
            <button class="glass-btn compact danger" data-h-action="delete">Delete</button>
          </div>
        </div>`
      )
      .join('');
  }

  // ---------- Winter Snowfall Canvas ----------
  function initSnowfall() {
    const ctx = el.snowCanvas.getContext('2d');
    let width = 0;
    let height = 0;
    let flakes = [];

    function resize() {
      width = el.snowCanvas.width = window.innerWidth;
      height = el.snowCanvas.height = window.innerHeight;
      const count = Math.min(90, Math.floor((width * height) / 18000));
      flakes = Array.from({ length: count }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        r: Math.random() * 2.4 + 0.7,
        speed: Math.random() * 0.75 + 0.25,
        drift: Math.random() * 0.5 - 0.25,
        alpha: Math.random() * 0.55 + 0.2,
      }));
    }

    function step() {
      ctx.clearRect(0, 0, width, height);
      if (state.snowEnabled) {
        const rgb = getComputedStyle(el.html).getPropertyValue('--snow-color').trim() || '255, 255, 255';
        for (const f of flakes) {
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${rgb}, ${f.alpha})`;
          ctx.fill();

          f.y += f.speed;
          f.x += f.drift + Math.sin(f.y * 0.01) * 0.22;
          if (f.y > height + 6) {
            f.y = -6;
            f.x = Math.random() * width;
          }
          if (f.x > width + 6) f.x = -6;
          if (f.x < -6) f.x = width + 6;
        }
      }
      requestAnimationFrame(step);
    }

    window.addEventListener('resize', resize);
    resize();
    step();
  }

  // ---------- Specular Liquid Glass Pointer Sheen ----------
  function initGlassSheen() {
    document.addEventListener('pointermove', (e) => {
      document.querySelectorAll('.liquid-glass').forEach((card) => {
        const rect = card.getBoundingClientRect();
        const x = ((e.clientX - rect.left) / rect.width) * 100;
        const y = ((e.clientY - rect.top) / rect.height) * 100;
        card.style.setProperty('--mx', `${x}%`);
        card.style.setProperty('--my', `${y}%`);
      });
    }, { passive: true });
  }

  // ---------- Event Binding ----------
  function bindEvents() {
    el.recordBtn.addEventListener('click', () => {
      if (state.isRecording) stopRecording();
      else startRecording();
    });

    el.pauseBtn.addEventListener('click', togglePause);
    el.saveSessionBtn.addEventListener('click', saveCurrentSession);

    el.langSelect.addEventListener('change', () => {
      if (state.isRecording && !state.isPaused) {
        try { state.recognition?.stop(); } catch {}
        state.recognition = buildRecognition();
        try { state.recognition.start(); } catch {}
        showToast(`Switched language to ${el.langSelect.selectedOptions[0].textContent}`);
      }
    });

    el.timestampsToggle.addEventListener('change', () => {
      el.segmentsList.classList.toggle('hide-timestamps', !el.timestampsToggle.checked);
    });

    // Mode tabs
    [el.tabMic, el.tabFile].forEach((tab) => {
      tab.addEventListener('click', () => {
        const isMic = tab.dataset.mode === 'mic';
        el.tabMic.classList.toggle('active', isMic);
        el.tabFile.classList.toggle('active', !isMic);
        el.tabMic.setAttribute('aria-selected', String(isMic));
        el.tabFile.setAttribute('aria-selected', String(!isMic));
        el.micPanel.classList.toggle('hidden', !isMic);
        el.filePanel.classList.toggle('hidden', isMic);
      });
    });

    // Dropzone
    el.dropzone.addEventListener('click', () => el.audioFileInput.click());
    el.dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        el.audioFileInput.click();
      }
    });
    el.audioFileInput.addEventListener('change', (e) => handleSelectedFile(e.target.files[0]));
    el.dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      el.dropzone.classList.add('dragover');
    });
    el.dropzone.addEventListener('dragleave', () => el.dropzone.classList.remove('dragover'));
    el.dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      el.dropzone.classList.remove('dragover');
      handleSelectedFile(e.dataTransfer.files[0]);
    });
    el.transcribeFileBtn.addEventListener('click', transcribeUploadedFile);

    // Search & toolbar
    el.searchInput.addEventListener('input', renderSegments);

    el.copyBtn.addEventListener('click', () => {
      const full = getFullText();
      if (!full) return showToast('Nothing to copy yet');
      navigator.clipboard?.writeText(full);
      showToast('Full transcript copied');
    });

    el.exportBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isHidden = el.exportMenu.classList.toggle('hidden');
      el.exportBtn.setAttribute('aria-expanded', String(!isHidden));
    });

    el.exportMenu.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-export]');
      if (btn) exportTranscript(btn.dataset.export);
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.export-menu-wrap')) {
        el.exportMenu.classList.add('hidden');
        el.exportBtn.setAttribute('aria-expanded', 'false');
      }
    });

    el.clearBtn.addEventListener('click', () => {
      if (state.segments.length === 0) return;
      state.segments = [];
      state.elapsedMs = 0;
      el.sessionTimer.textContent = '00:00:00';
      renderSegments();
      updateMetrics();
      showToast('Transcript cleared');
    });

    // Theme & Snow
    el.themeToggleBtn.addEventListener('click', () => {
      const next = el.html.getAttribute('data-theme') === 'glacier' ? 'alpine' : 'glacier';
      el.html.setAttribute('data-theme', next);
      try { localStorage.setItem(STORAGE_KEYS.theme, next); } catch {}
      if (!state.isRecording) drawIdleWave();
      showToast(next === 'alpine' ? 'Alpine Frost theme' : 'Glacier Night theme');
    });

    el.snowToggleBtn.addEventListener('click', () => {
      state.snowEnabled = !state.snowEnabled;
      el.snowToggleBtn.setAttribute('aria-pressed', String(state.snowEnabled));
      try { localStorage.setItem(STORAGE_KEYS.snow, state.snowEnabled ? '1' : '0'); } catch {}
    });

    // Modals
    el.settingsBtn.addEventListener('click', () => openModal('settingsModal'));
    el.openSettingsFromFile.addEventListener('click', () => openModal('settingsModal'));
    el.saveSettingsBtn.addEventListener('click', saveSettings);
    el.historyBtn.addEventListener('click', () => {
      renderHistory();
      openModal('historyModal');
    });

    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });

    el.historyList.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-h-action]');
      if (!btn) return;
      const item = btn.closest('.history-item');
      const id = Number(item.dataset.sessionId);
      let sessions = getSavedSessions();
      const target = sessions.find((s) => s.id === id);
      if (!target) return;

      if (btn.dataset.hAction === 'load') {
        state.segments = target.segments || [];
        renderSegments();
        updateMetrics();
        closeModal('historyModal');
        showToast('Session loaded');
      } else if (btn.dataset.hAction === 'delete') {
        sessions = sessions.filter((s) => s.id !== id);
        try { localStorage.setItem(STORAGE_KEYS.sessions, JSON.stringify(sessions)); } catch {}
        renderHistory();
        showToast('Session deleted');
      }
    });

    // Spacebar shortcut
    document.addEventListener('keydown', (e) => {
      if (e.code !== 'Space') return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
      if (!el.micPanel.classList.contains('hidden')) {
        e.preventDefault();
        if (state.isRecording) stopRecording();
        else startRecording();
      }
    });

    window.addEventListener('resize', () => {
      if (!state.isRecording) drawIdleWave();
    });
  }

  // ---------- Init ----------
  function init() {
    loadPersisted();
    if (!SpeechRecognition) {
      el.compatBanner.classList.remove('hidden');
    }
    bindEvents();
    initSnowfall();
    initGlassSheen();
    drawIdleWave();
    updateMetrics();
  }

  init();
})();
