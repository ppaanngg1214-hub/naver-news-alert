// Deterministic simulated interview session for DEMO MODE (no camera, no mic,
// no model download). Produces the exact same session schema as a live camera
// session, so scoring / report code runs identically.

import { countSyllables } from './text.js';
import { SAMPLE_DT, QUESTIONS } from './config.js';
import {
  clamp, clamp01, mulberry32, TAU, hexA, COLORS, rad,
} from './utils.js';
import { drawBracketBox } from './hud-draw.js';

const DEMO_RATE = 5.4; // syllables / second (≈ 324 syl/min)
const DEMO_SEED = 20261224;

const SCRIPT = [
  { text: '안녕하세요, 저는 B2B 데이터 서비스를 4년간 기획해 온 서비스 기획자입니다.', conf: 0.94, gap: 0.4 },
  { text: '핵심은 하나입니다. 현장 담당자가 데이터를 따로 분석하지 않아도 바로 일할 수 있게 만드는 사람입니다.', conf: 0.93, gap: 1.7 },
  { text: '최근에는 음 사내 물류 서비스에서 주문 오류를 확인하는 화면을 맡았습니다.', conf: 0.95, gap: 0.4 },
  { text: '당시 데이터 파이프라인을 제가 직접 정리해서 오류 확인 리드 타임을 3일에서 30분으로 줄였습니다.', conf: 0.71, gap: 2.4 },
  { text: '어, 처음에는 개발팀과 기준이 달라서 약간 서로 다른 숫자를 보고 있었습니다.', conf: 0.93, gap: 0.5 },
  { text: '그래서 현장의 불편을 먼저 기록했습니다. 2주 동안 40건을 관찰해서 기준표 한 장으로 정리했어요.', conf: 0.90, gap: 1.8 },
  { text: '그, 뭐랄까, 팀이 같은 언어로 일하게 되면서 있잖아요, 회의 시간도 절반으로 줄었습니다.', conf: 0.64, gap: 0.45 },
  { text: '데이터를 보여 주는 데서 끝내지 않고 현장의 행동을 바꾸는 기획자가 되겠습니다.', conf: 0.91, gap: 1.6 },
  { text: '솔직히 아직은 부족한 부분도 있지만, 아마 이번 역할에서는 꼭, 뭐, 기여할 수 있을 것 같습니다.', conf: 0.88, gap: 0.4 },
  { text: '감사합니다.', conf: 0.90, gap: 0 },
];

let cached = null;

export function buildDemoSession() {
  if (cached) return cached;
  const rng = mulberry32(DEMO_SEED);

  // 1) lay out transcript segments on a timeline
  const transcript = [];
  let cursor = 0.3;
  for (const item of SCRIPT) {
    const syl = Math.max(3, countSyllables(item.text));
    const dur = syl / DEMO_RATE;
    const t0 = Math.round(cursor * 100) / 100;
    const t1 = Math.round((cursor + dur) * 100) / 100;
    transcript.push({ t0, t1, text: item.text, confidence: item.conf, final: true });
    cursor = t1 + item.gap;
  }
  const last = transcript[transcript.length - 1];
  const durationSec = Math.round(last.t1 * 100) / 100;

  // 2) anchored windows for gaze drift & voice tremor (relative to segments)
  const win = (i, a, b) => {
    const s = transcript[i];
    const span = s.t1 - s.t0;
    return [s.t0 + span * a, s.t0 + span * b];
  };
  const driftWindows = [win(2, 0.55, 0.95), win(5, 0.72, 0.99), win(7, 0.02, 0.44)];
  const tremorWindows = [win(6, 0.15, 0.80), win(8, 0.25, 0.85)];

  // blink schedule (~14/min)
  const blinks = [];
  for (let bt = 1.6; bt < durationSec - 0.4; bt += 4.1 + rng() * 0.9) blinks.push(bt);

  // 3) generate telemetry samples at SAMPLE_DT
  const samples = [];
  let t = 0;
  while (t <= durationSec + 1e-6) {
    const seg = transcript.find((s) => t >= s.t0 - 0.02 && t <= s.t1);
    const active = !!seg;
    const inDrift = driftWindows.some((w) => t >= w[0] && t <= w[1]);
    const inTremor = tremorWindows.some((w) => t >= w[0] && t <= w[1]);
    const jitter = () => rng() - 0.5;

    const voiced = active;
    const db = active
      ? clamp(-23 + 2.2 * Math.sin(t * 0.55) + 1.8 * Math.sin(t * 2.1 + 1.3) + jitter() * 3.0, -40, -8)
      : clamp(-62 + jitter() * 2.0, -68, -58);
    const pitchHz = active
      ? 172 + 12 * Math.sin(t * 0.8) + 6 * Math.sin(t * 2.3 + 0.4) + jitter() * 8
      : 0;
    let tremor = active ? clamp(0.10 + 0.06 * Math.sin(t * 1.7) + rng() * 0.05, 0, 0.3) : 0;
    if (active && inTremor) tremor = clamp(0.66 + 0.07 * Math.sin(t * 7.0) + jitter() * 0.08, 0, 0.95);
    const lip = active ? clamp01(0.35 + 0.35 * Math.abs(Math.sin(t * 9.2)) + jitter() * 0.15) : 0.02;

    // head pose
    let yaw = 4.5 * Math.sin(t * 0.31 + 0.5) + 2.2 * Math.sin(t * 0.83) + jitter() * 2.0;
    const pitch = 4.8 * Math.sin(t * 0.27 + 1.1) + 2.0 * Math.sin(t * 0.71) + jitter() * 1.6;
    const roll = 2.8 * Math.sin(t * 0.23 + 0.2) + jitter() * 1.2;
    if (inDrift) yaw += 11.5;
    yaw = clamp(yaw, -38, 38);

    const gazeDev = inDrift
      ? clamp(0.78 + 0.08 * Math.sin(t * 3.0) + jitter() * 0.08, 0.55, 1.2)
      : clamp(0.14 + 0.09 * Math.abs(Math.sin(t * 0.5)) + rng() * 0.06, 0.05, 0.45);
    const gazeOn = !inDrift && gazeDev < 0.55;

    // blink state at this sample + cumulative count
    let blinkV = 0.05;
    for (const b of blinks) if (t >= b && t < b + 0.22) blinkV = 0.82;
    const blinkCount = blinks.filter((b) => b <= t).length;

    samples.push({
      t: Math.round(t * 100) / 100,
      hasFace: true,
      gazeOn,
      gazeDev: Math.round(gazeDev * 1000) / 1000,
      yaw: Math.round(yaw * 100) / 100,
      pitch: Math.round(pitch * 100) / 100,
      roll: Math.round(roll * 100) / 100,
      blinkV,
      blinkCount,
      lip: Math.round(lip * 1000) / 1000,
      db: Math.round(db * 10) / 10,
      pitchHz: Math.round(pitchHz * 10) / 10,
      voiced,
      tremor: Math.round(tremor * 1000) / 1000,
    });
    t = Math.round((t + SAMPLE_DT) * 100) / 100;
  }

  const introQ = QUESTIONS.find((q) => q.id === 'intro');
  cached = {
    id: 'demo-session',
    mode: 'demo',
    questionId: 'intro',
    questionText: introQ.text,
    targetSec: introQ.targetSec,
    startedAt: new Date().toISOString(),
    durationSec,
    sampleDt: SAMPLE_DT,
    samples,
    transcript,
  };
  return cached;
}

// live snapshot at simulated time (returns the nearest sample + running drift duration)
export function demoSampleAt(session, simT) {
  const arr = session.samples;
  if (!arr.length) return null;
  let lo = 0;
  let hi = arr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arr[mid].t <= simT) lo = mid;
    else hi = mid - 1;
  }
  const s = arr[lo];
  // current continuous gaze-drift duration
  let gazeOffDur = 0;
  if (s.gazeOn === false) {
    let k = lo;
    while (k >= 0 && arr[k].gazeOn === false) k--;
    gazeOffDur = Math.max(0, simT - arr[k + 1].t);
  }
  return { sample: s, gazeOffDur, idx: lo };
}

// Partial session slice (for live HUD telemetry + mini timeline while demo plays)
export function demoPartialSession(session, simT) {
  const samples = session.samples.filter((s) => s.t <= simT + 1e-6);
  const transcript = [];
  for (const seg of session.transcript) {
    if (seg.t0 > simT) break;
    const cut = Math.min(1, (simT - seg.t0) / Math.max(0.2, seg.t1 - seg.t0));
    if (cut <= 0) continue;
    if (cut >= 0.999) {
      transcript.push(seg);
    } else {
      const chars = Math.max(1, Math.floor(seg.text.length * cut));
      transcript.push({ ...seg, text: seg.text.slice(0, chars), t1: simT, final: false });
    }
  }
  return {
    ...session,
    durationSec: Math.max(1, Math.min(session.durationSec, simT)),
    samples,
    transcript,
  };
}

// ─────────────── Procedural demo face renderer ───────────────
function drawEye(ctx, ex, ey, ew, eh, blink, gH, gV, color, offColor) {
  const openness = clamp01(1 - blink * 1.05);
  const h = Math.max(0.5, eh * openness);
  ctx.save();
  ctx.translate(ex, ey);
  // eye almond
  ctx.beginPath();
  ctx.moveTo(-ew / 2, 0);
  ctx.quadraticCurveTo(0, -h, ew / 2, 0);
  ctx.quadraticCurveTo(0, h, -ew / 2, 0);
  ctx.closePath();
  ctx.fillStyle = 'rgba(4,10,18,0.55)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(150,230,255,0.55)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  if (openness > 0.25) {
    const ir = ew * 0.21;
    const ix = clamp(gH * ew * 0.22, -ew * 0.24, ew * 0.24);
    const iy = clamp(gV * ew * 0.13, -h * 0.45, h * 0.45);
    ctx.beginPath();
    ctx.arc(ix, iy, ir, 0, Math.PI * 2);
    ctx.strokeStyle = offColor || color;
    ctx.lineWidth = 2;
    ctx.shadowColor = offColor || color;
    ctx.shadowBlur = 8;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(ix, iy, Math.max(1.3, ir * 0.36), 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(235,252,255,0.95)';
    ctx.fill();
    // crosshair ticks
    const tr = ir * 1.55;
    ctx.strokeStyle = hexA(offColor || color, 0.75);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ix - tr, iy); ctx.lineTo(ix - ir * 1.08, iy);
    ctx.moveTo(ix + ir * 1.08, iy); ctx.lineTo(ix + tr, iy);
    ctx.moveTo(ix, iy - tr); ctx.lineTo(ix, iy - ir * 1.08);
    ctx.moveTo(ix, iy + ir * 1.08); ctx.lineTo(ix, iy + tr);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawDemoStage(ctx, W, H, snap, tSec) {
  ctx.clearRect(0, 0, W, H);
  // backdrop
  const bg = ctx.createRadialGradient(W * 0.5, H * 0.42, 10, W * 0.5, H * 0.5, Math.max(W, H) * 0.78);
  bg.addColorStop(0, '#101d30');
  bg.addColorStop(0.55, '#0a1220');
  bg.addColorStop(1, '#05080e');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // faint grid
  ctx.save();
  ctx.strokeStyle = 'rgba(120,170,220,0.055)';
  ctx.lineWidth = 1;
  const step = Math.max(26, Math.round(Math.max(W, H) / 22));
  ctx.beginPath();
  for (let x = (W / 2) % step; x < W; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
  for (let y = (H / 2) % step; y < H; y += step) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
  ctx.stroke();
  ctx.restore();

  // moving scan line
  const scanY = ((tSec * 0.16) % 1) * H;
  const scanGrad = ctx.createLinearGradient(0, scanY - 36, 0, scanY + 36);
  scanGrad.addColorStop(0, 'rgba(0,240,255,0)');
  scanGrad.addColorStop(0.5, 'rgba(0,240,255,0.055)');
  scanGrad.addColorStop(1, 'rgba(0,240,255,0)');
  ctx.fillStyle = scanGrad;
  ctx.fillRect(0, scanY - 36, W, 72);

  const s = Math.min(W, H) * 0.27;
  const gH = clamp((snap.yaw || 0) / 30, -1.3, 1.3);
  const gV = clamp((snap.pitch || 0) / 40, -1, 1);
  const on = snap.gazeOn !== false;
  const offColor = snap.gazeOffDur >= 1.8 ? COLORS.crimson : COLORS.amber;
  const color = on ? COLORS.cyan : offColor;
  const cx = W / 2 + (snap.yaw || 0) * 0.55;
  const cy = H * 0.47 + (snap.pitch || 0) * 0.38;

  // bracket box around subject
  const bx = cx - s * 1.28;
  const by = cy - s * 1.42;
  drawBracketBox(ctx, bx, by, s * 2.56, s * 2.84, hexA(color, 0.5), 18, 1.6, 0.9);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rad(snap.roll || 0));

  // face contour (subtle mesh)
  ctx.beginPath();
  for (let k = 0; k <= 44; k++) {
    const a = (k / 44) * TAU;
    const rx = s * 0.86 * (1 + 0.05 * Math.cos(2 * a + 0.4));
    const ry = s * 1.1;
    const x = Math.cos(a) * rx;
    const y = Math.sin(a) * ry - s * 0.02;
    if (k === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = hexA(color, 0.045);
  ctx.fill();
  ctx.strokeStyle = hexA(color, 0.6);
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // inner wireframe contour
  ctx.beginPath();
  for (let k = 0; k <= 36; k++) {
    const a = (k / 36) * TAU;
    ctx.lineTo(Math.cos(a) * s * 0.68, Math.sin(a) * s * 0.9 - s * 0.02);
  }
  ctx.closePath();
  ctx.strokeStyle = hexA(color, 0.2);
  ctx.lineWidth = 1;
  ctx.stroke();

  // vertical & horizontal guides
  ctx.strokeStyle = hexA(color, 0.12);
  ctx.beginPath();
  ctx.moveTo(0, -s * 1.08); ctx.lineTo(0, s * 1.06);
  ctx.moveTo(-s * 0.84, 0); ctx.lineTo(s * 0.84, 0);
  ctx.stroke();

  // mesh dots
  ctx.fillStyle = hexA(color, 0.35);
  for (let k = 0; k < 44; k += 2) {
    const a = (k / 44) * TAU;
    const x = Math.cos(a) * s * 0.86;
    const y = Math.sin(a) * s * 1.1 - s * 0.02;
    ctx.beginPath();
    ctx.arc(x, y, 1.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // eyes
  const ew = s * 0.40;
  const eh = s * 0.15;
  drawEye(ctx, -s * 0.36, -s * 0.14, ew, eh, snap.blinkV || 0, gH, gV, color, on ? null : offColor);
  drawEye(ctx, s * 0.36, -s * 0.14, ew, eh, snap.blinkV || 0, gH, gV, color, on ? null : offColor);

  // brows
  ctx.strokeStyle = 'rgba(160,225,255,0.3)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-s * 0.56, -s * 0.38); ctx.quadraticCurveTo(-s * 0.36, -s * 0.46, -s * 0.17, -s * 0.39);
  ctx.moveTo(s * 0.17, -s * 0.39); ctx.quadraticCurveTo(s * 0.36, -s * 0.46, s * 0.56, -s * 0.38);
  ctx.stroke();

  // nose
  ctx.strokeStyle = 'rgba(160,225,255,0.25)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(-s * 0.02, -s * 0.06);
  ctx.quadraticCurveTo(-s * 0.09, s * 0.24, 0, s * 0.3);
  ctx.quadraticCurveTo(s * 0.09, s * 0.27, s * 0.05, s * 0.22);
  ctx.stroke();

  // lips (amber, opening with lip activity)
  const lipOpen = (snap.lip || 0.05);
  const my = s * 0.56;
  const mw = s * 0.44;
  const open = s * 0.03 + lipOpen * s * 0.17;
  ctx.beginPath();
  ctx.moveTo(-mw, my);
  ctx.quadraticCurveTo(0, my - s * 0.06 - open * 0.25, mw, my);
  ctx.quadraticCurveTo(0, my + open, -mw, my);
  ctx.closePath();
  ctx.fillStyle = `rgba(245,158,11,${0.1 + lipOpen * 0.22})`;
  ctx.fill();
  ctx.strokeStyle = snap.voiced === false ? 'rgba(245,158,11,0.45)' : 'rgba(245,158,11,0.92)';
  ctx.lineWidth = 1.7;
  ctx.shadowColor = '#f59e0b';
  ctx.shadowBlur = 4 + lipOpen * 10;
  ctx.stroke();
  ctx.shadowBlur = 0;

  // gaze vector when off-axis
  if (!on) {
    const dev = snap.gazeDev || 0.8;
    const len = s * (0.34 + 0.3 * clamp01(dev));
    const dx = Math.sign(snap.yaw || 0) || 1;
    const ex = dx * s * 0.36;
    const ey = -s * 0.14;
    ctx.strokeStyle = hexA(offColor, 0.85);
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(ex + dx * s * 0.1, ey);
    ctx.lineTo(ex + dx * len, ey + gV * s * 0.1);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();

  // watermark
  ctx.save();
  ctx.font = "700 10px 'JetBrains Mono', ui-monospace, Menlo, monospace";
  ctx.fillStyle = 'rgba(140,170,200,0.5)';
  ctx.textAlign = 'center';
  ctx.fillText('SYNTHETIC SUBJECT · NO CAMERA FEED', W / 2, H - 22);
  ctx.restore();
}
