// Real visual pipeline: MediaPipe Tasks Vision FaceLandmarker (478 pts + iris + blendshapes)
// Loaded lazily from the jsDelivr CDN (GPU delegate → CPU fallback) when a camera or
// uploaded video starts. Everything runs inside the browser; no frame leaves the device.

import { clamp, clamp01, expSmooth, deg, COLORS, hexA } from './utils.js';

const CDN_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const EYE_R = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
const EYE_L = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466];
const IRIS_R = [468, 469, 470, 471, 472];
const IRIS_L = [473, 474, 475, 476, 477];
const LIP_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
const LIP_INNER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];

export function coverTransform(vw, vh, W, H) {
  const scale = Math.max(W / Math.max(1, vw), H / Math.max(1, vh));
  const dw = vw * scale;
  const dh = vh * scale;
  return { dx: (W - dw) / 2, dy: (H - dh) / 2, dw, dh, scale };
}

export class CoachFaceReal {
  constructor() {
    this.status = 'idle'; // idle | loading | ready | error
    this.error = null;
    this.module = null;
    this.landmarker = null;
    this._loading = null;
    this.lastTs = 0;
    this.lastInferMs = 0;
    this.lastVt = -1;
    this.hasRun = false;
    this.lastLm = null;
    this.lastBs = null;
    this.lastT = null;
    this.lastBox = null;

    this.gH = 0; this.gV = 0;
    this.yaw = 0; this.pitch = 0; this.roll = 0;
    this.offDur = 0;
    this.blinkCount = 0;
    this.prevBlink = 0;
    this.blinkArmed = true;
    this.lastBlinkAt = -10;
    this.lipS = 0;

    this.metrics = {
      hasData: false, gazeOn: true, gazeDev: 0, yaw: 0, pitch: 0, roll: 0,
      blinkV: 0, lip: 0, blinkCount: 0, offDur: 0, confidenceAvg: 0,
    };
  }

  reset() {
    this.lastLm = null;
    this.lastBs = null;
    this.lastVt = -1;
    this.hasRun = false;
    this.gH = 0; this.gV = 0;
    this.yaw = 0; this.pitch = 0; this.roll = 0;
    this.offDur = 0;
    this.blinkCount = 0;
    this.prevBlink = 0;
    this.blinkArmed = true;
    this.lipS = 0;
    this.metrics.hasData = false;
    this.metrics.blinkCount = 0;
    this.metrics.offDur = 0;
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
        outputFacialTransformationMatrixes: false,
      };
      try {
        this.landmarker = await mod.FaceLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate: 'GPU' }, ...common,
        });
      } catch (e1) {
        this.landmarker = await mod.FaceLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' }, ...common,
        });
      }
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

  _noData() {
    this.metrics.hasData = false;
    this.metrics.blinkV = 0;
    return this.metrics;
  }

  tick(nowMs, dt, env) {
    const { video, W, H, mirror = false, live = true } = env;
    const m = this.metrics;
    if (this.status !== 'ready' || !this.landmarker || !video || video.readyState < 2 || !video.videoWidth) {
      return this._noData();
    }

    // throttle inference (~15 fps) to keep mobile browsers responsive
    const vt = live ? -1 : video.currentTime;
    let shouldInfer;
    if (live) shouldInfer = (nowMs - this.lastInferMs) >= 66 || !this.hasRun;
    else shouldInfer = (vt !== this.lastVt) || !this.hasRun;

    if (shouldInfer) {
      const ts = Math.max(this.lastTs + 1, Math.round(nowMs));
      let res = null;
      try {
        res = this.landmarker.detectForVideo(video, ts);
      } catch (err) {
        return this._noData();
      }
      this.lastTs = ts;
      this.lastInferMs = nowMs;
      this.lastVt = vt;
      this.hasRun = true;
      this.lastLm = res && res.faceLandmarks && res.faceLandmarks.length ? res.faceLandmarks[0] : null;
      this.lastBs = res && res.faceBlendshapes && res.faceBlendshapes.length ? res.faceBlendshapes[0].categories : null;
      this.lastT = coverTransform(video.videoWidth, video.videoHeight, W, H);
    }

    const lm = this.lastLm;
    if (!lm) {
      this.offDur = 0;
      return this._noData();
    }
    const T = coverTransform(video.videoWidth, video.videoHeight, W, H);
    this.lastT = T;
    const mapX = (x) => (mirror ? W - x : x);
    const px = (i) => [mapX(T.dx + lm[i].x * T.dw), T.dy + lm[i].y * T.dh];

    // ── gaze from iris vs eye corners ──
    const irisPx = (arr) => {
      let x = 0; let y = 0;
      for (const i of arr) { const p = px(i); x += p[0]; y += p[1]; }
      return [x / arr.length, y / arr.length];
    };
    const iR = irisPx(IRIS_R);
    const iL = irisPx(IRIS_L);
    const eRo = px(33); const eRi = px(133); const eLi = px(362); const eLo = px(263);
    const tR = ((iR[0] - eRo[0]) / Math.max(1e-3, Math.abs(eRi[0] - eRo[0]))) * Math.sign(eRi[0] - eRo[0] || 1);
    const tL = ((iL[0] - eLi[0]) / Math.max(1e-3, Math.abs(eLo[0] - eLi[0]))) * Math.sign(eLo[0] - eLi[0] || 1);
    const hRaw = clamp((((tR - 0.5) + (tL - 0.5)) / 2) * 2.7, -1.4, 1.4);

    const topR = px(159); const botR = px(145); const topL = px(386); const botL = px(374);
    const eyeHR = Math.abs(botR[1] - topR[1]);
    const eyeHL = Math.abs(botL[1] - topL[1]);
    const eyeWR = Math.abs(eRi[0] - eRo[0]);
    let vRaw = this.gV / 0.85;
    if (eyeHR > eyeWR * 0.16 && eyeHL > Math.abs(eLo[0] - eLi[0]) * 0.16) {
      const vR = (iR[1] - (topR[1] + botR[1]) / 2) / Math.max(1, eyeHR * 0.5);
      const vL = (iL[1] - (topL[1] + botL[1]) / 2) / Math.max(1, eyeHL * 0.5);
      vRaw = ((vR + vL) / 2) * 0.85;
    }
    this.gH = expSmooth(this.gH, hRaw, 16, dt || 0.03);
    this.gV = expSmooth(this.gV, clamp(vRaw, -1.35, 1.35), 16, dt || 0.03);

    // ── blendshapes ──
    let bs = null;
    if (this.lastBs) {
      bs = {};
      for (const c of this.lastBs) bs[c.categoryName] = c.score;
    }
    let blinkV;
    let open;
    if (bs && bs.eyeBlinkLeft !== undefined) {
      blinkV = clamp(((bs.eyeBlinkLeft || 0) + (bs.eyeBlinkRight || 0)) / 2, 0, 1);
      open = clamp((bs.jawOpen || 0) * 1.25, 0, 1);
    } else {
      const ratioR = eyeHR / Math.max(1, eyeWR);
      blinkV = clamp(1 - (ratioR - 0.06) / 0.16, 0, 1);
      const lipGap = Math.hypot(px(13)[0] - px(14)[0], px(13)[1] - px(14)[1]);
      const faceH0 = Math.max(1, Math.hypot(px(10)[0] - px(152)[0], px(10)[1] - px(152)[1]));
      open = clamp((lipGap / faceH0 - 0.015) * 6, 0, 1);
    }
    this.lipS = expSmooth(this.lipS, open, 12, dt || 0.03);

    // blink counting (hysteresis + refractory)
    if (blinkV > 0.55 && this.blinkArmed && (nowMs / 1000 - this.lastBlinkAt) > 0.2) {
      this.blinkCount += 1;
      this.blinkArmed = false;
      this.lastBlinkAt = nowMs / 1000;
    }
    if (blinkV < 0.3) this.blinkArmed = true;
    this.prevBlink = blinkV;

    // ── head pose (geometric estimate from normalized landmarks — mirror independent) ──
    const cheekMidN = (lm[234].x + lm[454].x) / 2;
    const cheekWN = Math.abs(lm[454].x - lm[234].x) + 1e-4;
    const yawT = clamp(((lm[1].x - cheekMidN) / cheekWN) * 95, -55, 55);
    const eyeMidY = (lm[33].y + lm[263].y) / 2;
    const rP = (lm[1].y - eyeMidY) / Math.max(1e-3, lm[13].y - eyeMidY);
    const pitchT = clamp((rP - 0.55) * 150, -45, 45);
    const rollT = clamp(deg(Math.atan2(lm[263].y - lm[33].y, lm[263].x - lm[33].x)), -45, 45);
    this.yaw = expSmooth(this.yaw, yawT, 9, dt || 0.03);
    this.pitch = expSmooth(this.pitch, pitchT, 9, dt || 0.03);
    this.roll = expSmooth(this.roll, rollT, 10, dt || 0.03);

    // ── eye contact decision ──
    const gazeDev = Math.sqrt(Math.pow(this.gH / 0.9, 2) + Math.pow(this.gV / 0.85, 2));
    const gazeOn = gazeDev < 0.55 && Math.abs(this.yaw) < 22;
    this.offDur = gazeOn ? 0 : this.offDur + (dt || 0.03);

    // face bounding box (canvas px)
    let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
    for (let i = 0; i < 468; i++) {
      const p = px(i);
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    this.lastBox = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };

    m.hasData = true;
    m.gazeOn = gazeOn;
    m.gazeDev = gazeDev;
    m.yaw = this.yaw;
    m.pitch = this.pitch;
    m.roll = this.roll;
    m.blinkV = blinkV;
    m.lip = this.lipS;
    m.blinkCount = this.blinkCount;
    m.offDur = this.offDur;
    return m;
  }

  // Draw the subtle face overlay onto the shared stage canvas.
  draw(ctx, W, H, env) {
    const m = this.metrics;
    if (this.status !== 'ready') return;
    const lm = this.lastLm;
    const nowSec = env.nowSec || 0;
    if (!lm || !m.hasData) {
      // waiting for a face: soft scanning reticle
      const cx = W / 2; const cy = H * 0.46;
      const r = Math.min(W, H) * 0.14 * (1 + 0.05 * Math.sin(nowSec * 3));
      ctx.save();
      ctx.strokeStyle = 'rgba(0,240,255,0.35)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(cx - r * 1.5, cy); ctx.lineTo(cx - r * 0.3, cy);
      ctx.moveTo(cx + r * 0.3, cy); ctx.lineTo(cx + r * 1.5, cy);
      ctx.moveTo(cx, cy - r * 1.5); ctx.lineTo(cx, cy - r * 0.3);
      ctx.moveTo(cx, cy + r * 0.3); ctx.lineTo(cx, cy + r * 1.5);
      ctx.stroke();
      ctx.restore();
      return;
    }

    const { video, mirror = false } = env;
    const T = coverTransform(video.videoWidth, video.videoHeight, W, H);
    const mapX = (x) => (mirror ? W - x : x);
    const px = (i) => [mapX(T.dx + lm[i].x * T.dw), T.dy + lm[i].y * T.dh];

    const on = m.gazeOn;
    const lockColor = on ? COLORS.emerald : (m.offDur >= 1.8 ? COLORS.crimson : COLORS.amber);
    const contour = on ? COLORS.cyan : lockColor;
    const pulse = on ? 0 : (Math.sin(nowSec * 10) + 1) / 2;

    ctx.save();
    // face oval contour
    ctx.beginPath();
    FACE_OVAL.forEach((idx, k) => {
      const p = px(idx);
      if (k === 0) ctx.moveTo(p[0], p[1]);
      else ctx.lineTo(p[0], p[1]);
    });
    ctx.closePath();
    ctx.strokeStyle = hexA(contour, on ? 0.5 : 0.72 + pulse * 0.25);
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.fillStyle = hexA(contour, 0.03);
    ctx.fill();

    // eye loops
    for (const ring of [EYE_R, EYE_L]) {
      ctx.beginPath();
      ring.forEach((idx, k) => {
        const p = px(idx);
        if (k === 0) ctx.moveTo(p[0], p[1]);
        else ctx.lineTo(p[0], p[1]);
      });
      ctx.closePath();
      ctx.strokeStyle = hexA(lockColor, 0.5);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // iris rings + crosshair ticks
    const blinkV = m.blinkV || 0;
    if (blinkV < 0.6) {
      for (const arr of [IRIS_R, IRIS_L]) {
        let cx = 0; let cy = 0;
        for (const i of arr) { const p = px(i); cx += p[0]; cy += p[1]; }
        cx /= arr.length; cy /= arr.length;
        let r = 0;
        for (const i of arr) { const p = px(i); r += Math.hypot(p[0] - cx, p[1] - cy); }
        r = Math.max(4, (r / arr.length) * 1.25);
        ctx.strokeStyle = hexA(lockColor, 0.92);
        ctx.lineWidth = 2;
        ctx.shadowColor = lockColor;
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = 'rgba(234,252,255,0.92)';
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1.4, r * 0.36), 0, Math.PI * 2);
        ctx.fill();
        const tr = r * 1.55;
        ctx.strokeStyle = hexA(lockColor, 0.7);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx - tr, cy); ctx.lineTo(cx - r * 1.1, cy);
        ctx.moveTo(cx + r * 1.1, cy); ctx.lineTo(cx + tr, cy);
        ctx.moveTo(cx, cy - tr); ctx.lineTo(cx, cy - r * 1.1);
        ctx.moveTo(cx, cy + r * 1.1); ctx.lineTo(cx, cy + tr);
        ctx.stroke();
      }
    }

    // lips
    const outer = LIP_OUTER.map(px);
    const inner = LIP_INNER.map(px);
    ctx.beginPath();
    outer.forEach(([x, y], k) => (k === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = `rgba(245,158,11,${0.05 + (m.lip || 0) * 0.16})`;
    ctx.fill();
    ctx.strokeStyle = 'rgba(245,158,11,0.85)';
    ctx.lineWidth = 1.5;
    ctx.shadowColor = '#f59e0b';
    ctx.shadowBlur = 5 + (m.lip || 0) * 10;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.beginPath();
    inner.forEach(([x, y], k) => (k === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.strokeStyle = 'rgba(255,205,110,0.6)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // lock bracket around the face
    if (this.lastBox) {
      const b = this.lastBox;
      const pad = Math.max(10, b.w * 0.07);
      const x = b.x - pad; const y = b.y - pad; const w = b.w + pad * 2; const h = b.h + pad * 2;
      const len = Math.max(14, Math.min(W, H) * 0.035);
      ctx.strokeStyle = hexA(lockColor, 0.8);
      ctx.lineWidth = 1.8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, y + len); ctx.lineTo(x, y); ctx.lineTo(x + len, y);
      ctx.moveTo(x + w - len, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + len);
      ctx.moveTo(x + w, y + h - len); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - len, y + h);
      ctx.moveTo(x + len, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - len);
      ctx.stroke();
    }
    ctx.restore();
  }
}
