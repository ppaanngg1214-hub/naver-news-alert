// VISION TRACKING HUD — main controller: source management, mode switching, render loop, export tools

import {
  clamp, expSmooth, fmtElapsed, fmtMMSS, fmtWallTime, pad2, stampName, downloadBlob, downloadText, toCsv,
} from './utils.js';
import { FaceSignalTracker, NV_FILTER } from './face-core.js';
import { FaceDemo } from './face-demo.js';
import { FaceReal, coverTransform } from './face-real.js';
import { RuleEngine, RULES, MotionLog } from './motion-core.js';
import { MotionDemo } from './motion-demo.js';
import { MotionReal } from './motion-real.js';
import { drawRadar, resetRadarState } from './radar.js';
import { TimelineChart, Sparkline } from './charts.js';
import { UI } from './ui.js';

// ─────────────────────────────────────────────────────────────
// Canvas helper (DPR-aware, auto resize)
// ─────────────────────────────────────────────────────────────
class CanvasView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.W = 0;
    this.H = 0;
    this.dpr = 1;
    this.resize();
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(() => this.resize());
      this._ro.observe(canvas);
    }
  }
  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) {
      this.W = 0;
      this.H = 0;
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bw = Math.max(1, Math.round(rect.width * dpr));
    const bh = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
    this.dpr = dpr;
    this.W = rect.width;
    this.H = rect.height;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
}

// ─────────────────────────────────────────────────────────────
// Global state
// ─────────────────────────────────────────────────────────────
const state = {
  mode: 'face', // face | motion
  source: 'demo', // demo | camera | video
  facing: 'user',
  night: false,
  live: false,
  videoName: '',
  bootAt: performance.now(),
  recording: false,
  recMode: 'face',
  recStartAt: 0,
  recSecs: 0,
  seeking: false,
};

const videoEl = document.getElementById('mediaVideo');

let faceView; let timelineView; let motionView; let radarView; let sparkView;

// Shared core objects
const faceEvents = [];
const motionEvents = [];
const faceTracker = new FaceSignalTracker((ev) => pushEvent('face', ev));
const faceDemo = new FaceDemo();
const faceReal = new FaceReal();
const engine = new RuleEngine();
const motionLog = new MotionLog((ev) => pushEvent('motion', ev));
const motionDemo = new MotionDemo(engine);
const motionReal = new MotionReal(engine);
const timeline = new TimelineChart();
const spark = new Sparkline();

const overlayKeys = { face: null, motion: null };

let camStream = null;
let videoObjectUrl = null;
let sourceGen = 0;
let recorder = null;
let recChunks = [];
let recMime = '';
let lastRuntimeErrAt = 0;

function pushEvent(mode, ev) {
  const arr = mode === 'face' ? faceEvents : motionEvents;
  const rec = {
    time: fmtWallTime(),
    elapsed: (performance.now() - state.bootAt) / 1000,
    kind: ev.kind || 'EVT',
    sev: ev.sev || 'info',
    text: ev.text || '',
    plain: String(ev.text || '').replace(/<[^>]+>/g, ''),
  };
  arr.push(rec);
  if (arr.length > 400) arr.shift();
  UI.addLog(mode, rec, rec.time, arr.length);
}

function reportRuntimeError(err) {
  const msg = err && (err.message || String(err));
  if (window.__HUD_ERRORS__) window.__HUD_ERRORS__.push('runtime: ' + msg);
  console.error(err);
  const now = performance.now();
  if (now - lastRuntimeErrAt > 5000) {
    lastRuntimeErrAt = now;
    UI.banner('런타임 오류: ' + msg);
  }
}

// ─────────────────────────────────────────────────────────────
// Video frame drawing (cover fit)
// ─────────────────────────────────────────────────────────────
function drawVideoFrame(view) {
  const { ctx, W, H } = view;
  if (W < 1 || H < 1) return;
  ctx.fillStyle = '#04070c';
  ctx.fillRect(0, 0, W, H);
  const v = videoEl;
  if (!v || v.readyState < 2 || !v.videoWidth) return;
  const T = coverTransform(v.videoWidth, v.videoHeight, W, H);
  try {
    ctx.drawImage(v, T.dx, T.dy, T.dw, T.dh);
  } catch (e) {
    /* frame not ready */
  }
}

// ─────────────────────────────────────────────────────────────
// Overlay sync
// ─────────────────────────────────────────────────────────────
function setOverlayOnce(mode, stateName, opts = {}) {
  const key = stateName + '|' + (opts.title || '');
  if (overlayKeys[mode] === key) return;
  overlayKeys[mode] = key;
  UI.setOverlay(mode, stateName, opts);
}

function syncFaceOverlay(m) {
  if (state.mode !== 'face') return;
  if (state.source === 'demo') {
    setOverlayOnce('face', 'hidden');
    UI.setNoSubject(false);
    return;
  }
  if (faceReal.status === 'loading' || faceReal.status === 'idle') {
    setOverlayOnce('face', 'loading', {
      title: '얼굴 478점 모델 로딩 중…',
      sub: 'MediaPipe FaceLandmarker · WASM 런타임과 478점 메시 모델을 CDN에서 내려받는 중입니다. (최초 1회, 수 초 소요)',
      tag: 'MODEL INITIALIZING',
    });
    UI.setNoSubject(false);
    return;
  }
  if (faceReal.status === 'error') {
    setOverlayOnce('face', 'error', {
      title: '얼굴 추적 모델을 불러오지 못했습니다',
      sub: `원인: ${faceReal.error || '네트워크 또는 브라우저 제한'} · 다시 시도하거나 데모 모드로 전환해 주세요.`,
    });
    UI.setNoSubject(false);
    return;
  }
  if (!videoEl.readyState || videoEl.readyState < 2 || !videoEl.videoWidth) {
    setOverlayOnce('face', 'waiting', {
      title: state.source === 'camera' ? '카메라 스트림 대기 중…' : '영상 프레임 대기 중…',
      sub: state.source === 'camera' ? '권한을 허용하면 곧 실시간 분석이 시작됩니다.' : '영상을 재생하면 프레임 단위로 분석합니다.',
    });
    UI.setNoSubject(false);
    return;
  }
  setOverlayOnce('face', 'hidden');
  UI.setNoSubject(!m.hasData);
}

function syncMotionOverlay(m) {
  if (state.mode !== 'motion') return;
  if (state.source === 'demo') {
    setOverlayOnce('motion', 'hidden');
    return;
  }
  if (motionReal.status === 'loading' || motionReal.status === 'idle') {
    setOverlayOnce('motion', 'loading', {
      title: '객체 탐지 모델 로딩 중…',
      sub: 'TensorFlow.js + COCO-SSD(lite_mobilenet_v2) 모델을 CDN에서 내려받는 중입니다. (최초 1회, 수 초 소요)',
      tag: 'MODEL INITIALIZING',
    });
    return;
  }
  if (motionReal.status === 'error') {
    setOverlayOnce('motion', 'error', {
      title: '객체 탐지 모델을 불러오지 못했습니다',
      sub: `원인: ${motionReal.error || '네트워크 또는 브라우저 제한'} · 다시 시도하거나 데모 모드로 전환해 주세요.`,
    });
    return;
  }
  if (!videoEl.readyState || videoEl.readyState < 2 || !videoEl.videoWidth) {
    setOverlayOnce('motion', 'waiting', {
      title: state.source === 'camera' ? '카메라 스트림 대기 중…' : '영상 프레임 대기 중…',
      sub: state.source === 'camera' ? '권한을 허용하면 곧 객체 추적이 시작됩니다.' : '영상을 재생하면 객체 탐지·추적을 시작합니다.',
    });
    return;
  }
  setOverlayOnce('motion', 'hidden');
}

// ─────────────────────────────────────────────────────────────
// Source management
// ─────────────────────────────────────────────────────────────
function stopCamera() {
  if (camStream) {
    camStream.getTracks().forEach((t) => {
      try { t.stop(); } catch (e) { /* noop */ }
    });
    camStream = null;
  }
  if (videoEl.srcObject) videoEl.srcObject = null;
}

function pauseVideo() {
  try { videoEl.pause(); } catch (e) { /* noop */ }
}

function resetSessionData() {
  faceTracker.reset();
  faceDemo.reset();
  faceReal.reset();
  timeline.clear();
  faceEvents.length = 0;
  UI.clearLog('face');
  motionLog.reset();
  engine.reset();
  motionDemo.reset();
  motionReal.reset();
  spark.clear();
  resetRadarState();
  motionEvents.length = 0;
  UI.clearLog('motion');
  overlayKeys.face = null;
  overlayKeys.motion = null;
  UI._rosterHtml = null;
}

function applySourceUI() {
  const src = state.source;
  const e = UI.els;
  e.btnDemo.classList.toggle('active', src === 'demo');
  e.btnCamera.classList.toggle('active', src === 'camera');
  e.btnCameraText.textContent = src === 'camera' ? '카메라 중지' : '카메라 시작';
  e.btnFlip.hidden = src !== 'camera';
  e.btnFlipText.textContent = state.facing === 'user' ? '후면' : '전면';
  e.btnNight.classList.toggle('active', state.night);
  e.videoControls.hidden = src !== 'video';
  e.faceStage.classList.toggle('night', state.night);
  e.motionStage.classList.toggle('night', state.night);

  if (src === 'demo') {
    UI.setSourceChip('DEMO FEED', 'cyan');
    UI.setFeedLabels('face', 'DEMO FEED · SYNTHETIC MESH', null);
    UI.setFeedLabels('motion', 'DEMO STREET · SIMULATED FEED', 'GROUND TRACKER · 1.7m REF');
    UI.setSourceNote('데모 피드 · 모델 다운로드·카메라 권한 없이 즉시 동작합니다. 모든 처리는 이 브라우저 안에서만 실행됩니다.');
  } else if (src === 'camera') {
    const label = state.facing === 'user' ? 'LIVE CAM · FRONT CAMERA' : 'LIVE CAM · REAR CAMERA';
    UI.setSourceChip(state.facing === 'user' ? 'LIVE CAM · FRONT' : 'LIVE CAM · REAR', 'crimson');
    UI.setFeedLabels('face', label, null);
    UI.setFeedLabels('motion', label, 'COCO-SSD · GROUND TRACKER');
    UI.setSourceNote('실시간 카메라 분석 · 프레임은 기기 밖으로 나가지 않으며 이 브라우저 안에서만 처리됩니다.');
  } else {
    const label = `VIDEO · ${(state.videoName || 'LOCAL FILE').slice(0, 42)}`;
    UI.setSourceChip('VIDEO FILE', 'purple');
    UI.setFeedLabels('face', label, null);
    UI.setFeedLabels('motion', label, 'COCO-SSD · GROUND TRACKER');
    UI.setSourceNote('업로드 영상 프레임 분석 · 파일은 서버로 전송되지 않고 이 브라우저 메모리에서만 읽힙니다.');
  }
  UI.setNoSubject(false);
}

function ensureRealLoaded() {
  if (state.source === 'demo') return;
  const p = state.mode === 'face' ? faceReal.load() : motionReal.load();
  p.catch(() => { /* status → error, overlay shows */ });
}

function switchToDemo() {
  sourceGen += 1;
  if (state.recording) stopRecording();
  stopCamera();
  pauseVideo();
  if (videoObjectUrl) {
    URL.revokeObjectURL(videoObjectUrl);
    videoObjectUrl = null;
  }
  try {
    videoEl.removeAttribute('src');
    videoEl.load();
  } catch (e) { /* noop */ }
  state.source = 'demo';
  state.live = false;
  state.videoName = '';
  resetSessionData();
  applySourceUI();
  setOverlayOnce('face', 'hidden');
  setOverlayOnce('motion', 'hidden');
}

function resetVideoControls() {
  const e = UI.els;
  e.seek.value = '0';
  e.seek.style.setProperty('--p', '0%');
  e.videoTime.textContent = '00:00 / 00:00';
  e.playIconPath.setAttribute('d', 'M7 5h4v14H7zM13 5h4v14h-4z');
  [...e.speedGroup.children].forEach((b) => b.classList.toggle('active', b.dataset.speed === '1'));
}

function fmtDur(dur) {
  return isFinite(dur) && dur > 0 ? fmtMMSS(dur) : '--:--';
}

// MediaRecorder-style WebM files report duration = Infinity until fully scanned;
// seeking far ahead forces Chrome to resolve the real duration.
function probeDurationIfNeeded() {
  if (isFinite(videoEl.duration)) return;
  const onDur = () => {
    if (isFinite(videoEl.duration) && videoEl.duration > 0) {
      videoEl.removeEventListener('durationchange', onDur);
      try {
        videoEl.currentTime = 0;
        const p = videoEl.play();
        if (p && p.catch) p.catch(() => {});
      } catch (e) { /* noop */ }
      UI.els.videoTime.textContent = `00:00 / ${fmtDur(videoEl.duration)}`;
    }
  };
  videoEl.addEventListener('durationchange', onDur);
  try { videoEl.currentTime = 1e7; } catch (e) { /* noop */ }
}

function switchToVideo(file) {
  if (!file) return;
  if (state.recording) stopRecording();
  sourceGen += 1;
  stopCamera();
  if (videoObjectUrl) URL.revokeObjectURL(videoObjectUrl);
  videoObjectUrl = URL.createObjectURL(file);
  state.source = 'video';
  state.live = false;
  state.videoName = file.name || 'video';
  resetSessionData();
  videoEl.srcObject = null;
  videoEl.loop = true;
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.src = videoObjectUrl;
  videoEl.playbackRate = 1;
  try { videoEl.currentTime = 0; } catch (e) { /* noop */ }
  const p = videoEl.play();
  if (p && p.catch) p.catch(() => {});
  resetVideoControls();
  applySourceUI();
  ensureRealLoaded();
  UI.toast(`영상 파일 로드 · ${state.videoName.slice(0, 36)}`);
}

function mediaErrorText(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return '권한이 거부되었습니다. 브라우저/기기 설정에서 카메라 권한을 허용해 주세요.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return '사용 가능한 카메라 장치를 찾을 수 없습니다.';
  if (name === 'NotReadableError') return '카메라가 다른 앱에서 사용 중이거나 읽을 수 없습니다.';
  return (err && err.message) || '알 수 없는 오류';
}

async function startCamera(facing) {
  if (state.recording) stopRecording();
  const gen = ++sourceGen;
  stopCamera();
  pauseVideo();
  if (videoObjectUrl) {
    URL.revokeObjectURL(videoObjectUrl);
    videoObjectUrl = null;
  }
  try { videoEl.removeAttribute('src'); } catch (e) { /* noop */ }
  state.facing = facing || state.facing;
  state.source = 'camera';
  state.live = true;
  state.videoName = '';
  resetSessionData();
  applySourceUI();
  ensureRealLoaded();

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    UI.toast('이 브라우저에서는 카메라를 사용할 수 없습니다. (HTTPS 환경과 최신 브라우저 필요)', 4200, true);
    state.source = 'demo';
    state.live = false;
    resetSessionData();
    applySourceUI();
    return;
  }
  UI.toast(`${state.facing === 'user' ? '전면' : '후면'} 카메라 권한을 요청합니다…`, 2200);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: state.facing === 'user' ? 'user' : 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    if (gen !== sourceGen) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    camStream = stream;
    videoEl.removeAttribute('src');
    videoEl.loop = false;
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.srcObject = stream;
    try { await videoEl.play(); } catch (e) { /* autoplay guard */ }
  } catch (err) {
    if (gen !== sourceGen) return;
    UI.toast('카메라를 열 수 없습니다: ' + mediaErrorText(err), 4600, true);
    state.source = 'demo';
    state.live = false;
    sourceGen += 1;
    resetSessionData();
    applySourceUI();
    setOverlayOnce('face', 'hidden');
    setOverlayOnce('motion', 'hidden');
  }
}

// ─────────────────────────────────────────────────────────────
// Mode switching
// ─────────────────────────────────────────────────────────────
function setMode(mode) {
  if (state.mode === mode) return;
  if (state.recording) stopRecording();
  state.mode = mode;
  UI.setActiveTab(mode);
  overlayKeys.face = null;
  overlayKeys.motion = null;
  if (state.source !== 'demo') ensureRealLoaded();
  try {
    history.replaceState(null, '', '#' + mode);
  } catch (e) { /* noop */ }
}

// ─────────────────────────────────────────────────────────────
// Export: snapshot / recording / logs
// ─────────────────────────────────────────────────────────────
function takeSnapshot() {
  const view = state.mode === 'face' ? faceView : motionView;
  if (!view || !view.W) return;
  const canvas = view.canvas;
  const tmp = document.createElement('canvas');
  tmp.width = canvas.width;
  tmp.height = canvas.height;
  const tctx = tmp.getContext('2d');
  try {
    tctx.filter = state.night ? NV_FILTER : 'none';
  } catch (e) { /* filter unsupported */ }
  tctx.drawImage(canvas, 0, 0);
  tmp.toBlob((blob) => {
    if (!blob) {
      UI.toast('스냅샷 생성 실패', 2600, true);
      return;
    }
    const name = `vision-hud-${state.mode}-${stampName()}.png`;
    downloadBlob(blob, name);
    UI.toast(`스냅샷 저장 · ${name}`);
  }, 'image/png');
}

function pickRecMime() {
  if (!window.MediaRecorder) return '';
  const list = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
  for (const m of list) {
    try {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) return m;
    } catch (e) { /* noop */ }
  }
  return '';
}

function startRecording() {
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) {
    UI.toast('이 브라우저는 캔버스 영상 녹화(MediaRecorder)를 지원하지 않습니다', 3200, true);
    return;
  }
  const view = state.mode === 'face' ? faceView : motionView;
  if (!view || !view.W) return;
  try {
    const stream = view.canvas.captureStream(30);
    recMime = pickRecMime();
    recorder = recMime
      ? new MediaRecorder(stream, { mimeType: recMime, videoBitsPerSecond: 4000000 })
      : new MediaRecorder(stream);
    recChunks = [];
    state.recMode = state.mode;
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size) recChunks.push(e.data);
    };
    recorder.onstop = () => {
      const type = recMime || 'video/webm';
      const ext = type.includes('mp4') ? 'mp4' : 'webm';
      const blob = new Blob(recChunks, { type });
      const name = `vision-hud-${state.recMode}-rec-${stampName()}.${ext}`;
      const secs = state.recSecs;
      state.recording = false;
      UI.setRecUI(false, 0);
      recorder = null;
      recChunks = [];
      if (blob.size > 0) {
        downloadBlob(blob, name);
        UI.toast(`녹화 저장 · ${name} (${fmtMMSS(secs)})`);
      } else {
        UI.toast('녹화 데이터가 비어 있습니다', 2600, true);
      }
    };
    recorder.start(250);
    state.recording = true;
    state.recStartAt = performance.now();
    state.recSecs = 0;
    UI.setRecUI(true, 0);
    UI.toast('녹화 시작 · 현재 분석 화면을 캡처합니다');
  } catch (err) {
    UI.toast('녹화를 시작할 수 없습니다: ' + (err.message || err), 3200, true);
  }
}

function stopRecording() {
  if (!state.recording) return;
  UI.setRecUI(false, 0);
  try {
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  } catch (e) {
    state.recording = false;
    UI.setRecUI(false, 0);
  }
}

function exportLogJson() {
  const data = {
    app: 'Vision Tracking HUD',
    exportedAt: new Date().toISOString(),
    sessionSeconds: Math.round((performance.now() - state.bootAt) / 1000),
    mode: state.mode,
    source: state.source,
    sourceLabel: state.source === 'video' ? `video file (${state.videoName})` : state.source === 'camera' ? `camera (${state.facing})` : 'demo feed',
    disclaimer: 'Experimental behavioral signal visualization. Not a lie detector or audio/lip-reading transcription. All processing is client-side; nothing is uploaded.',
    rules: RULES.map((r) => ({ key: r.key, name: r.name, purple: r.a.ko, amber: r.b.ko })),
    face: {
      events: faceEvents.map((e) => ({ time: e.time, elapsed: +e.elapsed.toFixed(2), kind: e.kind, severity: e.sev, message: e.plain })),
      timelineSamples: timeline.samples.filter((s, i) => i % 20 === 0).map((s) => ({
        t: +s.t.toFixed(2), gazeDev: +s.g.toFixed(3), lipDelta: +s.l.toFixed(3), tension: +s.te.toFixed(3),
      })),
    },
    motion: {
      activeRule: RULES[engine.index].key,
      events: motionEvents.map((e) => ({ time: e.time, elapsed: +e.elapsed.toFixed(2), kind: e.kind, severity: e.sev, message: e.plain })),
    },
  };
  const name = `vision-hud-log-${stampName()}.json`;
  downloadText(JSON.stringify(data, null, 2), name);
  UI.toast(`로그 저장 · ${name}`);
}

function exportCsv(mode) {
  const arr = mode === 'face' ? faceEvents : motionEvents;
  if (!arr.length) {
    UI.toast('내보낼 이벤트가 아직 없습니다', 2200, true);
    return;
  }
  const rows = [['mode', 'wall_time', 'elapsed_s', 'kind', 'severity', 'message']];
  for (const e of arr) rows.push([mode, e.time, e.elapsed.toFixed(2), e.kind, e.sev, e.plain]);
  const name = `vision-hud-${mode}-events-${stampName()}.csv`;
  downloadText('\uFEFF' + toCsv(rows), name, 'text/csv');
  UI.toast(`${mode === 'face' ? '시그널' : '모션'} 이벤트 CSV 저장 · ${arr.length}건`);
}

// ─────────────────────────────────────────────────────────────
// Event bindings
// ─────────────────────────────────────────────────────────────
function bindToolbar() {
  const e = UI.els;

  e.tabFace.addEventListener('click', () => setMode('face'));
  e.tabMotion.addEventListener('click', () => setMode('motion'));

  e.btnDemo.addEventListener('click', () => {
    switchToDemo();
    UI.toast('데모 모드 · 합성 피드로 즉시 동작합니다');
  });

  e.btnCamera.addEventListener('click', () => {
    if (state.source === 'camera') {
      switchToDemo();
      UI.toast('카메라 중지 · 데모 모드로 전환');
    } else {
      startCamera(state.facing);
    }
  });

  e.btnFlip.addEventListener('click', () => {
    startCamera(state.facing === 'user' ? 'environment' : 'user');
  });

  e.fileInput.addEventListener('change', (ev) => {
    const file = ev.target.files && ev.target.files[0];
    if (file) switchToVideo(file);
    ev.target.value = '';
  });

  e.btnNight.addEventListener('click', () => {
    state.night = !state.night;
    applySourceUI();
    UI.toast(state.night ? '나이트 비전 필터 ON' : '나이트 비전 필터 OFF', 1600);
  });

  e.btnSnap.addEventListener('click', takeSnapshot);
  e.btnRec.addEventListener('click', () => {
    if (state.recording) stopRecording(); else startRecording();
  });
  e.btnLog.addEventListener('click', exportLogJson);
  e.faceCsvBtn.addEventListener('click', () => exportCsv('face'));
  e.motionCsvBtn.addEventListener('click', () => exportCsv('motion'));

  // video controls
  const togglePlay = () => {
    if (state.source !== 'video') return;
    if (videoEl.paused) {
      const p = videoEl.play();
      if (p && p.catch) p.catch(() => {});
    } else videoEl.pause();
  };
  e.btnPlay.addEventListener('click', togglePlay);
  videoEl.addEventListener('play', () => e.playIconPath.setAttribute('d', 'M7 5h4v14H7zM13 5h4v14h-4z'));
  videoEl.addEventListener('pause', () => e.playIconPath.setAttribute('d', 'M8 5v14l11-7z'));
  videoEl.addEventListener('loadedmetadata', () => {
    if (state.source === 'video') {
      e.seek.value = '0';
      e.seek.style.setProperty('--p', '0%');
      e.videoTime.textContent = `00:00 / ${fmtDur(videoEl.duration)}`;
      if (!isFinite(videoEl.duration)) probeDurationIfNeeded();
    }
  });
  e.seek.addEventListener('pointerdown', () => { state.seeking = true; });
  window.addEventListener('pointerup', () => { state.seeking = false; });
  e.seek.addEventListener('input', () => {
    if (state.source !== 'video') return;
    const dur = videoEl.duration || 0;
    if (!isFinite(dur) || dur <= 0) return;
    const frac = Number(e.seek.value) / 1000;
    videoEl.currentTime = frac * dur;
    e.seek.style.setProperty('--p', `${frac * 100}%`);
  });
  [...e.speedGroup.children].forEach((b) => {
    b.addEventListener('click', () => {
      const sp = Number(b.dataset.speed) || 1;
      try { videoEl.playbackRate = sp; } catch (err) { /* noop */ }
      [...e.speedGroup.children].forEach((x) => x.classList.toggle('active', x === b));
    });
  });
  window.addEventListener('keydown', (ev) => {
    if (ev.target && /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return;
    if (ev.key === ' ' && state.source === 'video') { ev.preventDefault(); togglePlay(); }
    if (ev.key === '1') setMode('face');
    if (ev.key === '2') setMode('motion');
  });
}

// ─────────────────────────────────────────────────────────────
// Main loop
// ─────────────────────────────────────────────────────────────
let lastNow = performance.now();
let fpsSmooth = 60;
let uiAcc = 0;
let topAcc = 0;

function loop(now) {
  requestAnimationFrame(loop);
  const dtRaw = (now - lastNow) / 1000;
  lastNow = now;
  const dt = clamp(dtRaw, 0.001, 0.1);
  if (dtRaw > 0) fpsSmooth = expSmooth(fpsSmooth, 1 / Math.min(dtRaw, 0.5), 2.2, dt);
  const elapsed = (now - state.bootAt) / 1000;
  const nowSec = now / 1000;
  if (state.recording) state.recSecs = (now - state.recStartAt) / 1000;

  try {
    if (state.mode === 'face') {
      if (faceView.W > 0) {
        const active = state.source === 'demo' ? faceDemo : faceReal;
        if (state.source !== 'demo') drawVideoFrame(faceView);
        const env = { ctx: faceView.ctx, W: faceView.W, H: faceView.H, video: videoEl, live: state.live, nowSec, fps: fpsSmooth };
        const m = active.tick(now, dt, env);
        faceTracker.update(m, dt);
        const dev = Math.max(Math.abs(m.gaze.h), Math.abs(m.gaze.v) * 0.9);
        timeline.push(elapsed, dev / 0.9, (m.lips.smooth ?? 0) / 70, m.tension.score / 100);
        if (timelineView.W > 0) timeline.draw(timelineView.ctx, timelineView.W, timelineView.H, elapsed);
        uiAcc += dt;
        if (uiAcc >= 0.07) {
          uiAcc = 0;
          UI.updateFace(m);
          syncFaceOverlay(m);
        }
      }
    } else {
      if (motionView.W > 0) {
        const active = state.source === 'demo' ? motionDemo : motionReal;
        if (state.source !== 'demo') drawVideoFrame(motionView);
        const env = { ctx: motionView.ctx, W: motionView.W, H: motionView.H, video: videoEl, live: state.live, nowSec, fps: fpsSmooth };
        const m = active.tick(now, dt, env);
        motionLog.update(m, performance.now());
        if (radarView.W > 0) drawRadar(radarView.ctx, radarView.W, radarView.H, m.targets, nowSec, dt);
        spark.push(elapsed, m.avgSpeed);
        if (sparkView.W > 0) spark.draw(sparkView.ctx, sparkView.W, sparkView.H, elapsed);
        uiAcc += dt;
        if (uiAcc >= 0.07) {
          uiAcc = 0;
          UI.updateMotion(m);
          syncMotionOverlay(m);
        }
      }
    }
  } catch (err) {
    reportRuntimeError(err);
  }

  topAcc += dt;
  if (topAcc >= 0.05) {
    topAcc = 0;
    UI.setClock(fmtElapsed(elapsed, 1), fpsSmooth);
    if (state.recording) UI.setRecUI(true, state.recSecs);
    if (state.source === 'video' && !state.seeking) {
      const dur = videoEl.duration;
      const hasDur = isFinite(dur) && dur > 0;
      const pct = hasDur ? clamp(videoEl.currentTime / dur, 0, 1) : 0;
      UI.els.seek.value = String(Math.round(pct * 1000));
      UI.els.seek.style.setProperty('--p', `${pct * 100}%`);
      UI.els.videoTime.textContent = `${fmtMMSS(videoEl.currentTime || 0)} / ${hasDur ? fmtMMSS(dur) : '--:--'}`;
      UI.els.playIconPath.setAttribute('d', videoEl.paused ? 'M8 5v14l11-7z' : 'M7 5h4v14H7zM13 5h4v14h-4z');
    }
  }
}

// ─────────────────────────────────────────────────────────────
// Boot
// ─────────────────────────────────────────────────────────────
function boot() {
  UI.init();
  if (location.hash === '#motion') {
    state.mode = 'motion';
    UI.setActiveTab('motion');
  } else {
    UI.setActiveTab('face');
  }
  UI.setActiveRule(0);
  UI.onRuleSelect = (i) => {
    if (engine.setRule(i)) {
      UI.setActiveRule(i);
      UI._rosterHtml = null;
    }
  };
  UI.onRetry = (mode) => {
    overlayKeys[mode] = null;
    if (mode === 'face') {
      faceReal.load().catch(() => {});
    } else {
      motionReal.load().catch(() => {});
    }
  };

  faceView = new CanvasView(document.getElementById('faceCanvas'));
  timelineView = new CanvasView(document.getElementById('timelineCanvas'));
  motionView = new CanvasView(document.getElementById('motionCanvas'));
  radarView = new CanvasView(document.getElementById('radarCanvas'));
  sparkView = new CanvasView(document.getElementById('sparkCanvas'));

  bindToolbar();
  applySourceUI();
  setOverlayOnce('face', 'hidden');
  setOverlayOnce('motion', 'hidden');

  UI.clearLog('face');
  UI.clearLog('motion');
  UI.updateMotion(motionDemo.metrics);

  window.addEventListener('hashchange', () => {
    if (location.hash === '#motion') setMode('motion');
    else if (location.hash === '#face') setMode('face');
  });

  requestAnimationFrame(loop);
  window.__HUD_BOOTED__ = true;
  window.__HUD__ = {
    state, faceDemo, faceReal, faceTracker, motionDemo, motionReal, engine, timeline, spark,
    faceEvents, motionEvents, faceView, motionView, radarView,
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
