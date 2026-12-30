(() => {
  'use strict';

  const STORAGE_KEY = 'ye-pwa-prefs-v1';
  const SHORTCUTS = {
    ye: {
      label: 'Ye',
      speechText: 'De',
      displaySound: 'De!',
      audioUrl: './audio/de.mp3',
    },
    haha: {
      label: 'Haha',
      speechText: 'Ha ha',
      displaySound: 'Ha ha!',
      audioUrl: './audio/haha.mp3',
    },
    khong: {
      label: 'Không',
      speechText: 'Không',
      displaySound: 'Không!',
      audioUrl: './audio/khong.mp3',
    },
  };

  const els = {
    yeBtn: document.getElementById('yeBtn'),
    yeRing: document.getElementById('yeRing'),
    shortcutBtns: Array.from(document.querySelectorAll('.shortcut-trigger')),
    modeBtns: Array.from(document.querySelectorAll('.mode-btn')),
    ttsInput: document.getElementById('ttsInput'),
    speakBtn: document.getElementById('speakBtn'),
    stopBtn: document.getElementById('stopBtn'),
    clearBtn: document.getElementById('clearBtn'),
    voiceSelect: document.getElementById('voiceSelect'),
    voiceChip: document.getElementById('voiceChip'),
    rateRange: document.getElementById('rateRange'),
    rateVal: document.getElementById('rateVal'),
    pitchRange: document.getElementById('pitchRange'),
    pitchVal: document.getElementById('pitchVal'),
    offlineBadge: document.getElementById('offlineBadge'),
    offlineText: document.getElementById('offlineText'),
    feedback: document.getElementById('feedback'),
    installBanner: document.getElementById('installBanner'),
    installMsg: document.getElementById('installMsg'),
    installAction: document.getElementById('installAction'),
    installDismiss: document.getElementById('installDismiss'),
  };

  const hasSpeechApi =
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined';

  // Persisted user preferences
  const prefs = loadPrefs();
  let voices = [];
  let selectedVoice = null;
  let audioCtx = null;
  const audioStore = {
    ye: { raw: null, decoded: null, blobUrl: null },
    haha: { raw: null, decoded: null, blobUrl: null },
    khong: { raw: null, decoded: null, blobUrl: null },
  };
  let deferredInstallPrompt = null;

  function loadPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      return {
        mode: saved.mode || 'auto', // 'auto' | 'tts' | 'audio'
        voiceURI: saved.voiceURI || '',
        rate: typeof saved.rate === 'number' ? saved.rate : 1.0,
        pitch: typeof saved.pitch === 'number' ? saved.pitch : 1.0,
      };
    } catch {
      return { mode: 'auto', voiceURI: '', rate: 1.0, pitch: 1.0 };
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota / private mode errors
    }
  }

  function setFeedback(msg) {
    els.feedback.textContent = msg;
  }

  // ---- Offline Audio Buffers (instant zero-latency playback on Safari) ----
  async function preloadAllOfflineAudio() {
    await Promise.all(
      Object.entries(SHORTCUTS).map(async ([key, cfg]) => {
        try {
          const res = await fetch(cfg.audioUrl);
          if (!res.ok) return;
          const buf = await res.arrayBuffer();
          audioStore[key].raw = buf;
          const blob = new Blob([buf], { type: 'audio/mpeg' });
          audioStore[key].blobUrl = URL.createObjectURL(blob);
        } catch {
          // Will fall back to direct URL if needed
        }
      })
    );
  }

  function getAudioContext() {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) audioCtx = new Ctx();
    }
    return audioCtx;
  }

  function playBundledAudio(key) {
    const entry = audioStore[key];
    const cfg = SHORTCUTS[key];
    if (!entry || !cfg) return false;

    const ctx = getAudioContext();

    // Fast path: already decoded into AudioBuffer -> zero latency & overlapping taps work cleanly
    if (ctx && entry.decoded) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const src = ctx.createBufferSource();
      src.buffer = entry.decoded;
      src.playbackRate.value = Math.max(0.75, Math.min(1.4, prefs.rate));
      src.connect(ctx.destination);
      src.start(0);
      return true;
    }

    // First tap path: unlock AudioContext synchronously inside user gesture, then decode & play
    if (ctx && entry.raw) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      ctx.decodeAudioData(entry.raw.slice(0))
        .then((decoded) => {
          entry.decoded = decoded;
          const src = ctx.createBufferSource();
          src.buffer = decoded;
          src.playbackRate.value = Math.max(0.75, Math.min(1.4, prefs.rate));
          src.connect(ctx.destination);
          src.start(0);
        })
        .catch(() => playHtmlAudioFallback(key));
      return true;
    }

    return playHtmlAudioFallback(key);
  }

  function playHtmlAudioFallback(key) {
    const entry = audioStore[key];
    const cfg = SHORTCUTS[key];
    try {
      const audio = new Audio((entry && entry.blobUrl) || cfg.audioUrl);
      audio.playbackRate = Math.max(0.75, Math.min(1.4, prefs.rate));
      audio.play().catch(() => {});
      return true;
    } catch {
      return false;
    }
  }

  // ---- Web Speech API (Safari iOS/macOS offline TTS) ----
  function isVietnameseVoice(v) {
    return /^vi(-|_|$)/i.test(v.lang || '');
  }

  function sortVoices(list) {
    return [...list].sort((a, b) => {
      const aVi = isVietnameseVoice(a) ? 1 : 0;
      const bVi = isVietnameseVoice(b) ? 1 : 0;
      if (aVi !== bVi) return bVi - aVi;

      const aLocal = a.localService ? 1 : 0;
      const bLocal = b.localService ? 1 : 0;
      if (aLocal !== bLocal) return bLocal - aLocal;

      return (a.name || '').localeCompare(b.name || '');
    });
  }

  function pickBestVoice(sorted) {
    if (!sorted.length) return null;
    if (prefs.voiceURI) {
      const saved = sorted.find((v) => v.voiceURI === prefs.voiceURI);
      if (saved) return saved;
    }
    return (
      sorted.find((v) => isVietnameseVoice(v) && v.localService) ||
      sorted.find((v) => isVietnameseVoice(v)) ||
      sorted.find((v) => v.localService) ||
      sorted[0]
    );
  }

  function refreshVoices() {
    if (!hasSpeechApi) {
      els.voiceChip.textContent = 'Không có Web Speech API';
      els.voiceSelect.innerHTML = '<option value="">Trình duyệt không hỗ trợ TTS</option>';
      return;
    }

    const raw = window.speechSynthesis.getVoices() || [];
    if (!raw.length) {
      els.voiceChip.textContent = 'Đang tải giọng…';
      return;
    }

    voices = sortVoices(raw);
    selectedVoice = pickBestVoice(voices);

    els.voiceSelect.innerHTML = '';
    for (const v of voices) {
      const opt = document.createElement('option');
      opt.value = v.voiceURI;
      const tag = v.localService ? 'Offline' : 'Mạng';
      opt.textContent = `${v.name} (${v.lang}) · ${tag}`;
      if (selectedVoice && v.voiceURI === selectedVoice.voiceURI) {
        opt.selected = true;
      }
      els.voiceSelect.appendChild(opt);
    }

    if (selectedVoice) {
      const offlineTag = selectedVoice.localService ? 'Offline' : selectedVoice.lang;
      els.voiceChip.textContent = `${selectedVoice.name} · ${offlineTag}`;
    } else {
      els.voiceChip.textContent = 'Giọng mặc định (vi-VN)';
    }
  }

  /**
   * Speaks text synchronously inside a user gesture handler (required by iOS Safari).
   */
  function speakWithTts(text, { isShortcut = false } = {}) {
    if (!hasSpeechApi) {
      setFeedback('Trình duyệt không hỗ trợ Web Speech API.');
      return false;
    }

    const clean = (text || '').trim();
    if (!clean) {
      setFeedback('Nhập nội dung cần đọc trước nhé.');
      els.ttsInput.focus();
      return false;
    }

    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
      window.speechSynthesis.cancel();
    }

    const utter = new SpeechSynthesisUtterance(clean);
    if (selectedVoice) {
      utter.voice = selectedVoice;
      utter.lang = selectedVoice.lang || 'vi-VN';
    } else {
      utter.lang = 'vi-VN';
    }

    utter.rate = prefs.rate;
    utter.pitch = prefs.pitch;

    utter.onstart = () => {
      if (!isShortcut) {
        els.stopBtn.classList.remove('hidden');
        els.speakBtn.textContent = 'Đang đọc…';
      }
    };

    const resetUi = () => {
      els.stopBtn.classList.add('hidden');
      els.speakBtn.textContent = 'Đọc văn bản';
    };

    utter.onend = resetUi;
    utter.onerror = (e) => {
      resetUi();
      if (e.error && e.error !== 'canceled' && e.error !== 'interrupted') {
        setFeedback(`Không phát được TTS (${e.error}). Thử chuyển sang Audio offline.`);
      }
    };

    window.speechSynthesis.speak(utter);
    return true;
  }

  // ---- Shortcut Actions (Ye / Haha / Không) ----
  function animateShortcutPress(key) {
    const btn = els.shortcutBtns.find((b) => b.dataset.shortcut === key);
    if (btn) {
      btn.classList.add('is-pressed');
      setTimeout(() => btn.classList.remove('is-pressed'), 120);
    }

    if (key === 'ye' && els.yeRing) {
      els.yeRing.classList.remove('pulse');
      void els.yeRing.offsetWidth;
      els.yeRing.classList.add('pulse');
    }

    if (navigator.vibrate) {
      try {
        navigator.vibrate(15);
      } catch {}
    }
  }

  function triggerShortcut(key) {
    const cfg = SHORTCUTS[key];
    if (!cfg) return;

    animateShortcutPress(key);

    const hasLocalViTts = hasSpeechApi && selectedVoice && isVietnameseVoice(selectedVoice);

    if (prefs.mode === 'audio') {
      playBundledAudio(key);
      setFeedback(`Phát “${cfg.displaySound}” (Audio offline)`);
      return;
    }

    if (prefs.mode === 'tts') {
      const ok = speakWithTts(cfg.speechText, { isShortcut: true });
      if (ok) setFeedback(`Safari TTS đọc “${cfg.speechText}”`);
      return;
    }

    // Auto mode: use native Vietnamese TTS if installed, otherwise instant offline audio clip
    if (hasLocalViTts) {
      speakWithTts(cfg.speechText, { isShortcut: true });
      setFeedback(`“${cfg.displaySound}” (${selectedVoice.name})`);
    } else {
      playBundledAudio(key);
      setFeedback(`“${cfg.displaySound}” (Audio offline tích hợp sẵn)`);
    }
  }

  // ---- Mode & Settings Sync ----
  function syncModeButtons() {
    els.modeBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === prefs.mode);
    });
  }

  function syncSliders() {
    els.rateRange.value = String(prefs.rate);
    els.rateVal.textContent = `${prefs.rate.toFixed(2).replace(/\.00$/, '.0')}x`;
    els.pitchRange.value = String(prefs.pitch);
    els.pitchVal.textContent = prefs.pitch.toFixed(2).replace(/\.00$/, '.0');
  }

  // ---- PWA Service Worker & Offline Badge ----
  function updateNetworkStatus(swReady) {
    const online = navigator.onLine;
    if (swReady) {
      els.offlineBadge.classList.add('ready');
      els.offlineText.textContent = online ? 'Sẵn sàng offline' : 'Đang chạy offline';
    } else {
      els.offlineBadge.classList.remove('ready');
      els.offlineText.textContent = online ? 'Trực tuyến' : 'Ngoại tuyến';
    }
  }

  function initServiceWorker() {
    if (!('serviceWorker' in navigator)) {
      updateNetworkStatus(false);
      return;
    }

    navigator.serviceWorker
      .register('./sw.js')
      .then(() => navigator.serviceWorker.ready)
      .then(() => updateNetworkStatus(true))
      .catch(() => updateNetworkStatus(false));

    window.addEventListener('online', () => {
      updateNetworkStatus(Boolean(navigator.serviceWorker.controller));
    });
    window.addEventListener('offline', () => {
      updateNetworkStatus(Boolean(navigator.serviceWorker.controller));
    });
  }

  // ---- Safari iOS / Chrome PWA Install Prompt ----
  function initInstallHint() {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
    if (isStandalone) return;

    const ua = navigator.userAgent || '';
    const isIOS = /iP(hone|ad|od)/i.test(ua);
    const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|Chrome/i.test(ua);

    if (isIOS && isSafari) {
      els.installMsg.innerHTML =
        '<strong>Cài offline trên Safari:</strong> bấm <strong>Chia sẻ (↑)</strong> → <strong>Thêm vào Màn hình chính</strong>.';
      els.installBanner.classList.remove('hidden');
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      els.installMsg.innerHTML =
        '<strong>Cài app PWA</strong> để mở ngay không cần mạng.';
      els.installAction.classList.remove('hidden');
      els.installBanner.classList.remove('hidden');
    });

    els.installAction.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      els.installBanner.classList.add('hidden');
    });

    els.installDismiss.addEventListener('click', () => {
      els.installBanner.classList.add('hidden');
    });
  }

  // ---- Event Listeners ----
  els.shortcutBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      triggerShortcut(btn.dataset.shortcut);
    });
  });

  els.modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      prefs.mode = btn.dataset.mode;
      savePrefs();
      syncModeButtons();
      setFeedback(
        prefs.mode === 'audio'
          ? 'Các nút shortcut dùng Audio offline tích hợp sẵn.'
          : prefs.mode === 'tts'
            ? 'Các nút shortcut dùng Safari Text-to-Speech.'
            : 'Chế độ tự động: ưu tiên giọng Việt trên máy, tự dự phòng Audio offline.'
      );
    });
  });

  els.speakBtn.addEventListener('click', () => {
    speakWithTts(els.ttsInput.value);
  });

  els.stopBtn.addEventListener('click', () => {
    if (hasSpeechApi) window.speechSynthesis.cancel();
    els.stopBtn.classList.add('hidden');
    els.speakBtn.textContent = 'Đọc văn bản';
  });

  els.clearBtn.addEventListener('click', () => {
    els.ttsInput.value = '';
    els.ttsInput.focus();
  });

  els.ttsInput.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      speakWithTts(els.ttsInput.value);
    }
  });

  // Keyboard shortcuts when not typing in inputs: Space/1 = Ye, 2 = Haha, 3 = Không
  document.addEventListener('keydown', (e) => {
    if (['TEXTAREA', 'INPUT', 'SELECT', 'BUTTON'].includes(document.activeElement?.tagName)) {
      return;
    }
    if (e.code === 'Space' || e.key === '1') {
      e.preventDefault();
      triggerShortcut('ye');
    } else if (e.key === '2') {
      e.preventDefault();
      triggerShortcut('haha');
    } else if (e.key === '3') {
      e.preventDefault();
      triggerShortcut('khong');
    }
  });

  els.voiceSelect.addEventListener('change', () => {
    prefs.voiceURI = els.voiceSelect.value;
    selectedVoice = voices.find((v) => v.voiceURI === prefs.voiceURI) || null;
    if (selectedVoice) {
      const offlineTag = selectedVoice.localService ? 'Offline' : selectedVoice.lang;
      els.voiceChip.textContent = `${selectedVoice.name} · ${offlineTag}`;
    }
    savePrefs();
  });

  els.rateRange.addEventListener('input', () => {
    prefs.rate = parseFloat(els.rateRange.value);
    syncSliders();
    savePrefs();
  });

  els.pitchRange.addEventListener('input', () => {
    prefs.pitch = parseFloat(els.pitchRange.value);
    syncSliders();
    savePrefs();
  });

  // ---- Init ----
  syncModeButtons();
  syncSliders();
  preloadAllOfflineAudio();
  initServiceWorker();
  initInstallHint();

  if (hasSpeechApi) {
    refreshVoices();
    window.speechSynthesis.addEventListener('voiceschanged', refreshVoices);
    let tries = 0;
    const poll = setInterval(() => {
      tries += 1;
      if (voices.length > 0 || tries >= 8) {
        clearInterval(poll);
        return;
      }
      refreshVoices();
    }, 250);
  } else {
    refreshVoices();
  }
})();
