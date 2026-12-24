// Face HUD · real pipeline — MediaPipe Tasks Vision FaceLandmarker (478 pts + blendshapes + transform matrix)
// Loaded lazily from jsDelivr CDN when the user switches to camera / uploaded video in Mode A.

import { clamp, expSmooth, deg, COLORS } from './utils.js';
import {
  createFaceMetrics, drawBracketBox, drawChipText, drawGazeVector, drawPoseGizmo,
} from './face-core.js';

const CDN_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

const LIP_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
const LIP_INNER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];
const LIP_ALL = [...LIP_OUTER, ...LIP_INNER];
const IRIS_R = [468, 469, 470, 471, 472];
const IRIS_L = [473, 474, 475, 476, 477];

export function coverTransform(vw, vh, W, H) {
  const scale = Math.max(W / Math.max(1, vw), H / Math.max(1, vh));
  const dw = vw * scale;
  const dh = vh * scale;
  return { dx: (W - dw) / 2, dy: (H - dh) / 2, dw, dh, scale };
}

export class FaceReal {
  constructor() {
    this.metrics = createFaceMetrics();
    this.status = 'idle'; // idle | loading | ready | error
    this.error = null;
    this.module = null;
    this.landmarker = null;
    this._loading = null;
    this.lastTs = 0;
    this.lastVt = -1;
    this.lastLm = null;
    this.lastBs = null;
    this.lastMat = null;
    this.hasRun = false;
    // smoothing state
    this.gH = 0;
    this.gV = 0;
    this.yaw = 0;
    this.pitch = 0;
    this.roll = 0;
    this.prevLipPx = null;
    this.prevLipT = 0;
    this.dirX = 0;
    this.dirY = -0.4;
    this.tess = null;
  }

  reset() {
    this.lastLm = null;
    this.lastBs = null;
    this.lastVt = -1;
    this.prevLipPx = null;
    this.gH = 0; this.gV = 0; this.yaw = 0; this.pitch = 0; this.roll = 0;
    this.metrics.hasData = false;
  }

  async load() {
    if (this.status === 'ready' && this.landmarker) return;
    if (this._loading) return this._loading;
    this.status = 'loading';
    this.error = null;
    this._loading = (async () => {
      const mod = await import(`${CDN_BASE}/vision_bundle.mjs`);
      this.module = mod;
      const vision = await mod.FilesetResolver.forVisionTasks(`${CDN_BASE}/wasm`);
      const common = {
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      };
      const base = { modelAssetPath: MODEL_URL, delegate: 'GPU' };
      try {
        this.landmarker = await mod.FaceLandmarker.createFromOptions(vision, { baseOptions: base, ...common });
      } catch (e1) {
        // GPU delegate unavailable → fall back to CPU
        this.landmarker = await mod.FaceLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' }, ...common,
        });
      }
      this.tess = mod.FaceLandmarker && mod.FaceLandmarker.FACE_LANDMARKS_TESSELATION
        ? mod.FaceLandmarker.FACE_LANDMARKS_TESSELATION
        : null;
      this.status = 'ready';
    })();
    try {
      await this._loading;
    } catch (err) {
      this.status = 'error';
      this.error = err && err.message ? err.message : String(err);
      throw err;
    } finally {
      this._loading = null;
    }
  }

  _noData(m) {
    m.hasData = false;
    m.blink.value = 0;
    return m;
  }

  tick(now, dt, env) {
    const { ctx, W, H, video, live } = env;
    const m = this.metrics;
    if (this.status !== 'ready' || !this.landmarker) {
      return this._noData(m);
    }
    if (!video || video.readyState < 2 || !video.videoWidth) {
      return this._noData(m);
    }

    // run inference when the frame changed (live camera always) or nothing cached yet
    const vt = live ? -1 : video.currentTime;
    if (live || vt !== this.lastVt || !this.hasRun) {
      const ts = Math.max(this.lastTs + 1, Math.round(performance.now()));
      let res = null;
      try {
        res = this.landmarker.detectForVideo(video, ts);
      } catch (err) {
        console.warn('FaceLandmarker detect failed', err);
        return this._noData(m);
      }
      this.lastTs = ts;
      this.lastVt = vt;
      this.hasRun = true;
      this.lastLm = res && res.faceLandmarks && res.faceLandmarks.length ? res.faceLandmarks[0] : null;
      this.lastBs = res && res.faceBlendshapes && res.faceBlendshapes.length ? res.faceBlendshapes[0].categories : null;
      this.lastMat = res && res.facialTransformationMatrixes && res.facialTransformationMatrixes.length
        ? res.facialTransformationMatrixes[0]
        : null;
    }

    const lm = this.lastLm;
    if (!lm) {
      this._drawScanning(ctx, W, H, env.nowSec || this.lastTs / 1000);
      return this._noData(m);
    }

    // ── coordinate transform (video → canvas cover fit) ──
    const T = coverTransform(video.videoWidth, video.videoHeight, W, H);
    const px = (i) => [T.dx + lm[i].x * T.dw, T.dy + lm[i].y * T.dh];

    // ── blendshape map ──
    let bs = null;
    if (this.lastBs) {
      bs = {};
      for (const c of this.lastBs) bs[c.categoryName] = c.score;
    }

    // ── gaze from iris landmarks ──
    const irisPx = (arr) => {
      let x = 0, y = 0;
      for (const i of arr) { const p = px(i); x += p[0]; y += p[1]; }
      return [x / arr.length, y / arr.length];
    };
    const iR = irisPx(IRIS_R);
    const iL = irisPx(IRIS_L);
    const eRo = px(33), eRi = px(133), eLi = px(362), eLo = px(263);
    const tR = (iR[0] - eRo[0]) / Math.max(1e-3, Math.abs(eRi[0] - eRo[0])) * Math.sign(eRi[0] - eRo[0] || 1);
    const tL = (iL[0] - eLi[0]) / Math.max(1e-3, Math.abs(eLo[0] - eLi[0])) * Math.sign(eLo[0] - eLi[0] || 1);
    const hRaw = clamp((((tR - 0.5) + (tL - 0.5)) / 2) * 2.7, -1.4, 1.4);

    // vertical gaze (hold when eyes nearly closed)
    const topR = px(159), botR = px(145), topL = px(386), botL = px(374);
    const eyeHR = Math.abs(botR[1] - topR[1]);
    const eyeHL = Math.abs(botL[1] - topL[1]);
    const eyeWR = Math.abs(eRi[0] - eRo[0]);
    let vRaw = this.gV / 0.85;
    if (eyeHR > eyeWR * 0.16 && eyeHL > Math.abs(eLo[0] - eLi[0]) * 0.16) {
      const vR = (iR[1] - (topR[1] + botR[1]) / 2) / Math.max(1, eyeHR * 0.5);
      const vL = (iL[1] - (topL[1] + botL[1]) / 2) / Math.max(1, eyeHL * 0.5);
      vRaw = ((vR + vL) / 2) * 0.85;
    }
    const vTarget = clamp(vRaw, -1.35, 1.35);
    this.gH = expSmooth(this.gH, hRaw, 18, dt);
    this.gV = expSmooth(this.gV, vTarget, 18, dt);

    // ── blink / lips from blendshapes (fallback: geometry) ──
    let blinkV;
    let open;
    let stretch;
    if (bs && bs.eyeBlinkLeft !== undefined) {
      blinkV = clamp(((bs.eyeBlinkLeft || 0) + (bs.eyeBlinkRight || 0)) / 2, 0, 1);
      open = clamp((bs.jawOpen || 0) * 1.25, 0, 1);
      stretch = clamp(((bs.mouthStretchLeft || 0) + (bs.mouthStretchRight || 0)) / 2, 0, 1);
    } else {
      const ratioR = eyeHR / Math.max(1, eyeWR);
      blinkV = clamp(1 - (ratioR - 0.06) / 0.16, 0, 1);
      const lipGap = Math.hypot(px(13)[0] - px(14)[0], px(13)[1] - px(14)[1]);
      const faceH0 = Math.max(1, Math.hypot(px(10)[0] - px(152)[0], px(10)[1] - px(152)[1]));
      open = clamp((lipGap / faceH0 - 0.015) * 6, 0, 1);
      const mouthW = Math.hypot(px(61)[0] - px(291)[0], px(61)[1] - px(291)[1]);
      stretch = clamp((mouthW / faceH0 - 0.42) * 2.2, 0, 1);
    }

    // ── lip motion delta (frame-to-frame landmark displacement, normalized) ──
    const faceTop = px(10), faceChin = px(152);
    const faceHpx = Math.max(1, Math.hypot(faceChin[0] - faceTop[0], faceChin[1] - faceTop[1]));
    const lipPx = new Float32Array(80);
    LIP_ALL.forEach((idx, k) => { lipPx[k * 2] = T.dx + lm[idx].x * T.dw; lipPx[k * 2 + 1] = T.dy + lm[idx].y * T.dh; });
    let rawDelta = 0;
    if (this.prevLipPx && now - this.prevLipT < 400) {
      let sum = 0;
      for (let k = 0; k < 80; k++) sum += Math.abs(lipPx[k] - this.prevLipPx[k]);
      rawDelta = clamp((sum / 80 / faceHpx) * 100 * 85, 0, 100);
    }
    this.prevLipPx = lipPx;
    this.prevLipT = now;

    // ── head pose (geometric estimate) ──
    const nose = px(1);
    const c234 = px(234), c454 = px(454);
    const cheekMidX = (c234[0] + c454[0]) / 2;
    const cheekW = Math.abs(c454[0] - c234[0]) + 1;
    const yawT = clamp(((nose[0] - cheekMidX) / cheekW) * 95, -55, 55);
    const eyeMidY = (eRo[1] + eLo[1]) / 2;
    const lipRef = px(13);
    const rP = (nose[1] - eyeMidY) / Math.max(1, lipRef[1] - eyeMidY);
    const pitchT = clamp((rP - 0.55) * 150, -45, 45);
    const rollT = clamp(deg(Math.atan2(eLo[1] - eRo[1], eLo[0] - eRo[0])), -45, 45);
    this.yaw = expSmooth(this.yaw, yawT, 9, dt);
    this.pitch = expSmooth(this.pitch, pitchT, 9, dt);
    this.roll = expSmooth(this.roll, rollT, 10, dt);

    // ── metrics ──
    m.hasData = true;
    m.gaze.h = this.gH;
    m.gaze.v = this.gV;
    m.pose.yaw = this.yaw;
    m.pose.pitch = this.pitch;
    m.pose.roll = this.roll;
    m.lips.open = open;
    m.lips.stretch = stretch;
    m.lips.delta = rawDelta;
    m.blink.value = blinkV;
    m.matrix = this.lastMat ? this.lastMat.data : null;

    // ════════════════ overlays ════════════════
    const yawRad = (this.yaw * Math.PI) / 180;
    const pitchRad = (this.pitch * Math.PI) / 180;
    const rollRad = (this.roll * Math.PI) / 180;

    // tessellation wireframe
    ctx.save();
    if (this.tess && this.tess.length) {
      ctx.strokeStyle = 'rgba(0,240,255,0.13)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let k = 0; k < this.tess.length; k++) {
        const c = this.tess[k];
        const a = px(c.start);
        const b = px(c.end);
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
      }
      ctx.stroke();
    }
    // landmark dots (every 3rd for clarity)
    ctx.fillStyle = 'rgba(110,240,255,0.4)';
    for (let i = 0; i < Math.min(lm.length, 468); i += 3) {
      const p = px(i);
      ctx.beginPath();
      ctx.arc(p[0], p[1], 1, 0, Math.PI * 2);
      ctx.fill();
    }

    // iris targets
    for (const ic of [iR, iL]) {
      let r = 0;
      if (blinkV < 0.55) {
        const ring = ic === iR ? IRIS_R : IRIS_L;
        for (const idx of ring) {
          const p = px(idx);
          r += Math.hypot(p[0] - ic[0], p[1] - ic[1]);
        }
        r = Math.max(4, (r / ring.length) * 1.25);
        ctx.strokeStyle = 'rgba(0,240,255,0.95)';
        ctx.lineWidth = 2;
        ctx.shadowColor = '#00f0ff';
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.arc(ic[0], ic[1], r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = 'rgba(234,252,255,0.95)';
        ctx.beginPath();
        ctx.arc(ic[0], ic[1], Math.max(1.5, r * 0.38), 0, Math.PI * 2);
        ctx.fill();
        // crosshair ticks
        ctx.strokeStyle = 'rgba(0,240,255,0.75)';
        ctx.lineWidth = 1;
        const tr = r * 1.5;
        ctx.beginPath();
        ctx.moveTo(ic[0] - tr, ic[1]); ctx.lineTo(ic[0] - r * 1.08, ic[1]);
        ctx.moveTo(ic[0] + r * 1.08, ic[1]); ctx.lineTo(ic[0] + tr, ic[1]);
        ctx.moveTo(ic[0], ic[1] - tr); ctx.lineTo(ic[0], ic[1] - r * 1.08);
        ctx.moveTo(ic[0], ic[1] + r * 1.08); ctx.lineTo(ic[0], ic[1] + tr);
        ctx.stroke();
      }
    }

    // lip 40-point contour
    const outerPx = LIP_OUTER.map(px);
    const innerPx = LIP_INNER.map(px);
    const glow = clamp(m.lips.smooth / 55, 0, 1);
    ctx.beginPath();
    outerPx.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = `rgba(245,158,11,${0.04 + open * 0.12})`;
    ctx.fill();
    ctx.beginPath();
    innerPx.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = `rgba(4,7,12,${0.3 + open * 0.4})`;
    ctx.fill();
    ctx.strokeStyle = 'rgba(245,158,11,0.95)';
    ctx.lineWidth = 1.7;
    ctx.shadowColor = '#f59e0b';
    ctx.shadowBlur = 7 + glow * 12;
    ctx.beginPath();
    outerPx.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,205,110,0.8)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    innerPx.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(255,220,150,0.95)';
    for (const [x, y] of outerPx) { ctx.beginPath(); ctx.arc(x, y, 1.7, 0, Math.PI * 2); ctx.fill(); }
    for (const [x, y] of innerPx) { ctx.beginPath(); ctx.arc(x, y, 1.3, 0, Math.PI * 2); ctx.fill(); }

    // gaze rays
    const alert = !!m.gaze.alert;
    const warm = m.gaze.sustained > 0.12;
    const rayColor = alert ? COLORS.crimson : warm ? COLORS.amber : COLORS.cyan;
    const pulse = alert ? (Math.sin((env.nowSec || 0) * 11) + 1) / 2 : 0;
    const dev = Math.hypot(this.gH, this.gV);
    if (dev > 0.07) {
      this.dirX = expSmooth(this.dirX, this.gH, 10, dt);
      this.dirY = expSmooth(this.dirY, this.gV * 0.8, 10, dt);
    }
    if (blinkV < 0.6) {
      const maxLen = Math.min(W, H) * (alert ? 0.48 : 0.42);
      const len = maxLen * (0.22 + 0.78 * clamp(dev / 0.85, 0, 1));
      let end = null;
      for (const ic of [iR, iL]) {
        end = drawGazeVector(ctx, ic[0], ic[1], this.dirX, this.dirY * 0.9, len, rayColor, 0.88, alert ? pulse : 0);
      }
      if (end && alert) {
        drawChipText(ctx, `SIDEWAYS LOCK · ${m.gaze.sustained.toFixed(1)}s`, end.x, end.y + 18, {
          color: '#ffd9d9', bg: 'rgba(40,8,8,.8)', border: 'rgba(239,68,68,.6)', size: 9.5, align: 'center',
        });
      }
    }

    // bounding box brackets
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < 468; i++) {
      const p = px(i);
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    const pad = Math.max(10, (maxX - minX) * 0.06);
    const bx = minX - pad, by = minY - pad, bw = maxX - minX + pad * 2, bh = maxY - minY + pad * 2;
    const boxColor = alert ? COLORS.crimson : COLORS.cyan;
    drawBracketBox(ctx, bx, by, bw, bh, boxColor, Math.max(12, Math.min(W, H) * 0.028), 1.8, 0.85);
    drawChipText(ctx, `SUBJ-01 · MESH ${lm.length}P`, bx, by - 24, { color: '#d6f6ff', size: 9.5 });
    drawChipText(ctx, `LOCK ${alert ? 'ALERT' : '99%'}`, bx + bw, by - 24, {
      color: alert ? '#ffd0d0' : '#9df3ff', size: 9.5, align: 'right', border: alert ? 'rgba(239,68,68,.5)' : 'rgba(0,240,255,.3)',
    });

    // pose gizmo
    const gr = clamp(Math.min(W, H) * 0.062, 18, 34);
    drawPoseGizmo(ctx, W - gr - 28, H - gr - 26, gr, yawRad, pitchRad, rollRad, 'HEAD AXIS');
    ctx.restore();

    return m;
  }

  _drawScanning(ctx, W, H, t) {
    const cx = W / 2, cy = H * 0.48;
    const s = Math.min(W, H) * 0.16;
    ctx.save();
    ctx.strokeStyle = 'rgba(0,240,255,0.4)';
    ctx.lineWidth = 1.5;
    const pulse = 1 + 0.08 * Math.sin(t * 3);
    ctx.beginPath();
    ctx.arc(cx, cy, s * pulse, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - s * 1.5, cy); ctx.lineTo(cx - s * 0.3, cy);
    ctx.moveTo(cx + s * 0.3, cy); ctx.lineTo(cx + s * 1.5, cy);
    ctx.moveTo(cx, cy - s * 1.5); ctx.lineTo(cx, cy - s * 0.3);
    ctx.moveTo(cx, cy + s * 0.3); ctx.lineTo(cx, cy + s * 1.5);
    ctx.stroke();
    ctx.restore();
  }
}
