/**
 * ==============================================================================
 * Hand Gestures Control System — Web Serial Dashboard & Controller
 * Framework: Vanilla ES6 + MediaPipe Hands + Tesseract.js OCR + Web Serial API
 * Modes:
 *   Mode 1: Finger counter      -> MODE1:<0-5>
 *   Mode 2: Binary counter      -> MODE2:<5-bit binary>
 *   Mode 3: Brightness control  -> MODE3:<0-255>
 *   Mode 4: Alphabet recognizer -> MODE4:<A-Z> (Tesseract.js + optional LLM/Local)
 * ==============================================================================
 */

(() => {
  'use strict';

  // ============================================================================
  // DOM ELEMENT REFERENCES
  // ============================================================================
  const btnConnectSerial = document.getElementById('btnConnectSerial');
  const btnSerialText = document.getElementById('btnSerialText');
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const statusHost = document.getElementById('statusHost');
  const handTrackingStatus = document.getElementById('handTrackingStatus');
  const fpsDisplay = document.getElementById('fpsDisplay');

  const tabButtons = document.querySelectorAll('.tab-button');
  const modePanes = {
    1: document.getElementById('paneMode1'),
    2: document.getElementById('paneMode2'),
    3: document.getElementById('paneMode3'),
    4: document.getElementById('paneMode4')
  };

  const videoElement = document.getElementById('webcamVideo');
  const canvasElement = document.getElementById('outputCanvas');
  const canvasCtx = canvasElement.getContext('2d');
  const cameraFallback = document.getElementById('cameraFallback');
  const btnEnableCamera = document.getElementById('btnEnableCamera');
  const fallbackTitle = document.getElementById('fallbackTitle');
  const fallbackDesc = document.getElementById('fallbackDesc');

  // Mode 1 UI (Finger counter)
  const fingerCountDisplay = document.getElementById('fingerCountDisplay');
  const chipThumb = document.getElementById('chipThumb');
  const chipIndex = document.getElementById('chipIndex');
  const chipMiddle = document.getElementById('chipMiddle');
  const chipRing = document.getElementById('chipRing');
  const chipPinky = document.getElementById('chipPinky');
  const cmdMode1 = document.getElementById('cmdMode1');

  // Mode 2 UI (Binary counter)
  const binaryStringEl = document.getElementById('binaryStringDisplay');
  const binaryDecimalEl = document.getElementById('binaryDecimalDisplay');
  const binaryStatusEl = document.getElementById('binaryStatusText');
  const cmdMode2 = document.getElementById('cmdMode2');
  const binSegEls = [0, 1, 2, 3, 4].map(i => document.getElementById(`binSeg${i}`));
  const binChipEls = ['binChipThumb', 'binChipIndex', 'binChipMiddle', 'binChipRing', 'binChipPinky'].map(id => document.getElementById(id));
  const binRowEls = [0, 1, 2, 3, 4].map(i => document.getElementById(`binRow${i}`));
  const binBarEls = [0, 1, 2, 3, 4].map(i => document.getElementById(`binBar${i}`));
  const binValEls = [0, 1, 2, 3, 4].map(i => document.getElementById(`binVal${i}`));

  // Mode 3 UI (Brightness control / Pinch dimmer)
  const brightnessNumeric = document.getElementById('brightnessNumeric');
  const brightnessBar = document.getElementById('brightnessBar');
  const pinchDistanceVal = document.getElementById('pinchDistanceVal');
  const cmdMode3 = document.getElementById('cmdMode3');

  // Mode 4 UI (Alphabet recognizer / Air-Pen)
  const alphaCharCardEl = document.getElementById('alphaCharCard');
  const alphaSentCharEl = document.getElementById('alphaSentChar');
  const alphaRawMatchEl = document.getElementById('alphaRawMatch');
  const alphaSendBadgeEl = document.getElementById('alphaSendBadge');
  const alphaFeedbackLineEl = document.getElementById('alphaFeedbackLine');
  const alphaPenStatusEl = document.getElementById('alphaPenStatus');
  const alphaTextBufferEl = document.getElementById('alphaTextBuffer');
  const alphaMirrorXEl = document.getElementById('alphaMirrorX');
  const alphaEngineSelectEl = document.getElementById('alphaEngineSelect');
  const alphaApiConfigEl = document.getElementById('alphaApiConfig');
  const alphaApiKeyEl = document.getElementById('alphaApiKey');
  const alphaApiModelEl = document.getElementById('alphaApiModel');
  const alphaApiEndpointEl = document.getElementById('alphaApiEndpoint');
  const cmdMode4 = document.getElementById('cmdMode4');
  const airPenPad = document.getElementById('airPenPad');
  const airPenCtx = airPenPad ? airPenPad.getContext('2d') : null;

  // Virtual Hardware LEDs (0 to 4 - null-safe)
  const virtualLeds = [
    document.getElementById('led0'),
    document.getElementById('led1'),
    document.getElementById('led2'),
    document.getElementById('led3'),
    document.getElementById('led4')
  ].filter(Boolean);

  // ============================================================================
  // APPLICATION STATE
  // ============================================================================
  let currentMode = 1; // 1 = Finger, 2 = Binary, 3 = Brightness, 4 = Alphabet
  let isCameraActive = false;

  // Web Serial State
  let serialPort = null;
  let serialWriter = null;
  let serialReader = null;
  let isSerialConnected = false;

  // Mode 1 State (Finger counter - sends ONLY on count change)
  let lastFingerCount = -1;

  // Mode 2 State (Binary counter - sends ONLY on 5-bit pattern change)
  let lastBinaryStr = null;

  // Mode 3 State (Brightness control - throttled to ~10 messages/sec)
  let lastMode3Timestamp = 0;
  let lastSentBrightness = -1;
  const MODE3_THROTTLE_MS = 100;

  // Mode 4 State (Alphabet recognizer / Air-Pen)
  let strokes = [];
  let currentStroke = null;
  let isDrawing = false;
  let isRecognizing = false;
  let penUpTimestamp = 0;
  let palmSubmitCooldown = 0;
  let recognizedText = '';
  let smoothX = null;
  let smoothY = null;
  let lastOverlayText = '';
  let lastOverlayWasSerial = false;

  // Tesseract.js lazy worker
  let tesseractWorker = null;
  let tesseractWorkerPromise = null;

  // FPS calculation
  let frameCount = 0;
  let lastFpsUpdateTime = performance.now();

  // ============================================================================
  // WEB SERIAL CONNECTION MANAGEMENT
  // ============================================================================

  function updateConnectionUI(connected, label, detail) {
    isSerialConnected = connected;
    statusDot.className = 'status-dot ' + (connected ? 'connected' : 'disconnected');
    statusText.textContent = label;
    statusHost.textContent = detail;
    btnSerialText.textContent = connected ? 'Disconnect USB' : 'Connect USB Serial';
    btnConnectSerial.classList.toggle('connected', connected);
  }

  async function connectSerial() {
    if (!('serial' in navigator)) {
      alert('Web Serial API is not supported in this browser. Please use Google Chrome or Microsoft Edge on Desktop.');
      return;
    }

    if (isSerialConnected && serialPort) {
      await disconnectSerial();
      return;
    }

    try {
      serialPort = await navigator.serial.requestPort();
      await serialPort.open({ baudRate: 115200 });

      const textEncoder = new TextEncoderStream();
      textEncoder.readable.pipeTo(serialPort.writable);
      serialWriter = textEncoder.writable.getWriter();

      updateConnectionUI(true, 'Connected', 'USB Serial @ 115200');
      console.log('[Web Serial] Connected to ESP32 on USB port.');

      serialPort.addEventListener('disconnect', () => {
        disconnectSerial();
      });

      readSerialLoop();
    } catch (err) {
      console.warn('[Web Serial] Connection cancelled or error:', err);
      updateConnectionUI(false, 'Disconnected', '115200 Baud');
    }
  }

  async function disconnectSerial() {
    try {
      if (serialWriter) {
        await serialWriter.close();
        serialWriter = null;
      }
      if (serialReader) {
        await serialReader.cancel();
        serialReader = null;
      }
      if (serialPort) {
        await serialPort.close();
        serialPort = null;
      }
    } catch (e) {
      console.warn('[Web Serial] Close error:', e);
    }
    updateConnectionUI(false, 'Disconnected', '115200 Baud');
  }

  async function readSerialLoop() {
    try {
      while (serialPort && serialPort.readable) {
        const textDecoder = new TextDecoderStream();
        serialPort.readable.pipeTo(textDecoder.writable);
        serialReader = textDecoder.readable.getReader();
        while (true) {
          const { value, done } = await serialReader.read();
          if (done) break;
          if (value) {
            console.log('[ESP32 UART]', value.trim());
          }
        }
      }
    } catch (err) {
      console.log('[Web Serial] Reader stopped:', err);
    }
  }

  async function sendCommand(cmd) {
    if (serialWriter) {
      try {
        await serialWriter.write(cmd + '\n');
        return true;
      } catch (err) {
        console.warn('[Web Serial] Write error:', err);
        return false;
      }
    } else {
      console.log('[Controller (Not Connected)]', cmd);
      return false;
    }
  }

  function updateChannelMatrix(states, duties, fills) {
    for (let i = 0; i < 5; i++) {
      const rows = document.querySelectorAll(`.ch-row-${i}`);
      const vals = document.querySelectorAll(`.ch-val-${i}`);
      const bars = document.querySelectorAll(`.ch-bar-${i}`);
      const isActive = states[i];
      const dutyText = duties ? duties[i] : (isActive ? 'ON (100%)' : 'OFF');
      const fillPct = fills ? fills[i] : (isActive ? '100%' : '0%');

      rows.forEach(r => r.classList.toggle('active', !!isActive));
      vals.forEach(v => v.textContent = dutyText);
      bars.forEach(b => b.style.width = fillPct);
    }
  }

  btnConnectSerial.addEventListener('click', connectSerial);

  // ============================================================================
  // TAB / MODE SWITCHING
  // ============================================================================

  function setMode(mode) {
    currentMode = mode;

    lastFingerCount = -1;
    lastBinaryStr = null;
    lastSentBrightness = -1;

    tabButtons.forEach(btn => {
      const btnMode = parseInt(btn.getAttribute('data-mode'), 10);
      const isActive = btnMode === mode;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });

    Object.keys(modePanes).forEach(k => {
      if (modePanes[k]) {
        modePanes[k].classList.toggle('active', parseInt(k, 10) === mode);
      }
    });

    resetVirtualLeds();
    if (mode === 2) {
      updateMode2UI([0, 0, 0, 0, 0]);
    }
    if (mode === 4 && alphaEngineSelectEl && alphaEngineSelectEl.value === 'tesseract') {
      // Pre-warm Tesseract worker in the background when user opens Alphabet tab
      getTesseractWorker().catch(() => {});
    }
  }

  tabButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = parseInt(btn.getAttribute('data-mode'), 10);
      setMode(mode);
    });
  });

  // ============================================================================
  // VIRTUAL HARDWARE LED VISUALIZER
  // ============================================================================

  function resetVirtualLeds() {
    virtualLeds.forEach(led => {
      led.classList.remove('active');
      led.style.opacity = '1';
    });
    updateChannelMatrix(
      [false, false, false, false, false],
      ['OFF', 'OFF', 'OFF', 'OFF', 'OFF'],
      ['0%', '0%', '0%', '0%', '0%']
    );
    const statusEl = document.getElementById('counterStatusText');
    if (statusEl) {
      statusEl.textContent = 'All Outputs Inactive';
      statusEl.style.color = 'var(--dim)';
    }
    for (let i = 0; i < 5; i++) {
      const seg = document.getElementById(`seg${i}`);
      if (seg) seg.classList.remove('active');
    }
  }

  function setVirtualLedsBrightness(brightness) {
    const normalized = brightness / 255;
    virtualLeds.forEach(led => {
      if (brightness > 0) {
        led.classList.add('active');
        led.style.opacity = (0.2 + 0.8 * normalized).toFixed(2);
      } else {
        led.classList.remove('active');
        led.style.opacity = '1';
      }
    });
    const pct = Math.round((brightness / 255) * 100);
    const txt = brightness > 0 ? `${pct}% (${brightness})` : 'OFF (0%)';
    const fill = `${pct}%`;
    const isActive = brightness > 0;
    updateChannelMatrix(
      [isActive, isActive, isActive, isActive, isActive],
      [txt, txt, txt, txt, txt],
      [fill, fill, fill, fill, fill]
    );
  }

  function setVirtualLedsCount(count) {
    virtualLeds.forEach((led, i) => {
      led.classList.toggle('active', i < count);
      led.style.opacity = '1';
    });
    const states = [0, 1, 2, 3, 4].map(i => i < count);
    const duties = states.map(s => s ? 'ON (100%)' : 'OFF');
    const fills = states.map(s => s ? '100%' : '0%');
    updateChannelMatrix(states, duties, fills);

    const statusEl = document.getElementById('counterStatusText');
    if (statusEl) {
      statusEl.textContent = count === 0
        ? 'All Outputs Inactive'
        : count === 5
        ? 'All 5 Outputs Active'
        : `${count} of 5 Outputs Active`;
      statusEl.style.color = count > 0 ? 'var(--led-on)' : 'var(--dim)';
    }
    for (let i = 0; i < 5; i++) {
      const seg = document.getElementById(`seg${i}`);
      if (seg) seg.classList.toggle('active', i < count);
    }
  }

  // ============================================================================
  // GESTURE PROCESSING LOGIC
  // ============================================================================

  function landmarkDistance(p1, p2) {
    const dx = p1.x - p2.x;
    const dy = p1.y - p2.y;
    const dz = (p1.z || 0) - (p2.z || 0);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  function analyzeFingers(landmarks) {
    const wrist = landmarks[0];

    const isIndexExtended = landmarkDistance(landmarks[8], wrist) > landmarkDistance(landmarks[6], wrist) * 1.12;
    const isMiddleExtended = landmarkDistance(landmarks[12], wrist) > landmarkDistance(landmarks[10], wrist) * 1.12;
    const isRingExtended = landmarkDistance(landmarks[16], wrist) > landmarkDistance(landmarks[14], wrist) * 1.12;
    const isPinkyExtended = landmarkDistance(landmarks[20], wrist) > landmarkDistance(landmarks[18], wrist) * 1.12;
    const isThumbExtended = landmarkDistance(landmarks[4], landmarks[17]) > landmarkDistance(landmarks[3], landmarks[17]) * 1.15;

    return {
      thumb: isThumbExtended,
      index: isIndexExtended,
      middle: isMiddleExtended,
      ring: isRingExtended,
      pinky: isPinkyExtended
    };
  }

  /**
   * Mode 1: Finger counter (0–5)
   * Sends MODE1:<0-5> only on count change.
   */
  function handleMode1(fingers) {
    const count = Object.values(fingers).filter(Boolean).length;

    const updateChip = (chip, isExtended) => {
      if (!chip) return;
      chip.classList.toggle('extended', isExtended);
      const st = chip.querySelector('.finger-state');
      if (st) st.textContent = isExtended ? 'UP' : 'DOWN';
    };

    updateChip(chipThumb, fingers.thumb);
    updateChip(chipIndex, fingers.index);
    updateChip(chipMiddle, fingers.middle);
    updateChip(chipRing, fingers.ring);
    updateChip(chipPinky, fingers.pinky);

    if (fingerCountDisplay) fingerCountDisplay.textContent = count;
    if (cmdMode1) cmdMode1.textContent = `MODE1:${count}`;
    setVirtualLedsCount(count);

    if (count !== lastFingerCount) {
      lastFingerCount = count;
      sendCommand(`MODE1:${count}`);
    }
  }

  /**
   * Mode 2: Binary counter (5-bit [Thumb, Index, Middle, Ring, Pinky])
   * Sends MODE2:<xxxxx> only on bit-pattern change.
   */
  function updateMode2UI(bits) {
    const binaryStr = bits.join('');
    const decimalVal = parseInt(binaryStr, 2);
    const activeCount = bits.reduce((sum, b) => sum + b, 0);

    if (binaryStringEl) binaryStringEl.textContent = binaryStr;
    if (binaryDecimalEl) binaryDecimalEl.textContent = String(decimalVal);

    if (binaryStatusEl) {
      if (activeCount === 0) {
        binaryStatusEl.textContent = 'All Outputs Inactive';
      } else if (activeCount === 5) {
        binaryStatusEl.textContent = 'All 5 Outputs Active (31)';
      } else {
        binaryStatusEl.textContent = `${activeCount} Active · Value ${decimalVal}`;
      }
    }

    for (let i = 0; i < 5; i++) {
      const isOn = bits[i] === 1;
      if (binSegEls[i]) binSegEls[i].classList.toggle('active', isOn);
      if (binChipEls[i]) {
        binChipEls[i].classList.toggle('active', isOn);
        const stateSpan = binChipEls[i].querySelector('.finger-state');
        if (stateSpan) stateSpan.textContent = isOn ? 'UP' : 'DOWN';
      }
      if (binRowEls[i]) binRowEls[i].classList.toggle('active', isOn);
      if (binBarEls[i]) binBarEls[i].style.width = isOn ? '100%' : '0%';
      if (binValEls[i]) binValEls[i].textContent = isOn ? 'ON (100%)' : 'OFF';
    }
  }

  function handleMode2(fingers) {
    const bits = [
      fingers.thumb ? 1 : 0,
      fingers.index ? 1 : 0,
      fingers.middle ? 1 : 0,
      fingers.ring ? 1 : 0,
      fingers.pinky ? 1 : 0
    ];
    const binaryStr = bits.join('');
    updateMode2UI(bits);

    if (binaryStr !== lastBinaryStr) {
      lastBinaryStr = binaryStr;
      const cmd = `MODE2:${binaryStr}`;
      if (cmdMode2) cmdMode2.textContent = cmd;
      sendCommand(cmd);
    }
  }

  /**
   * Mode 3: Brightness control (Pinch dimmer, 0–255)
   * Sends MODE3:<0-255> throttled to ~10 messages/sec max.
   */
  function handleMode3(landmarks) {
    const thumbTip = landmarks[4];
    const indexTip = landmarks[8];
    const dist = landmarkDistance(thumbTip, indexTip);

    const MIN_DIST = 0.035;
    const MAX_DIST = 0.22;
    const normalized = Math.max(0, Math.min(1, (dist - MIN_DIST) / (MAX_DIST - MIN_DIST)));
    const brightness = Math.round(normalized * 255);
    const percentage = Math.round(normalized * 100);

    if (pinchDistanceVal) pinchDistanceVal.textContent = dist.toFixed(3);
    if (brightnessNumeric) brightnessNumeric.textContent = `${brightness} / 255 (${percentage}%)`;
    if (brightnessBar) brightnessBar.style.width = `${percentage}%`;
    if (cmdMode3) cmdMode3.textContent = `MODE3:${brightness}`;
    setVirtualLedsBrightness(brightness);

    const now = performance.now();
    if (now - lastMode3Timestamp >= MODE3_THROTTLE_MS) {
      if (brightness !== lastSentBrightness) {
        lastSentBrightness = brightness;
        lastMode3Timestamp = now;
        sendCommand(`MODE3:${brightness}`);
      }
    }
  }

  // ============================================================================
  // MODE 4: ALPHABET RECOGNIZER (TESSERACT.JS + OPTIONAL VISION LLM + LOCAL GRID)
  // ============================================================================

  const ENGINE_PRESETS = {
    tesseract: { endpoint: '', model: '', needsKey: false },
    local: { endpoint: '', model: '', needsKey: false },
    openrouter: {
      endpoint: 'https://openrouter.ai/api/v1/chat/completions',
      model: 'qwen/qwen2.5-vl-72b-instruct:free',
      needsKey: true
    },
    groq: {
      endpoint: 'https://api.groq.com/openai/v1/chat/completions',
      model: 'meta-llama/llama-4-scout-17b-16e-instruct',
      needsKey: true
    },
    ollama: {
      endpoint: 'http://localhost:11434/v1/chat/completions',
      model: 'qwen2.5vl',
      needsKey: false
    },
    custom: {
      endpoint: '',
      model: '',
      needsKey: true
    }
  };

  function syncEngineUI() {
    if (!alphaEngineSelectEl) return;
    const engine = alphaEngineSelectEl.value;
    const preset = ENGINE_PRESETS[engine] || ENGINE_PRESETS.tesseract;
    if (alphaApiConfigEl) {
      alphaApiConfigEl.style.display = (engine === 'tesseract' || engine === 'local') ? 'none' : 'flex';
    }
    if (alphaApiEndpointEl && preset.endpoint) alphaApiEndpointEl.value = preset.endpoint;
    if (alphaApiModelEl && preset.model) alphaApiModelEl.value = preset.model;
    try {
      localStorage.setItem('gestureled_alpha_engine', engine);
    } catch (_) {}
  }

  if (alphaEngineSelectEl) {
    try {
      const savedEngine = localStorage.getItem('gestureled_alpha_engine');
      if (savedEngine && ENGINE_PRESETS[savedEngine]) alphaEngineSelectEl.value = savedEngine;
      if (alphaApiKeyEl) alphaApiKeyEl.value = localStorage.getItem('gestureled_alpha_key') || '';
    } catch (_) {}

    syncEngineUI();
    alphaEngineSelectEl.addEventListener('change', syncEngineUI);
  }

  if (alphaApiKeyEl) {
    alphaApiKeyEl.addEventListener('input', () => {
      try {
        localStorage.setItem('gestureled_alpha_key', alphaApiKeyEl.value.trim());
      } catch (_) {}
    });
  }

  // Render strokes to a clean high-contrast black-on-white canvas
  function renderStrokesToImage(strokeList, size, paddingRatio = 0.2, lineWidth = 18) {
    const valid = strokeList.filter(s => s.length >= 2);
    if (valid.length === 0) return null;

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const s of valid) {
      for (const p of s) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }

    const w = Math.max(maxX - minX, 1e-4);
    const h = Math.max(maxY - minY, 1e-4);
    const box = size * (1 - paddingRatio * 2);
    const scale = box / Math.max(w, h);
    const ox = (size - w * scale) / 2 - minX * scale;
    const oy = (size - h * scale) / 2 - minY * scale;

    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const s of valid) {
      ctx.beginPath();
      ctx.moveTo(s[0].x * scale + ox, s[0].y * scale + oy);
      for (let i = 1; i < s.length; i++) {
        ctx.lineTo(s[i].x * scale + ox, s[i].y * scale + oy);
      }
      ctx.stroke();
    }
    return c;
  }

  // Lazy-init Tesseract.js worker (single-character mode PSM 10 + letter whitelist)
  async function getTesseractWorker() {
    if (tesseractWorker) return tesseractWorker;
    if (tesseractWorkerPromise) return tesseractWorkerPromise;

    if (typeof window.Tesseract === 'undefined') {
      throw new Error('Tesseract.js CDN not loaded (check internet connection)');
    }

    tesseractWorkerPromise = (async () => {
      if (alphaFeedbackLineEl) {
        alphaFeedbackLineEl.textContent = 'Loading Tesseract.js OCR model (first time only)...';
      }
      const worker = await window.Tesseract.createWorker('eng');
      await worker.setParameters({
        tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
        tessedit_pageseg_mode: '10'
      });
      tesseractWorker = worker;
      if (alphaFeedbackLineEl && !isRecognizing) {
        alphaFeedbackLineEl.textContent = 'Tesseract.js ready — Point Index to draw · Open Palm to send';
      }
      return worker;
    })();

    try {
      return await tesseractWorkerPromise;
    } catch (err) {
      tesseractWorkerPromise = null;
      throw err;
    }
  }

  async function recognizeWithTesseract(strokeList) {
    const imgCanvas = renderStrokesToImage(strokeList, 256, 0.2, 18);
    if (!imgCanvas) return null;

    const worker = await getTesseractWorker();
    const { data } = await worker.recognize(imgCanvas);
    const rawText = (data && data.text ? data.text : '').trim();
    const match = rawText.match(/[A-Za-z]/);
    if (!match) {
      throw new Error('Tesseract could not read a letter');
    }

    const confidence = Math.max(50, Math.min(99, Math.round(data.confidence || 75)));
    return {
      label: match[0],
      confidence,
      source: 'Tesseract'
    };
  }

  // 28x28 spatial grid matcher (fast offline fallback)
  const GRID_SIZE = 28;

  function strokesToGridVector(strokeList) {
    const c = renderStrokesToImage(strokeList, GRID_SIZE, 0.14, 2.6);
    if (!c) return null;
    const data = c.getContext('2d').getImageData(0, 0, GRID_SIZE, GRID_SIZE).data;
    const vec = new Float32Array(GRID_SIZE * GRID_SIZE);
    let norm = 0;
    for (let i = 0; i < vec.length; i++) {
      const v = (255 - data[i * 4]) / 255;
      vec[i] = v;
      norm += v * v;
    }
    const mag = Math.sqrt(norm) || 1;
    for (let i = 0; i < vec.length; i++) vec[i] /= mag;
    return vec;
  }

  function buildGridTemplates() {
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'.split('');
    const fonts = [
      '700 22px Inter, Arial, sans-serif',
      '500 22px Georgia, serif',
      'italic 600 22px Georgia, serif'
    ];
    const templates = [];
    const c = document.createElement('canvas');
    c.width = GRID_SIZE;
    c.height = GRID_SIZE;
    const ctx = c.getContext('2d');

    for (const ch of letters) {
      for (const font of fonts) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, GRID_SIZE, GRID_SIZE);
        ctx.fillStyle = '#000000';
        ctx.font = font;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(ch, GRID_SIZE / 2, GRID_SIZE / 2 + 1);

        const data = ctx.getImageData(0, 0, GRID_SIZE, GRID_SIZE).data;
        const vec = new Float32Array(GRID_SIZE * GRID_SIZE);
        let norm = 0;
        for (let i = 0; i < vec.length; i++) {
          const v = (255 - data[i * 4]) / 255;
          vec[i] = v;
          norm += v * v;
        }
        const mag = Math.sqrt(norm) || 1;
        for (let i = 0; i < vec.length; i++) vec[i] /= mag;
        templates.push({ label: ch, vec });
      }
    }
    return templates;
  }

  const GRID_TEMPLATES = buildGridTemplates();

  function recognizeOfflineGrid(strokeList) {
    const vec = strokesToGridVector(strokeList);
    if (!vec) return null;

    let bestLabel = null;
    let bestSim = -1;
    for (const tpl of GRID_TEMPLATES) {
      let dot = 0;
      for (let i = 0; i < vec.length; i++) dot += vec[i] * tpl.vec[i];
      if (dot > bestSim) {
        bestSim = dot;
        bestLabel = tpl.label;
      }
    }
    const confidence = Math.max(40, Math.min(99, Math.round(bestSim * 100)));
    return { label: bestLabel, confidence, source: 'Local' };
  }

  // Optional Open-Source Vision LLM API recognizer
  async function recognizeWithVisionLLM(strokeList) {
    const engine = alphaEngineSelectEl ? alphaEngineSelectEl.value : 'tesseract';
    if (engine === 'tesseract') return recognizeWithTesseract(strokeList);
    if (engine === 'local') return recognizeOfflineGrid(strokeList);

    const endpoint = alphaApiEndpointEl ? alphaApiEndpointEl.value.trim() : '';
    const model = alphaApiModelEl ? alphaApiModelEl.value.trim() : '';
    const apiKey = alphaApiKeyEl ? alphaApiKeyEl.value.trim() : '';
    const preset = ENGINE_PRESETS[engine] || {};

    if (!endpoint || !model) {
      throw new Error('Missing API endpoint or model name');
    }
    if (preset.needsKey && !apiKey) {
      throw new Error('Enter your API key first (or switch to Tesseract / Local)');
    }

    const imgCanvas = renderStrokesToImage(strokeList, 256, 0.16, 14);
    if (!imgCanvas) return null;
    const dataUrl = imgCanvas.toDataURL('image/png');

    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    if (engine === 'openrouter') {
      headers['HTTP-Referer'] = window.location.href;
      headers['X-Title'] = 'Hand Gestures Control System';
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 12,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'This image shows a single handwritten English alphabet letter (capital A-Z or small a-z) drawn with a finger in the air. Identify the letter and reply with ONLY that single letter (e.g. A or a). No words, no punctuation.'
              },
              {
                type: 'image_url',
                image_url: { url: dataUrl }
              }
            ]
          }
        ]
      })
    });

    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(`API ${res.status}: ${errTxt.slice(0, 80)}`);
    }

    const json = await res.json();
    const rawContent = json?.choices?.[0]?.message?.content?.trim() || '';
    const match = rawContent.match(/[A-Za-z]/);
    if (!match) {
      throw new Error(`Unexpected LLM reply: "${rawContent.slice(0, 30)}"`);
    }

    return {
      label: match[0],
      confidence: 99,
      source: engine.toUpperCase()
    };
  }

  function renderAirPenPad() {
    if (!airPenCtx || !airPenPad) return;
    const w = airPenPad.width;
    const h = airPenPad.height;
    airPenCtx.clearRect(0, 0, w, h);

    airPenCtx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
    airPenCtx.lineWidth = 1;
    airPenCtx.beginPath();
    airPenCtx.moveTo(10, h * 0.8);
    airPenCtx.lineTo(w - 10, h * 0.8);
    airPenCtx.stroke();

    const all = currentStroke ? [...strokes, currentStroke] : strokes;
    airPenCtx.strokeStyle = '#ec4899';
    airPenCtx.lineWidth = 4;
    airPenCtx.lineCap = 'round';
    airPenCtx.lineJoin = 'round';

    for (const s of all) {
      if (s.length < 2) continue;
      airPenCtx.beginPath();
      airPenCtx.moveTo(s[0].x * w, s[0].y * h);
      for (let i = 1; i < s.length; i++) {
        airPenCtx.lineTo(s[i].x * w, s[i].y * h);
      }
      airPenCtx.stroke();
    }
  }

  function clearStrokeOnly() {
    strokes = [];
    currentStroke = null;
    isDrawing = false;
    penUpTimestamp = 0;
    smoothX = null;
    smoothY = null;
    renderAirPenPad();
  }

  async function triggerAlphaRecognition() {
    if (isRecognizing) return;
    const all = currentStroke ? [...strokes, currentStroke] : strokes;
    if (all.length === 0) return;

    isRecognizing = true;
    const snapshot = all.map(s => s.map(p => ({ ...p })));
    clearStrokeOnly();

    if (alphaPenStatusEl) {
      alphaPenStatusEl.textContent = 'READING...';
      alphaPenStatusEl.classList.remove('drawing');
    }

    let match = null;
    try {
      match = await recognizeWithVisionLLM(snapshot);
    } catch (err) {
      console.warn('Primary OCR failed, falling back to Local grid:', err);
      if (alphaFeedbackLineEl) {
        alphaFeedbackLineEl.textContent = `Fallback (${err.message})`;
      }
      match = recognizeOfflineGrid(snapshot);
    } finally {
      isRecognizing = false;
    }

    if (!match || !match.label) return;

    const rawChar = match.label;
    const upperChar = rawChar.toUpperCase();
    const cmd = `MODE4:${upperChar}`;
    const timeStr = new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });

    if (alphaSentCharEl) alphaSentCharEl.textContent = upperChar;
    if (alphaRawMatchEl) {
      alphaRawMatchEl.textContent = rawChar === upperChar
        ? `${match.source}: ${rawChar} (${match.confidence}%)`
        : `${match.source}: ${rawChar} → ${upperChar} (${match.confidence}%)`;
    }

    recognizedText += upperChar;
    if (alphaTextBufferEl) alphaTextBufferEl.textContent = recognizedText || '—';
    if (cmdMode4) cmdMode4.textContent = cmd;

    const didSend = await sendCommand(cmd);

    if (alphaSendBadgeEl) {
      alphaSendBadgeEl.textContent = didSend ? `Sent "${upperChar}"` : `Queued (No USB)`;
      alphaSendBadgeEl.classList.toggle('sent', didSend);
      alphaSendBadgeEl.classList.toggle('queued', !didSend);
    }

    if (alphaFeedbackLineEl) {
      alphaFeedbackLineEl.textContent = didSend
        ? `[${timeStr}] ${match.source} sent "${upperChar}" (${cmd})`
        : `[${timeStr}] ${match.source} detected "${upperChar}" (${cmd}) — No USB`;
    }

    if (alphaCharCardEl) {
      alphaCharCardEl.classList.remove('flash');
      void alphaCharCardEl.offsetWidth;
      alphaCharCardEl.classList.add('flash');
      setTimeout(() => alphaCharCardEl.classList.remove('flash'), 700);
    }

    lastOverlayText = `last: ${upperChar} (${match.source})`;
    lastOverlayWasSerial = didSend;
  }

  function handleMode4(landmarks, fingers) {
    if (isRecognizing) return;

    const now = performance.now();
    const indexOnlyUp = fingers.index && !fingers.middle && !fingers.ring && !fingers.pinky;
    const openPalm = fingers.index && fingers.middle && fingers.ring && fingers.pinky;
    const isFist = !fingers.index && !fingers.middle && !fingers.ring && !fingers.pinky;

    const mirror = alphaMirrorXEl ? alphaMirrorXEl.checked : true;
    const rawTip = landmarks[8];
    const px = mirror ? (1 - rawTip.x) : rawTip.x;
    const py = rawTip.y;

    if (smoothX === null) {
      smoothX = px;
      smoothY = py;
    } else {
      smoothX = smoothX * 0.55 + px * 0.45;
      smoothY = smoothY * 0.55 + py * 0.45;
    }

    if (indexOnlyUp && now > palmSubmitCooldown) {
      if (!isDrawing) {
        isDrawing = true;
        currentStroke = [{ x: smoothX, y: smoothY, rawX: rawTip.x, rawY: rawTip.y }];
        penUpTimestamp = 0;
      } else if (currentStroke) {
        const lastPt = currentStroke[currentStroke.length - 1];
        const dist = Math.hypot(smoothX - lastPt.x, smoothY - lastPt.y);
        if (dist > 0.006) {
          currentStroke.push({ x: smoothX, y: smoothY, rawX: rawTip.x, rawY: rawTip.y });
        }
      }
      if (alphaPenStatusEl) {
        alphaPenStatusEl.textContent = 'DRAWING';
        alphaPenStatusEl.classList.add('drawing');
      }
      renderAirPenPad();
    } else {
      if (isDrawing) {
        if (currentStroke && currentStroke.length >= 2) {
          strokes.push(currentStroke);
        }
        currentStroke = null;
        isDrawing = false;
        penUpTimestamp = now;
        renderAirPenPad();
      }

      if (openPalm && strokes.length > 0) {
        palmSubmitCooldown = now + 700;
        triggerAlphaRecognition();
        return;
      }

      if (isFist && strokes.length > 0 && penUpTimestamp > 0 && now - penUpTimestamp > 500) {
        clearStrokeOnly();
        if (alphaPenStatusEl) {
          alphaPenStatusEl.textContent = 'CLEARED';
          alphaPenStatusEl.classList.remove('drawing');
        }
        return;
      }

      if (alphaPenStatusEl) {
        alphaPenStatusEl.textContent = openPalm ? 'SUBMITTING' : 'PEN UP';
        alphaPenStatusEl.classList.remove('drawing');
      }

      if (strokes.length > 0 && penUpTimestamp > 0 && now - penUpTimestamp > 1000) {
        triggerAlphaRecognition();
      }
    }
  }

  function drawMode4Overlay(ctx, landmarks) {
    const w = canvasElement.width;
    const h = canvasElement.height;

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 2;
    ctx.strokeRect(20, 20, w - 40, h - 76);

    const all = currentStroke ? [...strokes, currentStroke] : strokes;
    if (all.length > 0) {
      ctx.save();
      ctx.strokeStyle = '#ec4899';
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.shadowColor = 'rgba(236, 72, 153, 0.8)';
      ctx.shadowBlur = 10;

      for (const s of all) {
        if (s.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(s[0].rawX * w, s[0].rawY * h);
        for (let i = 1; i < s.length; i++) {
          ctx.lineTo(s[i].rawX * w, s[i].rawY * h);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    if (landmarks) {
      ctx.fillStyle = isDrawing ? '#ec4899' : '#f59e0b';
      ctx.beginPath();
      ctx.arc(landmarks[8].x * w, landmarks[8].y * h, isDrawing ? 10 : 7, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.fillRect(0, h - 44, w, 44);
    ctx.font = '600 16px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';

    const wordPreview = recognizedText ? recognizedText.slice(-18) : '...';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(wordPreview, 18, h - 22);

    if (lastOverlayText) {
      ctx.fillStyle = lastOverlayWasSerial ? '#4ade80' : '#fbbf24';
      const statusStr = lastOverlayWasSerial ? `${lastOverlayText} · SENT` : `${lastOverlayText} · NO USB`;
      const m = ctx.measureText(statusStr).width;
      ctx.fillText(statusStr, Math.max(180, w - m - 18), h - 22);
    }
  }

  // Wire Mode 4 (Alphabet) Buttons
  const btnRecognize = document.getElementById('btnAlphaRecognize');
  const btnClearStroke = document.getElementById('btnAlphaClearStroke');
  const btnSpace = document.getElementById('btnAlphaSpace');
  const btnBackspace = document.getElementById('btnAlphaBackspace');
  const btnClearText = document.getElementById('btnAlphaClearText');

  if (btnRecognize) btnRecognize.addEventListener('click', triggerAlphaRecognition);
  if (btnClearStroke) btnClearStroke.addEventListener('click', clearStrokeOnly);
  if (btnSpace) {
    btnSpace.addEventListener('click', () => {
      recognizedText += ' ';
      if (alphaTextBufferEl) alphaTextBufferEl.textContent = recognizedText || '—';
    });
  }
  if (btnBackspace) {
    btnBackspace.addEventListener('click', () => {
      recognizedText = recognizedText.slice(0, -1);
      if (alphaTextBufferEl) alphaTextBufferEl.textContent = recognizedText || '—';
    });
  }
  if (btnClearText) {
    btnClearText.addEventListener('click', () => {
      recognizedText = '';
      if (alphaTextBufferEl) alphaTextBufferEl.textContent = '—';
      if (alphaSentCharEl) alphaSentCharEl.textContent = '-';
      if (alphaRawMatchEl) alphaRawMatchEl.textContent = 'Draw A–Z / a–z';
      if (alphaSendBadgeEl) {
        alphaSendBadgeEl.textContent = 'Waiting';
        alphaSendBadgeEl.classList.remove('sent', 'queued');
      }
      if (alphaFeedbackLineEl) alphaFeedbackLineEl.textContent = 'Point Index to draw · Open Palm to recognize & send';
      if (cmdMode4) cmdMode4.textContent = 'MODE4:-';
      lastOverlayText = '';
    });
  }

  renderAirPenPad();

  // ============================================================================
  // MEDIAPIPE HANDS RESULTS HANDLER & DRAWING
  // ============================================================================

  function drawMinimalHandLandmarks(ctx, landmarks) {
    const connections = [
      [0, 1], [1, 2], [2, 3], [3, 4],
      [0, 5], [5, 6], [6, 7], [7, 8],
      [5, 9], [9, 10], [10, 11], [11, 12],
      [9, 13], [13, 14], [14, 15], [15, 16],
      [13, 17], [17, 18], [18, 19], [19, 20],
      [0, 17]
    ];

    const w = canvasElement.width;
    const h = canvasElement.height;
    const s = w / 640;

    ctx.lineCap = 'round';
    ctx.lineWidth = 2.8 * s;
    ctx.strokeStyle = '#2BFF00';
    connections.forEach(([i, j]) => {
      ctx.beginPath();
      ctx.moveTo(landmarks[i].x * w, landmarks[i].y * h);
      ctx.lineTo(landmarks[j].x * w, landmarks[j].y * h);
      ctx.stroke();
    });

    // Pinch caliper line in Mode 3 (Brightness control)
    if (currentMode === 3) {
      ctx.lineWidth = 2.8 * s;
      ctx.strokeStyle = '#FF0000';
      ctx.beginPath();
      ctx.moveTo(landmarks[4].x * w, landmarks[4].y * h);
      ctx.lineTo(landmarks[8].x * w, landmarks[8].y * h);
      ctx.stroke();
    }

    landmarks.forEach((pt, index) => {
      const isPinchPoint = (currentMode === 3 && (index === 4 || index === 8));
      const radius = isPinchPoint ? (4.8 * s) : (4.0 * s);

      ctx.beginPath();
      ctx.arc(pt.x * w, pt.y * h, radius, 0, 2 * Math.PI);
      ctx.fillStyle = '#FF0000';
      ctx.fill();
    });
  }

  function onResults(results) {
    frameCount++;
    const now = performance.now();
    if (now - lastFpsUpdateTime >= 1000) {
      fpsDisplay.textContent = `${frameCount} FPS`;
      frameCount = 0;
      lastFpsUpdateTime = now;
    }

    if (canvasElement.width !== videoElement.videoWidth || canvasElement.height !== videoElement.videoHeight) {
      canvasElement.width = videoElement.videoWidth || 640;
      canvasElement.height = videoElement.videoHeight || 480;
    }

    canvasCtx.save();
    canvasCtx.clearRect(0, 0, canvasElement.width, canvasElement.height);
    canvasCtx.drawImage(results.image, 0, 0, canvasElement.width, canvasElement.height);

    let activeLandmarks = null;

    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
      activeLandmarks = results.multiHandLandmarks[0];
      handTrackingStatus.textContent = 'Hand Tracked (1)';

      drawMinimalHandLandmarks(canvasCtx, activeLandmarks);

      const fingers = analyzeFingers(activeLandmarks);

      if (currentMode === 1) {
        handleMode1(fingers);
      } else if (currentMode === 2) {
        handleMode2(fingers);
      } else if (currentMode === 3) {
        handleMode3(activeLandmarks);
      } else if (currentMode === 4) {
        handleMode4(activeLandmarks, fingers);
      }
    } else {
      handTrackingStatus.textContent = 'No Hand Detected';

      if (currentMode === 2) {
        updateMode2UI([0, 0, 0, 0, 0]);
        if (lastBinaryStr !== '00000' && lastBinaryStr !== null) {
          lastBinaryStr = '00000';
          const cmd = 'MODE2:00000';
          if (cmdMode2) cmdMode2.textContent = cmd;
          sendCommand(cmd);
        }
      } else if (currentMode === 4) {
        if (isDrawing && currentStroke && currentStroke.length >= 2) {
          strokes.push(currentStroke);
          currentStroke = null;
          penUpTimestamp = now;
        }
        isDrawing = false;
        if (alphaPenStatusEl) {
          alphaPenStatusEl.textContent = 'NO HAND';
          alphaPenStatusEl.classList.remove('drawing');
        }
        if (strokes.length > 0 && penUpTimestamp > 0 && now - penUpTimestamp > 1000) {
          triggerAlphaRecognition();
        }
      }
    }

    if (currentMode === 4) {
      drawMode4Overlay(canvasCtx, activeLandmarks);
    }

    canvasCtx.restore();
  }

  // ============================================================================
  // CAMERA ACQUISITION & MEDIAPIPE INITIALIZATION
  // ============================================================================

  let handsInstance = null;

  function initMediaPipe() {
    handsInstance = new Hands({
      locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`
    });

    handsInstance.setOptions({
      maxNumHands: 1,
      modelComplexity: 1,
      minDetectionConfidence: 0.65,
      minTrackingConfidence: 0.65
    });

    handsInstance.onResults(onResults);
  }

  async function startCamera() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: 'user'
        },
        audio: false
      });

      videoElement.srcObject = stream;
      await videoElement.play();

      isCameraActive = true;
      cameraFallback.classList.add('hidden');

      const processLoop = async () => {
        if (isCameraActive && videoElement.readyState >= 2 && handsInstance) {
          try {
            await handsInstance.send({ image: videoElement });
          } catch (err) {
            console.error('[MediaPipe] Frame inference error:', err);
          }
        }
        if (isCameraActive) {
          requestAnimationFrame(processLoop);
        }
      };

      requestAnimationFrame(processLoop);
    } catch (err) {
      console.warn('[Camera] Access denied or error:', err);
      showCameraError(err);
    }
  }

  function showCameraError(err) {
    cameraFallback.classList.remove('hidden');
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      fallbackTitle.textContent = 'Camera Access Blocked';
      fallbackDesc.textContent = 'Camera permission was denied in your browser. Please allow camera permissions in site settings and click "Enable Camera" to begin gesture tracking.';
    } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      fallbackTitle.textContent = 'No Webcam Detected';
      fallbackDesc.textContent = 'No camera device was detected on your computer. Please connect a webcam and click "Enable Camera".';
    } else {
      fallbackTitle.textContent = 'Camera Unavailable';
      fallbackDesc.textContent = `Could not access video feed (${err.message || err.name}). Please check permissions and click "Enable Camera".`;
    }
  }

  btnEnableCamera.addEventListener('click', () => {
    startCamera();
  });

  // ============================================================================
  // APP BOOTSTRAP
  // ============================================================================

  window.addEventListener('DOMContentLoaded', () => {
    initMediaPipe();
    startCamera();
  });

})();