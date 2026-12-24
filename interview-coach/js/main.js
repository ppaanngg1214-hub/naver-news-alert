// Controller: question bar, live HUD loop (demo / camera / uploaded video),
// STT + audio + face telemetry aggregation, session finalisation and report.

import {
  QUESTIONS, CUSTOM_TARGET_SEC, STORAGE_KEYS, SAMPLE_DT, RATE_MIN, RATE_MAX,
} from './config.js';
import {
  clamp, clamp01, fmtMMSS, fmtElapsed, escHtml, one, toast,
} from './utils.js';
import { COLORS, hexA } from './utils.js';
import { summarizeSession } from './metrics.js';
import { buildReportData } from './scoring.js';
import { countSyllables, buildHighlightHtml } from './text.js';
import { buildDemoSession, demoSampleAt, demoPartialSession, drawDemoStage } from './demo.js';
import { CoachFaceReal } from './face-real.js';
import { AudioEngine } from './audio-core.js';
import { SttEngine } from './stt.js';
import { Recorder } from './recorder.js';
import { fitCanvas, drawStageChrome, drawWaveform } from './hud-draw.js';
import { renderReport, makeHistoryRecord } from './report.js';

const $ = (id) => document.getElementById(id);

const state = {
  mode: 'idle', // idle | demo | camera | video
  busy: false,
  ending: false,
  facingMode: 'user',
  session: null,
  startedAtMs: 0,
  elapsed: 0,
  raf: 0,
  lastTs: 0,
  fps: 0,
  fpsFrames: 0,
  fpsLast: 0,
  face: new CoachFaceReal(),
  audio: new AudioEngine(),
  stt: null,
  recorder: new Recorder(),
  stream: null,
  cameraAudioOnly: false,
  micEnabled: false,
  faceFailed: false,
  demo: null,
  uploadUrl: null,
  waveHist: [],
  liveStats: null,
  lastSampleAt: -1,
  lastHud: 0,
  lastWavePush: 0,
  interimText: '',
  lastVoicedAt: 0,
  recordingBlobUrl: null,
  reportPayload: null,
  uploadPlayRequested: false,
};

const EV_COLOR = {
  gaze: COLORS.amber,
  tremor: COLORS.purple,
  pause: COLORS.sky,
  filler: COLORS.rose,
  clarity: COLORS.crimson,
};

let lastTrSig = '';
let lastMtSig = '';

// ─────────────── question bar ───────────────
function renderPresets(activeId) {
  const wrap = $('qPresets');
  wrap.innerHTML = QUESTIONS.map((q) => `<button type="button" class="qchip ${q.id === activeId ? 'active' : ''}" data-qid="${q.id}">${escHtml(q.label)}</button>`).join('');
}

function selectQuestion(id) {
  const q = QUESTIONS.find((x) => x.id === id);
  if (!q) return;
  $('qInput').value = q.text;
  $('qTip').textContent = q.tip;
  renderPresets(q.id);
}

function onQInput() {
  const v = $('qInput').value.trim();
  const match = QUESTIONS.find((q) => q.text === v);
  if (match) {
    $('qTip').textContent = match.tip;
    renderPresets(match.id);
  } else {
    $('qTip').textContent = '직접 입력한 질문입니다. 목표 시간은 60초 기준으로 채점합니다.';
    renderPresets(null);
  }
}

function getQuestion() {
  const text = ($('qInput').value || '').trim() || QUESTIONS[0].text;
  const preset = QUESTIONS.find((q) => q.text === text);
  if (preset) return { id: preset.id, text: preset.text, targetSec: preset.targetSec };
  return { id: 'custom', text, targetSec: CUSTOM_TARGET_SEC };
}

function applyQuestion(q) {
  $('qInput').value = q.text;
  const match = QUESTIONS.find((x) => x.text === q.text);
  if (match) selectQuestion(match.id);
  else { renderPresets(null); $('qTip').textContent = '직접 입력한 질문입니다. 목표 시간은 60초 기준으로 채점합니다.'; }
}

// ─────────────── notice / toast ───────────────
function showNotice(msg, kind = 'info') {
  const el = $('notice');
  if (!el.hidden && el.dataset.msg === msg) return;
  el.hidden = false;
  el.dataset.msg = msg;
  el.className = `notice notice-${kind}`;
  el.innerHTML = `<span class="notice-msg">${escHtml(msg)}</span><button class="notice-x" type="button" aria-label="알림 닫기">×</button>`;
  el.querySelector('.notice-x').onclick = () => { el.hidden = true; el.dataset.msg = ''; };
  el.scrollIntoView({ block: 'nearest' });
}

function clearNotice() {
  const el = $('notice');
  el.hidden = true;
  el.dataset.msg = '';
  el.innerHTML = '';
}

// ─────────────── history ───────────────
function loadHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.history);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function saveHistory(arr) {
  try {
    localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(arr.slice(-10)));
  } catch (e) { /* storage may be blocked */ }
}

// ─────────────── live UI helpers ───────────────
function setText(id, v) {
  const el = $(id);
  if (el && el.textContent !== String(v)) el.textContent = String(v);
}

function setBar(id, v) {
  const el = $(id);
  if (el) el.style.width = `${clamp(v, 0, 100).toFixed(1)}%`;
}

function setStateChip(id, text, color) {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.style.color = color;
}

function resetHudTiles() {
  setText('tGazeVal', '—'); setBar('tGazeBar', 0); setStateChip('tGazeState', '대기', 'var(--dim)');
  setText('tGazeSub', '정면 응시를 측정합니다');
  setText('tPitch', '—'); setText('tYaw', '—'); setText('tRoll', '—'); setText('tPoseSub', '고개 안정도 —');
  setText('tBlinkRate', '—'); setText('tBlinkCount', '0회'); setBar('tLipBar', 0); setText('tLipSub', '입술 활동 —');
  setText('tDb', '—'); setBar('tTremorBar', 0); setStateChip('tTremorState', '대기', 'var(--dim)'); setText('tTremorSub', '떨림 지수 —');
  setText('tSilenceNow', '0.0'); setText('tLongPause', '긴 침묵 0'); setText('tPauseSub', '침묵 비율 —');
  setText('tRateVal', '—'); setBar('tRateBar', 0); setStateChip('tRateState', '대기', 'var(--dim)'); setText('tRateSub', `권장 ${RATE_MIN}–${RATE_MAX}음절/분`);
  setText('tClarityVal', '—'); setBar('tClarityBar', 0); setStateChip('tClarityState', '대기', 'var(--dim)'); setText('tClaritySub', '저신뢰 구간 —');
  setText('tFillerCount', '0'); setText('tTimer', '00:00'); setText('tFillerSub', '감지된 추임새 없음');
  setText('tSyllables', '0');
}

function resetTranscriptUi() {
  lastTrSig = '';
  $('transcriptBox').innerHTML = '<span class="tr-empty">연습을 시작하면 말한 내용이 여기에 실시간으로 쌓입니다.</span>';
  $('trStatus').textContent = '대기 중';
}

function clearHudCanvas() {
  const c = $('hudCanvas');
  try {
    const ctx = c.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
  } catch (e) { /* noop */ }
  const w = $('waveCanvas');
  try {
    const wctx = w.getContext('2d');
    wctx.setTransform(1, 0, 0, 1, 0, 0);
    wctx.clearRect(0, 0, w.width, w.height);
  } catch (e) { /* noop */ }
  $('mtProgress').style.width = '0%';
  $('mtMarkers').innerHTML = '';
  $('mtCount').textContent = '0 EVENTS';
  state.waveHist = [];
  lastMtSig = '';
  setText('fpsChip', '-- FPS');
  setText('clockChip', 'T+00:00.0');
  setText('waveDb', '-∞ dB');
  setText('sourceChipText', 'IDLE');
}

function pushWave(db, voiced, tremor) {
  state.waveHist.push({ db, voiced, tremor });
  if (state.waveHist.length > 90) state.waveHist.shift();
}

function updateMiniTimeline(events, totalDur, elapsed) {
  const prog = $('mtProgress');
  if (prog) prog.style.width = `${clamp((elapsed / Math.max(0.1, totalDur)) * 100, 0, 100).toFixed(2)}%`;
  const sig = events.map((e) => `${e.type}:${e.t.toFixed(1)}:${e.detail}`).join('|');
  if (sig === lastMtSig) return;
  lastMtSig = sig;
  const wrap = $('mtMarkers');
  wrap.innerHTML = events.map((e) => {
    const left = clamp((e.t / Math.max(0.1, totalDur)) * 100, 0, 99.5);
    const col = EV_COLOR[e.type] || COLORS.cyan;
    const glow = e.severity === 'bad' ? `box-shadow:0 0 9px ${col};` : '';
    return `<span class="mt-mark" style="left:${left.toFixed(1)}%;background:${col};${glow}" title="${escHtml(e.label)} · ${fmtMMSS(e.t)} · ${escHtml(e.detail)}"></span>`;
  }).join('');
  setText('mtCount', `${events.length} EVENTS`);
}

function renderTranscript(segments, interim) {
  const box = $('transcriptBox');
  const segs = segments || [];
  const lastSeg = segs.length ? segs[segs.length - 1] : null;
  const sig = `${segs.length}|${lastSeg ? lastSeg.text.length : 0}|${lastSeg ? (lastSeg.final === false ? 'p' : 'f') : ''}|${lastSeg ? (lastSeg.confidence || 0) : 0}|${interim ? interim.length : 0}`;
  if (sig === lastTrSig) return;
  lastTrSig = sig;
  if (!segs.length && !interim) {
    box.innerHTML = '<span class="tr-empty">연습을 시작하면 말한 내용이 여기에 실시간으로 쌓입니다.</span>';
    return;
  }
  let html = '';
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (i === segs.length - 1 && s.final === false) {
      html += `<span class="tr-interim">${escHtml(s.text)}</span>`;
    } else {
      html += `<span class="tr-seg">${buildHighlightHtml(s.text, s.confidence)}</span> `;
    }
  }
  if (interim) html += `<span class="tr-interim">${escHtml(interim)}</span>`;
  box.innerHTML = html;
  box.scrollTop = box.scrollHeight;
}

function fmtDeg(v) {
  if (v == null || isNaN(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(1)}°`;
}

function updateHudFromStats(stats, opts = {}) {
  const f = stats.face;
  const a = stats.audio;
  const t = stats.text;
  const sp = stats.speech;
  const fm = opts.fm || null;
  const au = opts.au || null;

  // 1) gaze
  if (f.available) {
    setText('tGazeVal', Math.round(f.gazeOnRatio * 100));
    setBar('tGazeBar', f.gazeOnRatio * 100);
    let st = '측정 중';
    let col = 'var(--cyan)';
    if (opts.gazeNow === true) { st = '정면 응시'; col = 'var(--emerald)'; }
    else if (opts.gazeNow === false) { st = '시선 이탈'; col = 'var(--amber)'; }
    setStateChip('tGazeState', st, col);
    setText('tGazeSub', `이탈 ${f.driftEpisodes.length}회 · 총 ${f.gazeOffSec.toFixed(1)}초 · 고개 안정도 ${Math.round(f.headStability * 100)}`);
  } else {
    setText('tGazeVal', '—');
    setBar('tGazeBar', 0);
    setStateChip('tGazeState', opts.faceNoteShort || '대기', 'var(--dim)');
    setText('tGazeSub', opts.faceNote || '카메라에 얼굴이 보이면 시선을 측정합니다');
  }

  // 2) pose
  const hasPose = fm && fm.yaw != null && fm.pitch != null && fm.roll != null;
  setText('tPitch', hasPose ? fmtDeg(fm.pitch) : '—');
  setText('tYaw', hasPose ? fmtDeg(fm.yaw) : '—');
  setText('tRoll', hasPose ? fmtDeg(fm.roll) : '—');
  if (hasPose) {
    setText('tPoseSub', f.available
      ? `고개 안정도 ${Math.round(f.headStability * 100)} · 분당 깜빡임 ${f.blinkPerMin != null ? one(f.blinkPerMin) + '회' : '—'}`
      : '고개 각도 실시간 추적 중');
  } else {
    setText('tPoseSub', '얼굴이 감지되면 고개 각도를 측정합니다');
  }

  // 3) blink + lip
  if (f.available) {
    setText('tBlinkRate', f.blinkPerMin != null ? one(f.blinkPerMin) : '—');
    setText('tBlinkCount', `총 ${f.blinkCount}회`);
  } else {
    setText('tBlinkRate', '—');
    setText('tBlinkCount', '0회');
  }
  const lipNow = fm && fm.lip != null ? fm.lip : 0;
  setBar('tLipBar', clamp01(lipNow) * 100);
  setText('tLipSub', fm && fm.lip != null ? `입술 활동 ${Math.round(clamp01(lipNow) * 100)}%` : '입술 활동 —');

  // 4) voice
  const dbNow = au ? au.db : (fm && fm.db != null ? fm.db : null);
  const tremorNow = au ? au.tremor : (fm && fm.tremor != null ? fm.tremor : null);
  setText('tDb', dbNow != null && dbNow > -80 ? Math.round(dbNow) : '—');
  if ((a.available || tremorNow != null) && (dbNow != null || a.available)) {
    const tv = tremorNow != null ? Math.round(clamp01(tremorNow) * 100) : Math.round((a.tremorRatio || 0) * 100);
    setBar('tTremorBar', tv);
    let st = '안정';
    let col = 'var(--emerald)';
    if (tv >= 55) { st = '떨림 의심'; col = 'var(--crimson)'; } else if (tv >= 35) { st = '주의'; col = 'var(--amber)'; }
    setStateChip('tTremorState', st, col);
    const avg = a.available && a.tremorRatio != null ? Math.round(a.tremorRatio * 100) : tv;
    const eps = a.available ? a.tremorEpisodes.length : 0;
    setText('tTremorSub', `떨림 지수 ${tv} · 평균 ${avg}% · 구간 ${eps}회`);
  } else {
    setBar('tTremorBar', 0);
    setStateChip('tTremorState', '대기', 'var(--dim)');
    setText('tTremorSub', '마이크가 켜지면 목소리 안정을 측정합니다');
  }

  // 5) pauses
  setText('tSilenceNow', one(opts.silenceSec != null ? opts.silenceSec : 0, 1));
  setText('tLongPause', `긴 침묵 ${a.available ? a.longPauseCount : 0}`);
  setText('tPauseSub', a.available
    ? `침묵 비율 ${Math.round((a.pauseRatio || 0) * 100)}% · 최장 발화 ${a.longestRunSec != null ? a.longestRunSec.toFixed(1) : '—'}초`
    : '음성 데이터 대기');

  // 6) rate
  if (sp.rate != null) {
    setText('tRateVal', Math.round(sp.rate));
    setBar('tRateBar', ((sp.rate - 150) / 300) * 100);
    let st = '적정';
    let col = 'var(--emerald)';
    if (sp.rate > RATE_MAX) { st = '빠름'; col = 'var(--amber)'; } else if (sp.rate < RATE_MIN) { st = '느림'; col = 'var(--amber)'; }
    setStateChip('tRateState', st, col);
    setText('tRateSub', `권장 ${RATE_MIN}–${RATE_MAX}음절/분`);
  } else {
    setText('tRateVal', '—');
    setBar('tRateBar', 0);
    setStateChip('tRateState', '대기', 'var(--dim)');
    setText('tRateSub', `권장 ${RATE_MIN}–${RATE_MAX}음절/분 · 전사 대기`);
  }

  // 7) clarity
  if (t.hasText && t.confidenceAvailable) {
    setText('tClarityVal', Math.round(t.meanConfidence * 100));
    setBar('tClarityBar', t.meanConfidence * 100);
    let st = '또렷';
    let col = 'var(--emerald)';
    if (t.meanConfidence < 0.78) { st = '주의'; col = 'var(--amber)'; }
    if (t.meanConfidence < 0.70 || t.lowConfSegments.length >= 2) { st = '저하'; col = 'var(--crimson)'; }
    setStateChip('tClarityState', st, col);
    setText('tClaritySub', `저신뢰 구간 ${t.lowConfSegments.length}개 (${Math.round(t.lowConfShare * 100)}%)`);
  } else if (t.hasText) {
    setText('tClarityVal', '≈');
    setBar('tClarityBar', 0);
    setStateChip('tClarityState', '근사', 'var(--amber)');
    setText('tClaritySub', '이 브라우저는 단어 신뢰도 미제공 → 주변 지표로 근사');
  } else {
    setText('tClarityVal', '—');
    setBar('tClarityBar', 0);
    setStateChip('tClarityState', '대기', 'var(--dim)');
    setText('tClaritySub', '음성 인식 대기');
  }

  // 8) fillers + timer
  setText('tFillerCount', t.hasText ? t.fillers.total : 0);
  setText('tTimer', fmtMMSS(state.elapsed));
  setText('tSyllables', sp.syllableCount || 0);
  setText('tFillerSub', t.hasText && t.fillers.total
    ? t.fillers.counts.slice(0, 4).map((c) => `${c.word} ${c.count}`).join(' · ')
    : '감지된 추임새 없음');
}

// ─────────────── loop control ───────────────
function stopLoop() {
  if (state.raf) cancelAnimationFrame(state.raf);
  state.raf = 0;
}

function startLoop() {
  stopLoop();
  state.lastTs = 0;
  state.fpsFrames = 0;
  state.fpsLast = performance.now();
  state.raf = requestAnimationFrame(frame);
}

function frame(ts) {
  if (state.ending || state.mode === 'idle') { state.raf = 0; return; }
  const dt = state.lastTs ? Math.min(0.12, Math.max(0.004, (ts - state.lastTs) / 1000)) : 0.016;
  state.lastTs = ts;
  // fps chip
  state.fpsFrames++;
  if (ts - state.fpsLast >= 500) {
    state.fps = Math.round((state.fpsFrames * 1000) / (ts - state.fpsLast));
    state.fpsFrames = 0;
    state.fpsLast = ts;
    setText('fpsChip', `${state.fps} FPS`);
  }
  try {
    if (state.mode === 'demo') frameDemo(ts, dt);
    else if (state.mode === 'camera') frameCamera(ts, dt);
    else if (state.mode === 'video') frameVideo(ts, dt);
  } catch (err) {
    // never let a rendering hiccup kill the loop silently
    if (window.__COACH_ERRORS__) window.__COACH_ERRORS__.push('frame: ' + String(err && (err.stack || err.message) || err));
  }
  if (state.ending || state.mode === 'idle') { state.raf = 0; return; }
  state.raf = requestAnimationFrame(frame);
}

// ─────────────── DEMO frame ───────────────
function frameDemo(ts, dt) {
  const demo = state.demo;
  if (!demo) return;
  const session = demo.session;
  demo.simT = Math.min(session.durationSec, demo.simT + dt * demo.speed);
  state.elapsed = demo.simT;
  const info = demoSampleAt(session, demo.simT);
  if (!info) return;
  const snap = info.sample;

  // demo "voiced" tracker for live silence tile
  if (snap.voiced) demo.lastVoicedAt = demo.simT;
  const silenceSec = snap.voiced ? 0 : Math.max(0, demo.simT - (demo.lastVoicedAt || 0));

  const { ctx, W, H } = fitCanvas($('hudCanvas'));
  drawDemoStage(ctx, W, H, { ...snap, gazeOffDur: info.gazeOffDur }, demo.simT);

  let statusText;
  let statusColor;
  if (snap.gazeOn) { statusText = '정면 응시'; statusColor = COLORS.emerald; }
  else {
    statusText = `시선 이탈 ${info.gazeOffDur.toFixed(1)}s`;
    statusColor = info.gazeOffDur >= 1.8 ? COLORS.crimson : COLORS.amber;
  }
  drawStageChrome(ctx, W, H, {
    modeLabel: 'DEMO SIM', statusText, statusColor, statusPulse: !snap.gazeOn,
    rec: false, faceKnown: true, yaw: snap.yaw, pitch: snap.pitch, roll: snap.roll,
    timeText: fmtMMSS(demo.simT), tSec: ts / 1000,
  });

  if (ts - demo.lastWavePush >= 60) {
    demo.lastWavePush = ts;
    pushWave(snap.db, snap.voiced, snap.tremor);
    drawWaveform($('waveCanvas'), state.waveHist, { silenceDb: -46 });
  }

  if (ts - demo.lastHud >= 200) {
    demo.lastHud = ts;
    setText('clockChip', fmtElapsed(demo.simT, 1));
    setText('waveDb', `${Math.round(snap.db)} dB`);
    const partial = demoPartialSession(session, demo.simT);
    state.session = partial;
    const stats = summarizeSession(partial);
    state.liveStats = stats;
    const fm = { yaw: snap.yaw, pitch: snap.pitch, roll: snap.roll, lip: snap.lip, db: snap.db, tremor: snap.tremor };
    updateHudFromStats(stats, {
      fm,
      au: { db: snap.db, tremor: snap.tremor, voiced: snap.voiced },
      gazeNow: snap.gazeOn,
      silenceSec,
    });
    renderTranscript(partial.transcript, '');
    updateMiniTimeline(stats.events, session.durationSec, demo.simT);
  }

  if (demo.simT >= session.durationSec - 0.01 && !state.ending) {
    finishSession('demo-complete');
  }
}

// ─────────────── CAMERA frame ───────────────
function frameCamera(ts, dt) {
  const session = state.session;
  if (!session) return;
  state.elapsed = (performance.now() - state.startedAtMs) / 1000;
  const video = $('camVideo');
  const mirror = state.facingMode === 'user';
  const { ctx, W, H } = fitCanvas($('hudCanvas'));
  ctx.clearRect(0, 0, W, H);

  let fm = null;
  if (!state.cameraAudioOnly) {
    fm = state.face.tick(ts, dt, { video, W, H, mirror, live: true });
    state.face.draw(ctx, W, H, { video, mirror, nowSec: ts / 1000 });
  }
  const au = state.micEnabled ? state.audio.tick(dt) : null;
  if (au && au.voiced) state.lastVoicedAt = state.elapsed;
  const silenceSec = au ? (au.voiced ? 0 : Math.max(0, state.elapsed - state.lastVoicedAt)) : 0;

  if (ts - state.lastWavePush >= 60) {
    state.lastWavePush = ts;
    pushWave(au ? au.db : -90, au ? !!au.voiced : false, au ? au.tremor : 0);
    drawWaveform($('waveCanvas'), state.waveHist, { silenceDb: -46 });
  }

  // stage chrome
  const faceOk = !!(fm && fm.hasData);
  let statusText = '시선 분석 대기';
  let statusColor = COLORS.cyan;
  if (state.cameraAudioOnly) { statusText = '음성 분석 모드'; statusColor = COLORS.cyan; }
  else if (state.faceFailed) { statusText = '시각 모델 오류'; statusColor = COLORS.amber; }
  else if (state.face.status === 'loading' || state.face.status === 'idle') { statusText = 'AI 모델 로딩 중…'; statusColor = COLORS.cyan; }
  else if (!faceOk) { statusText = '얼굴 감지 대기'; statusColor = COLORS.amber; }
  else if (fm.gazeOn) { statusText = '정면 응시'; statusColor = COLORS.emerald; }
  else {
    statusText = `시선 이탈 ${(fm.offDur || 0).toFixed(1)}s`;
    statusColor = (fm.offDur || 0) >= 1.8 ? COLORS.crimson : COLORS.amber;
  }
  drawStageChrome(ctx, W, H, {
    modeLabel: state.cameraAudioOnly ? 'AUDIO ONLY' : 'CAMERA LIVE',
    statusText, statusColor, statusPulse: faceOk && !fm.gazeOn,
    rec: state.recorder.active, faceKnown: faceOk || state.cameraAudioOnly || state.faceFailed,
    yaw: faceOk ? fm.yaw : 0, pitch: faceOk ? fm.pitch : 0, roll: faceOk ? fm.roll : 0,
    timeText: fmtMMSS(state.elapsed), tSec: ts / 1000,
  });

  // telemetry sample @ SAMPLE_DT
  if (state.elapsed - state.lastSampleAt >= SAMPLE_DT) {
    state.lastSampleAt = state.elapsed;
    session.samples.push({
      t: Math.round(state.elapsed * 100) / 100,
      hasFace: faceOk ? true : false,
      gazeOn: faceOk ? fm.gazeOn : null,
      gazeDev: faceOk ? fm.gazeDev : null,
      yaw: faceOk ? fm.yaw : null,
      pitch: faceOk ? fm.pitch : null,
      roll: faceOk ? fm.roll : null,
      blinkV: faceOk ? fm.blinkV : null,
      blinkCount: faceOk ? fm.blinkCount : null,
      lip: faceOk ? fm.lip : null,
      db: au ? au.db : null,
      pitchHz: au ? au.pitchHz : null,
      voiced: au ? !!au.voiced : false,
      tremor: au ? au.tremor : null,
    });
  }

  // HUD text @ 5 Hz
  if (ts - state.lastHud >= 200) {
    state.lastHud = ts;
    setText('clockChip', fmtElapsed(state.elapsed, 1));
    setText('waveDb', au ? `${Math.round(au.db)} dB` : '마이크 없음');
    session.durationSec = Math.max(0.5, state.elapsed);
    const stats = summarizeSession(session);
    state.liveStats = stats;
    let faceNote = null;
    let faceNoteShort = null;
    if (state.cameraAudioOnly) { faceNoteShort = '음성 모드'; faceNote = '카메라가 없어 시선·자세 분석은 생략됩니다'; }
    else if (state.faceFailed) { faceNoteShort = '모델 오류'; faceNote = '시각 분석 모델을 불러오지 못했습니다 — 음성 분석은 계속됩니다'; }
    else if (!faceOk) { faceNoteShort = state.face.status === 'ready' ? '얼굴 감지 대기' : '모델 로딩 중'; faceNote = state.face.status === 'ready' ? '카메라에 얼굴이 보이면 시선·자세를 측정합니다' : 'AI 시각 분석 모델을 불러오는 중입니다…'; }
    updateHudFromStats(stats, {
      fm: faceOk ? fm : null,
      au,
      gazeNow: faceOk ? fm.gazeOn : null,
      silenceSec,
      faceNote,
      faceNoteShort,
    });
    renderTranscript(session.transcript, state.interimText);
    updateMiniTimeline(stats.events, Math.max(1, state.elapsed), state.elapsed);
  }
}

// ─────────────── VIDEO FILE frame ───────────────
function frameVideo(ts, dt) {
  const video = $('uploadVideo');
  const session = state.session;
  if (!session || !video) return;
  if (video.readyState < 2) return;
  state.elapsed = video.currentTime;

  const { ctx, W, H } = fitCanvas($('hudCanvas'));
  ctx.clearRect(0, 0, W, H);

  const fm = state.face.tick(ts, dt, { video, W, H, mirror: false, live: false });
  if (fm && fm.hasData) state.face.draw(ctx, W, H, { video, mirror: false, nowSec: ts / 1000 });
  const au = state.audio.analyser ? state.audio.tick(dt) : null;
  if (au && au.voiced) state.lastVoicedAt = state.elapsed;
  const silenceSec = au ? (au.voiced ? 0 : Math.max(0, state.elapsed - state.lastVoicedAt)) : 0;

  if (ts - state.lastWavePush >= 60) {
    state.lastWavePush = ts;
    pushWave(au ? au.db : -90, au ? !!au.voiced : false, au ? au.tremor : 0);
    drawWaveform($('waveCanvas'), state.waveHist, { silenceDb: -46 });
  }

  const faceOk = !!(fm && fm.hasData);
  let statusText = '시선 분석 대기';
  let statusColor = COLORS.cyan;
  if (state.faceFailed) { statusText = '시각 모델 오류'; statusColor = COLORS.amber; }
  else if (state.face.status === 'loading' || state.face.status === 'idle') { statusText = 'AI 모델 로딩 중…'; statusColor = COLORS.cyan; }
  else if (!faceOk) { statusText = '얼굴 감지 대기'; statusColor = COLORS.amber; }
  else if (fm.gazeOn) { statusText = '정면 응시'; statusColor = COLORS.emerald; }
  else {
    statusText = `시선 이탈 ${(fm.offDur || 0).toFixed(1)}s`;
    statusColor = (fm.offDur || 0) >= 1.8 ? COLORS.crimson : COLORS.amber;
  }
  drawStageChrome(ctx, W, H, {
    modeLabel: 'VIDEO FILE', statusText, statusColor, statusPulse: faceOk && !fm.gazeOn,
    rec: false, faceKnown: faceOk || state.faceFailed,
    yaw: faceOk ? fm.yaw : 0, pitch: faceOk ? fm.pitch : 0, roll: faceOk ? fm.roll : 0,
    timeText: fmtMMSS(state.elapsed), tSec: ts / 1000,
  });

  // sample along the video timeline
  if (state.lastSampleAt < 0 || video.currentTime - state.lastSampleAt >= SAMPLE_DT) {
    state.lastSampleAt = video.currentTime;
    session.samples.push({
      t: Math.round(video.currentTime * 100) / 100,
      hasFace: faceOk ? true : false,
      gazeOn: faceOk ? fm.gazeOn : null,
      gazeDev: faceOk ? fm.gazeDev : null,
      yaw: faceOk ? fm.yaw : null,
      pitch: faceOk ? fm.pitch : null,
      roll: faceOk ? fm.roll : null,
      blinkV: faceOk ? fm.blinkV : null,
      blinkCount: faceOk ? fm.blinkCount : null,
      lip: faceOk ? fm.lip : null,
      db: au ? au.db : null,
      pitchHz: au ? au.pitchHz : null,
      voiced: au ? !!au.voiced : false,
      tremor: au ? au.tremor : null,
    });
  }

  // playbar sync
  const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  const slider = $('seekSlider');
  if (dur && document.activeElement !== slider) slider.value = String((video.currentTime / dur) * 100);
  setText('playTime', `${fmtMMSS(video.currentTime)} / ${fmtMMSS(dur)}`);

  if (ts - state.lastHud >= 200) {
    state.lastHud = ts;
    setText('clockChip', fmtElapsed(state.elapsed, 1));
    setText('waveDb', au ? `${Math.round(au.db)} dB` : '오디오 없음');
    if (dur) session.durationSec = dur;
    const stats = summarizeSession(session);
    state.liveStats = stats;
    updateHudFromStats(stats, {
      fm: faceOk ? fm : null,
      au,
      gazeNow: faceOk ? fm.gazeOn : null,
      silenceSec,
      faceNote: state.face.status === 'ready' ? '영상에 얼굴이 보이면 시선·자세를 측정합니다' : 'AI 시각 분석 모델을 불러오는 중입니다…',
      faceNoteShort: state.face.status === 'ready' ? '얼굴 감지 대기' : '모델 로딩 중',
    });
    updateMiniTimeline(stats.events, Math.max(1, dur || state.elapsed || 1), state.elapsed);
  }
}

// ─────────────── teardown ───────────────
function teardown() {
  stopLoop();
  if (state.stt) {
    try { state.stt.abort(); } catch (e) { /* noop */ }
    state.stt = null;
  }
  try { state.recorder.discard(); } catch (e) { /* noop */ }
  try { state.audio.detach(); } catch (e) { /* noop */ }
  if (state.stream) {
    state.stream.getTracks().forEach((t) => { try { t.stop(); } catch (e) { /* noop */ } });
    state.stream = null;
  }
  const cv = $('camVideo');
  try { cv.pause(); } catch (e) { /* noop */ }
  cv.srcObject = null;
  cv.hidden = true;
  cv.classList.remove('mirror');
  const uv = $('uploadVideo');
  try { uv.pause(); } catch (e) { /* noop */ }
  state.demo = null;
  state.interimText = '';
  state.liveStats = null;
  state.busy = false;
}

function updateControls() {
  const mode = state.mode;
  const active = mode === 'demo' || mode === 'camera' || mode === 'video';
  $('btnStop').disabled = !active;
  $('btnStart').disabled = mode === 'camera';
  $('btnDemo').classList.toggle('active', mode === 'demo');
  $('btnStart').classList.toggle('active', mode === 'camera' || mode === 'video');
  $('btnQuickReport').hidden = mode !== 'demo';
  $('qInput').disabled = active;
  $('qPresets').querySelectorAll('button').forEach((b) => { b.disabled = active; });
  $('btnFlip').hidden = mode !== 'camera' || state.cameraAudioOnly;
  $('playbar').hidden = mode !== 'video';
  $('btnUploadPlay').hidden = true;
  $('stageIdle').hidden = active;
  $('btnStart').querySelector('span').textContent = mode === 'camera' ? '연습 중…' : '연습 시작';
  $('btnStop').querySelector('span').textContent = mode === 'demo' ? '데모 중지 & 리포트' : '중지 & 리포트 보기';
}

function finishActiveSilently() {
  teardown();
  const wasActive = state.mode !== 'idle';
  state.mode = 'idle';
  state.ending = false;
  $('stageIdle').hidden = false;
  $('uploadVideo').hidden = true;
  $('camVideo').hidden = true;
  $('playbar').hidden = true;
  $('btnFlip').hidden = true;
  $('btnUploadPlay').hidden = true;
  if (wasActive) {
    clearHudCanvas();
    resetHudTiles();
    resetTranscriptUi();
    updateControls();
  }
}

// ─────────────── start DEMO ───────────────
function startDemo() {
  if (state.busy) return;
  finishActiveSilently();
  clearNotice();
  const base = buildDemoSession();
  // Demo always plays the scripted 1분 자기소개 sample so the score narrative stays consistent.
  if (($('qInput').value || '').trim() !== base.questionText) selectQuestion('intro');
  const session = { ...base };
  const speed = Math.max(1.5, session.durationSec / 19);
  state.mode = 'demo';
  state.demo = { session, simT: 0, speed, lastHud: 0, lastWavePush: 0, lastVoicedAt: 0 };
  state.session = demoPartialSession(session, 0);
  state.elapsed = 0;
  state.waveHist = [];
  state.liveStats = null;
  state.interimText = '';
  state.lastTs = 0;
  resetTranscriptUi();
  resetHudTiles();
  clearHudCanvas();
  $('trStatus').textContent = '데모 세션 — 시뮬레이션 전사가 재생됩니다';
  $('camVideo').hidden = true;
  $('uploadVideo').hidden = true;
  $('stageIdle').hidden = true;
  $('playbar').hidden = true;
  $('btnFlip').hidden = true;
  setText('sourceChipText', 'DEMO SIM');
  updateControls();
  startLoop();
}

// ─────────────── start CAMERA ───────────────
async function startCamera() {
  if (state.busy) return;
  if (state.mode === 'camera') return;
  state.busy = true;
  finishActiveSilently();
  clearNotice();
  const q = getQuestion();

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showNotice('이 브라우저 환경에서는 카메라·마이크를 사용할 수 없습니다. HTTPS 페이지(GitHub Pages) 또는 localhost에서 열어 주세요.', 'error');
    state.busy = false;
    updateControls();
    return;
  }

  let stream = null;
  let micEnabled = true;
  let audioOnly = false;
  const videoConstraints = {
    facingMode: { ideal: state.facingMode },
    width: { ideal: 1280 },
    height: { ideal: 720 },
  };
  const audioConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: audioConstraints });
  } catch (e1) {
    const name = e1 && e1.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      // maybe only the microphone was blocked — retry video-only
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
        micEnabled = false;
      } catch (e2) {
        showNotice('카메라·마이크 권한이 필요합니다. 주소창의 자물쇠/권한 아이콘에서 카메라와 마이크를 ‘허용’으로 바꾼 뒤 다시 시도해 주세요. (HTTPS 또는 localhost에서만 동작합니다)', 'error');
        state.busy = false;
        updateControls();
        return;
      }
    } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
        audioOnly = true;
      } catch (e2) {
        showNotice('카메라와 마이크를 찾을 수 없습니다. 기기 연결과 브라우저 권한을 확인해 주세요.', 'error');
        state.busy = false;
        updateControls();
        return;
      }
    } else {
      showNotice(`카메라를 시작하지 못했습니다: ${e1 && e1.message ? e1.message : e1}`, 'error');
      state.busy = false;
      updateControls();
      return;
    }
  }

  state.stream = stream;
  state.micEnabled = micEnabled && stream.getAudioTracks().length > 0;
  state.cameraAudioOnly = audioOnly || stream.getVideoTracks().length === 0;
  state.faceFailed = false;
  state.mode = 'camera';
  state.ending = false;
  state.session = {
    id: `s${Date.now()}`,
    mode: 'camera',
    questionId: q.id,
    questionText: q.text,
    targetSec: q.targetSec,
    startedAt: new Date().toISOString(),
    sampleDt: SAMPLE_DT,
    samples: [],
    transcript: [],
    durationSec: 0.5,
  };
  state.startedAtMs = performance.now();
  state.elapsed = 0;
  state.waveHist = [];
  state.liveStats = null;
  state.interimText = '';
  state.lastVoicedAt = 0;
  state.lastSampleAt = -1;
  state.lastHud = 0;
  state.lastWavePush = 0;
  state.lastTs = 0;
  state.face.reset();

  const cv = $('camVideo');
  cv.srcObject = stream;
  cv.classList.toggle('mirror', state.facingMode === 'user' && !state.cameraAudioOnly);
  cv.hidden = state.cameraAudioOnly;
  $('uploadVideo').hidden = true;
  $('stageIdle').hidden = true;
  $('playbar').hidden = true;
  $('btnFlip').hidden = state.cameraAudioOnly;
  if (!state.cameraAudioOnly) {
    try { await cv.play(); } catch (e) { /* autoplay usually allowed for getUserMedia streams */ }
  }

  // audio analysis
  if (state.micEnabled) {
    try {
      await state.audio.attachStream(stream);
    } catch (e) {
      state.micEnabled = false;
      showNotice(`오디오 분석을 시작하지 못했습니다: ${e && e.message ? e.message : e}`, 'warn');
    }
  }
  if (!state.micEnabled) {
    showNotice(state.cameraAudioOnly ? '마이크가 감지되지 않아 영상(시선) 분석만 진행합니다.' : '마이크 권한이 없어 시선·자세 분석만 진행합니다. 음성·전사 항목은 리포트에서 제외됩니다.', 'warn');
  }

  // local recording (camera sessions only)
  if (!state.cameraAudioOnly && Recorder.isSupported()) {
    try { state.recorder.start(stream); } catch (e) { /* recording unavailable */ }
  }

  // STT
  resetTranscriptUi();
  resetHudTiles();
  clearHudCanvas();
  setText('sourceChipText', 'CAMERA LIVE');
  if (state.micEnabled) {
    if (SttEngine.isSupported()) {
      state.stt = new SttEngine({
        getNow: () => state.elapsed,
        onFinal: (seg) => {
          if (state.mode !== 'camera' || !state.session) return;
          state.session.transcript.push(seg);
          state.interimText = '';
          lastTrSig = '';
        },
        onInterim: (txt) => { state.interimText = txt || ''; },
        onStatus: (st, code) => updateSttStatusUi(st, code),
      });
      state.stt.start();
    } else {
      updateSttStatusUi('unsupported');
    }
  } else {
    $('trStatus').textContent = '마이크가 없어 음성 인식을 사용하지 않습니다';
  }

  // face model (lazy)
  if (!state.cameraAudioOnly) {
    startFaceModel();
  }

  updateControls();
  state.busy = false;
  startLoop();
}

function startFaceModel() {
  if (state.face.status === 'ready') return;
  if (state.face.status === 'loading') return;
  state.face.load().catch(() => {
    state.faceFailed = true;
    showNotice('시각 분석 모델(FaceLandmarker)을 불러오지 못했습니다 — 네트워크 또는 CDN 차단일 수 있어요. 음성·전사 분석은 계속 진행됩니다.', 'warn');
  });
}

function updateSttStatusUi(st, code) {
  const el = $('trStatus');
  const label = {
    listening: '● 음성 인식 중 (ko-KR) — 말하면 자동으로 전사됩니다',
    stopped: '음성 인식이 중지되었습니다',
    idle: '대기 중',
    unsupported: '음성 인식 미지원 브라우저 — 시선·음성 분석은 계속됩니다',
    network: '음성 인식 엔진 연결 불안정 — 재연결 시도 중…',
    'network-off': '음성 인식 엔진 연결 실패 — 시각·음성 분석은 계속됩니다',
    error: `음성 인식 오류(${code || 'unknown'}) — 시각·음성 분석은 계속됩니다`,
  };
  if (el) el.textContent = label[st] || el.textContent;

  if (st === 'unsupported') {
    showNotice('이 브라우저는 실시간 음성 인식(Web Speech API)을 지원하지 않습니다. 시선·목소리 안정·침묵 분석은 계속되고, 세션 후 리포트에서 답변 텍스트를 직접 붙여넣어 구조 분석을 받을 수 있어요. (Chrome·Edge 권장)', 'warn');
  } else if (st === 'error' && (code === 'not-allowed' || code === 'service-not-allowed')) {
    showNotice('음성 인식 권한이 거부되었습니다. 시선·목소리 안정 분석은 계속됩니다.', 'warn');
  } else if (st === 'error' && code === 'audio-capture') {
    showNotice('음성 인식 엔진이 마이크를 잡지 못했습니다 — 시선·음성 분석은 계속됩니다.', 'warn');
  } else if (st === 'network' || st === 'network-off') {
    showNotice('음성 인식 엔진에 연결하지 못했습니다(네트워크). Chrome은 음성 인식에 인터넷 연결이 필요할 수 있어요 — 시선·음성 안정 분석은 계속되고, 세션 후 답변 텍스트를 직접 붙여넣어 구조 분석도 가능합니다.', 'warn');
  } else if (st === 'error') {
    showNotice(`음성 인식 오류(${code || 'unknown'}) — 시각·음성 분석은 계속됩니다.`, 'warn');
  }
}

// ─────────────── flip camera ───────────────
async function flipCamera() {
  if (state.mode !== 'camera' || state.busy || state.cameraAudioOnly) return;
  state.busy = true;
  const nextMode = state.facingMode === 'user' ? 'environment' : 'user';
  try {
    const newStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: nextMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    const old = state.stream;
    const audioTracks = old ? old.getAudioTracks() : [];
    if (old) old.getVideoTracks().forEach((t) => { try { t.stop(); } catch (e) { /* noop */ } });
    const merged = new MediaStream([...newStream.getVideoTracks(), ...audioTracks]);
    state.stream = merged;
    state.facingMode = nextMode;
    const cv = $('camVideo');
    cv.srcObject = merged;
    cv.classList.toggle('mirror', nextMode === 'user');
    try { await cv.play(); } catch (e) { /* noop */ }
    state.face.reset();
    if (Recorder.isSupported() && merged.getVideoTracks().length) {
      const restarted = state.recorder.restart(merged);
      if (restarted) toast('카메라를 전환했습니다 · 녹화가 새로 시작됩니다.');
    }
  } catch (e) {
    showNotice(`카메라를 전환하지 못했습니다: ${e && e.message ? e.message : e}`, 'warn');
  } finally {
    state.busy = false;
  }
}

// ─────────────── uploaded video ───────────────
function onFileSelected(file) {
  if (!file) return;
  if (!file.type || !file.type.startsWith('video/')) {
    showNotice('영상 파일(mp4, webm, mov 등)을 선택해 주세요.', 'warn');
    return;
  }
  finishActiveSilently();
  clearNotice();
  if (state.uploadUrl) {
    try { URL.revokeObjectURL(state.uploadUrl); } catch (e) { /* noop */ }
  }
  state.uploadUrl = URL.createObjectURL(file);
  state.faceFailed = false;
  state.face.reset();
  const q = getQuestion();
  state.session = {
    id: `v${Date.now()}`,
    mode: 'video',
    questionId: q.id,
    questionText: q.text,
    targetSec: q.targetSec,
    startedAt: new Date().toISOString(),
    sampleDt: SAMPLE_DT,
    samples: [],
    transcript: [],
    durationSec: 1,
  };
  state.mode = 'video';
  state.ending = false;
  state.elapsed = 0;
  state.waveHist = [];
  state.liveStats = null;
  state.interimText = '';
  state.lastVoicedAt = 0;
  state.lastSampleAt = -1;
  state.lastHud = 0;
  state.lastWavePush = 0;
  state.lastTs = 0;
  lastTrSig = '';

  const uv = $('uploadVideo');
  uv.src = state.uploadUrl;
  uv.load();
  try { uv.playbackRate = parseFloat($('speedSel').value || '1'); } catch (e) { /* noop */ }
  $('camVideo').hidden = true;
  $('uploadVideo').hidden = false;
  $('stageIdle').hidden = true;
  $('playbar').hidden = false;
  $('btnFlip').hidden = true;
  $('trStatus').textContent = '업로드 영상 분석 — 음성 인식(STT)은 마이크 세션에서만 지원됩니다';
  $('transcriptBox').innerHTML = '<span class="tr-empty">업로드 영상은 음성 인식을 지원하지 않습니다. 시선·고개·목소리 안정·침묵을 분석하고, 세션 후 리포트에서 답변 텍스트를 붙여넣어 구조 분석을 더할 수 있어요.</span>';
  resetHudTiles();
  clearHudCanvas();
  setText('sourceChipText', 'VIDEO FILE');
  updateControls();

  try { state.audio.attachElement(uv); } catch (e) { /* audio may be unavailable */ }
  startFaceModel();
  state.busy = false;
  startLoop();
  uv.play().then(() => {
    state.audio.resume();
    $('btnUploadPlay').hidden = true;
  }).catch(() => {
    $('btnUploadPlay').hidden = false;
  });
}

function setupUploadVideoListeners() {
  const uv = $('uploadVideo');
  uv.addEventListener('loadedmetadata', () => {
    if (state.mode !== 'video' || !state.session) return;
    if (Number.isFinite(uv.duration) && uv.duration > 0) state.session.durationSec = uv.duration;
    $('seekSlider').max = '100';
    setText('playTime', `00:00 / ${fmtMMSS(uv.duration)}`);
  });
  uv.addEventListener('timeupdate', () => {
    if (state.mode !== 'video') return;
    const dur = Number.isFinite(uv.duration) && uv.duration > 0 ? uv.duration : 0;
    const slider = $('seekSlider');
    if (dur && document.activeElement !== slider) slider.value = String((uv.currentTime / dur) * 100);
    setText('playTime', `${fmtMMSS(uv.currentTime)} / ${fmtMMSS(dur)}`);
  });
  uv.addEventListener('play', () => {
    $('btnPlayPause').textContent = '일시정지';
    $('btnUploadPlay').hidden = true;
    state.audio.resume();
  });
  uv.addEventListener('pause', () => {
    if (state.mode === 'video' && !uv.ended) $('btnPlayPause').textContent = '재생';
  });
  uv.addEventListener('ended', () => {
    if (state.mode === 'video' && !state.ending) finishSession('video-ended');
  });
  uv.addEventListener('seeking', () => {
    if (state.mode !== 'video' || !state.session) return;
    const t = uv.currentTime;
    // rewind analysis window when the user seeks backward: drop later samples
    state.session.samples = state.session.samples.filter((s) => s.t < t - 0.05);
    state.lastSampleAt = t - SAMPLE_DT;
    state.face.reset();
    lastTrSig = '';
  });
  uv.addEventListener('error', () => {
    if (state.mode === 'video') {
      showNotice('영상을 재생할 수 없습니다. 브라우저가 지원하는 형식(mp4/H.264, webm)인지 확인해 주세요.', 'error');
    }
  });
}

// ─────────────── finish → report ───────────────
async function finishSession(reason) {
  const mode = state.mode;
  if (mode === 'idle' || state.ending) return;
  state.ending = true;
  stopLoop();

  let fullSession = null;
  let recordingUrl = null;
  let mime = '';
  const isDemo = mode === 'demo';

  if (mode === 'demo') {
    fullSession = { ...(state.demo ? state.demo.session : buildDemoSession()) };
    fullSession.startedAt = new Date().toISOString();
  } else if (mode === 'camera') {
    state.elapsed = (performance.now() - state.startedAtMs) / 1000;
    if (state.stt) {
      const stt = state.stt;
      state.stt = null;
      try { await stt.stop(); } catch (e) { /* noop */ }
    }
    let recRes = null;
    try { recRes = await state.recorder.stop(); } catch (e) { recRes = null; }
    if (recRes && recRes.blob) {
      if (state.recordingBlobUrl) { try { URL.revokeObjectURL(state.recordingBlobUrl); } catch (e) { /* noop */ } }
      recordingUrl = URL.createObjectURL(recRes.blob);
      state.recordingBlobUrl = recordingUrl;
      mime = recRes.mime || '';
    }
    try { state.audio.detach(); } catch (e) { /* noop */ }
    if (state.stream) {
      state.stream.getTracks().forEach((t) => { try { t.stop(); } catch (e) { /* noop */ } });
      state.stream = null;
    }
    const cv = $('camVideo');
    try { cv.pause(); } catch (e) { /* noop */ }
    cv.srcObject = null;
    cv.hidden = true;
    cv.classList.remove('mirror');
    fullSession = state.session;
    fullSession.durationSec = Math.max(1, Math.round((state.elapsed || fullSession.samples.length * SAMPLE_DT || 1) * 100) / 100);
  } else if (mode === 'video') {
    const uv = $('uploadVideo');
    try { uv.pause(); } catch (e) { /* noop */ }
    try { state.audio.detach(); } catch (e) { /* noop */ }
    fullSession = state.session;
    const dur = Number.isFinite(uv.duration) && uv.duration > 0 ? uv.duration : state.elapsed;
    fullSession.durationSec = Math.max(1, Math.round((dur || 1) * 100) / 100);
    recordingUrl = state.uploadUrl;
    mime = 'video';
  }

  // UI cleanup
  state.mode = 'idle';
  state.stt = null;
  state.recorder.discard();
  $('stageIdle').hidden = true;
  $('playbar').hidden = true;
  $('btnFlip').hidden = true;
  $('uploadVideo').hidden = true;
  $('camVideo').hidden = true;
  updateControls();

  if (!fullSession || !fullSession.samples) {
    state.ending = false;
    finishActiveSilently();
    return;
  }

  let payload = null;
  try {
    const rd = buildReportData(fullSession);
    let history = loadHistory();
    if (!isDemo) {
      history = [...history, makeHistoryRecord(rd)].slice(-10);
      saveHistory(history);
    }
    payload = { rd, recordingUrl, isDemo, mode, history, startedAt: fullSession.startedAt, recordingMime: mime };
  } catch (err) {
    state.ending = false;
    finishActiveSilently();
    showNotice(`리포트를 계산하지 못했습니다: ${err && err.message ? err.message : err}`, 'error');
    return;
  }

  state.reportPayload = payload;
  state.ending = false;
  showReport(payload);
}

function showReport(payload) {
  closeReportVideo();
  document.body.classList.add('report-open');
  $('hudView').hidden = true;
  $('reportView').hidden = false;
  renderReport($('reportView'), payload, reportHandlers);
  setText('sourceChipText', 'REPORT');
  try { window.scrollTo(0, 0); } catch (e) { /* noop */ }
}

function closeReportVideo() {
  const rv = $('reportView').querySelector('#reviewVideo');
  if (rv) { try { rv.pause(); } catch (e) { /* noop */ } }
}

function closeReport() {
  closeReportVideo();
  document.body.classList.remove('report-open');
  $('reportView').hidden = true;
  $('reportView').innerHTML = '';
  $('hudView').hidden = false;
  state.reportPayload = null;
  clearHudCanvas();
  resetHudTiles();
  resetTranscriptUi();
  $('stageIdle').hidden = false;
  updateControls();
  try { window.scrollTo(0, 0); } catch (e) { /* noop */ }
}

const reportHandlers = {
  onRetrySame: () => {
    const payload = state.reportPayload;
    const s = payload ? payload.rd.session : null;
    const q = s ? { text: s.questionText, id: s.questionId, targetSec: s.targetSec } : null;
    closeReport();
    if (q) applyQuestion(q);
    startCamera();
  },
  onNewSession: () => {
    closeReport();
  },
  onReplayDemo: () => {
    closeReport();
    startDemo();
  },
  onClearHistory: () => {
    saveHistory([]);
    if (state.reportPayload) {
      state.reportPayload.history = [];
      renderReport($('reportView'), state.reportPayload, reportHandlers);
      toast('연습 기록을 모두 삭제했습니다.');
    }
  },
  onManualAnalyze: (text) => {
    applyManualTranscript(text);
  },
};

function applyManualTranscript(text) {
  const payload = state.reportPayload;
  if (!payload) return;
  const session = payload.rd.session;
  const clean = text.replace(/\s+/g, ' ').trim();
  const syl = countSyllables(clean);
  const estDur = Math.min(session.durationSec || 60, Math.max(1.5, syl / 5.2));
  session.transcript = [{ t0: 0, t1: estDur, text: clean, confidence: 0, final: true }];
  try {
    const rd = buildReportData(session);
    payload.rd = rd;
    if (!payload.isDemo) {
      const hist = loadHistory();
      if (hist.length) {
        hist[hist.length - 1] = makeHistoryRecord(rd);
        saveHistory(hist);
        payload.history = hist;
      }
    }
    renderReport($('reportView'), payload, reportHandlers);
    toast('입력한 텍스트로 다시 분석했습니다.');
  } catch (err) {
    toast(`재분석에 실패했습니다: ${err && err.message ? err.message : err}`);
  }
}

// ─────────────── wiring ───────────────
function wire() {
  $('qPresets').addEventListener('click', (ev) => {
    const btn = ev.target instanceof Element ? ev.target.closest('[data-qid]') : null;
    if (!btn || btn.disabled) return;
    selectQuestion(btn.getAttribute('data-qid'));
  });
  $('qInput').addEventListener('input', onQInput);

  $('btnDemo').addEventListener('click', () => startDemo());
  $('btnStart').addEventListener('click', () => startCamera());
  $('btnFlip').addEventListener('click', () => flipCamera());
  $('btnStop').addEventListener('click', () => finishSession('user-stop'));
  $('btnQuickReport').addEventListener('click', () => finishSession('quick-report'));
  $('fileInput').addEventListener('change', (ev) => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (f) onFileSelected(f);
  });

  $('btnPlayPause').addEventListener('click', () => {
    const uv = $('uploadVideo');
    if (!uv) return;
    if (uv.paused) uv.play().catch(() => {}); else uv.pause();
  });
  $('btnUploadPlay').addEventListener('click', () => {
    const uv = $('uploadVideo');
    uv.play().then(() => { state.audio.resume(); $('btnUploadPlay').hidden = true; }).catch(() => {});
  });
  $('seekSlider').addEventListener('input', () => {
    const uv = $('uploadVideo');
    const dur = Number.isFinite(uv.duration) && uv.duration > 0 ? uv.duration : 0;
    if (!dur) return;
    uv.currentTime = (parseFloat($('seekSlider').value) / 100) * dur;
  });
  $('speedSel').addEventListener('change', () => {
    const uv = $('uploadVideo');
    try { uv.playbackRate = parseFloat($('speedSel').value || '1'); } catch (e) { /* noop */ }
  });
  setupUploadVideoListeners();

  // pause demo/camera loops when tab hidden? keep running (Web Audio/STT rely on active tab anyway)
}

function init() {
  renderPresets('intro');
  selectQuestion('intro');
  resetHudTiles();
  resetTranscriptUi();
  updateControls();
  wire();
  // expose a tiny read-only debug surface for verification tooling
  window.__COACH__ = {
    state,
    getErrors: () => (window.__COACH_ERRORS__ || []).slice(),
    demoStats: () => {
      const s = buildDemoSession();
      const rd = buildReportData(s);
      return { durationSec: s.durationSec, samples: s.samples.length, scores: rd.scores, events: rd.stats.events, coaching: rd.coaching.map((c) => ({ type: c.type, title: c.title })) };
    },
  };
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
