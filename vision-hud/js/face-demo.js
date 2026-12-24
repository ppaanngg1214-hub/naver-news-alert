// Face HUD · synthetic demo feed — parametric 478-point wireframe face with animated gaze, lips, blinks, head pose.
// Works immediately with zero camera permission / zero model download.

import {
  clamp, lerp, smoothstep, gauss, expSmooth, rand, TAU, COLORS, hexA, mulberry32,
} from './utils.js';
import {
  createFaceMetrics, rot3, drawBracketBox, drawChipText, drawGazeVector, drawPoseGizmo,
} from './face-core.js';

// ── parametric head surface (local coords: x right, y down, z toward viewer) ──
const COLS = 24;
const ROWS = 20;

function faceWidth(v) {
  const taper = 1 - 0.56 * Math.pow(smoothstep(0.08, 1, v), 1.15);
  const top = 1 - 0.13 * smoothstep(-0.4, -1, v);
  return 0.7 * taper * top;
}
function surfZ(u, v) {
  let z = 0.4 * Math.sqrt(Math.max(0, 1 - u * u)) * (1 - 0.3 * v * v);
  z += 0.045 * gauss(v, -0.3, 0.07) * (1 - 0.35 * Math.abs(u)); // brow ridge
  z -= 0.085 * (gauss(u, -0.4, 0.15) + gauss(u, 0.4, 0.15)) * gauss(v, -0.12, 0.095); // eye sockets
  z += 0.26 * gauss(u, 0, 0.12) * gauss(v, 0.08, 0.24); // nose bridge
  z += 0.13 * gauss(u, 0, 0.09) * gauss(v, 0.3, 0.075); // nose tip
  z += 0.04 * (gauss(u, -0.52, 0.22) + gauss(u, 0.52, 0.22)) * gauss(v, 0.18, 0.18); // cheeks
  z += 0.075 * gauss(u, 0, 0.24) * gauss(v, 0.52, 0.075); // lips bump
  z += 0.05 * gauss(u, 0, 0.18) * gauss(v, 0.84, 0.1); // chin
  return z;
}
function surf(u, v) {
  return [u * faceWidth(v), v * 0.95, surfZ(u, v)];
}
function surfAt(x, y, zOff = 0) {
  const v = clamp(y / 0.95, -1, 1);
  const w = faceWidth(v) || 0.01;
  const u = clamp(x / w, -1, 1);
  return [x, y, surfZ(u, v) + zOff];
}

function inHole(u, v) {
  const e1 = ((u + 0.375) / 0.22) ** 2 + ((v + 0.115) / 0.098) ** 2 < 1;
  const e2 = ((u - 0.375) / 0.22) ** 2 + ((v + 0.115) / 0.098) ** 2 < 1;
  const m = (u / 0.31) ** 2 + ((v - 0.52) / 0.13) ** 2 < 1;
  return e1 || e2 || m;
}

// ── static 478-point grid ──
const GRID = []; // { u, v, x, y, z, hole }
const gridIndex = new Map();
for (let j = 0; j < ROWS; j++) {
  for (let i = 0; i < COLS; i++) {
    if (j === 0 && (i === 0 || i === COLS - 1)) continue; // 480 − 2 = 478 points
    const u = -1 + (2 * i) / (COLS - 1);
    const v = -1 + (2 * j) / (ROWS - 1);
    const [x, y, z] = surf(u, v);
    gridIndex.set(i + ',' + j, GRID.length);
    GRID.push({ u, v, x, y, z, hole: inHole(u, v) });
  }
}
const GRID_SEGS = [];
for (let j = 0; j < ROWS; j++) {
  for (let i = 0; i < COLS; i++) {
    const a = gridIndex.get(i + ',' + j);
    if (a === undefined) continue;
    const ga = GRID[a];
    const bH = gridIndex.get(i + 1 + ',' + j);
    if (bH !== undefined && !ga.hole && !GRID[bH].hole) GRID_SEGS.push(a, bH);
    const bV = gridIndex.get(i + ',' + (j + 1));
    if (bV !== undefined && !ga.hole && !GRID[bV].hole) GRID_SEGS.push(a, bV);
  }
}
// outline loop (u,v)
const OUTLINE_UV = [];
for (let k = 0; k <= 24; k++) OUTLINE_UV.push([-1 + (2 * k) / 24, -1]);
for (let k = 1; k <= 20; k++) OUTLINE_UV.push([1, -1 + (2 * k) / 20]);
for (let k = 1; k <= 24; k++) OUTLINE_UV.push([1 - (2 * k) / 24, 1]);
for (let k = 1; k <= 20; k++) OUTLINE_UV.push([-1, 1 - (2 * k) / 20]);

// feature geometry (local 3D points) ─ build per frame from animation params
function buildFeatures(open, stretch, blink, gh, gv) {
  const eo = 1 - blink * 0.86;
  const eyes = [];
  for (const s of [-1, 1]) {
    const ex = s * 0.262;
    const ey = -0.115;
    const contour = [];
    for (let k = 0; k < 20; k++) {
      const tt = (k / 20) * TAU;
      const px = ex + 0.148 * Math.cos(tt);
      const py = ey + 0.062 * Math.sin(tt) * eo;
      contour.push(surfAt(px, py, 0.004));
    }
    // iris offset (clamped inside the eye opening)
    let gx = clamp(gh, -1.1, 1.1) * 0.07;
    let gy = clamp(gv, -1.1, 1.1) * 0.04 * eo;
    const nx = gx / 0.148;
    const ny = gy / (0.062 * eo + 1e-4);
    const n = Math.hypot(nx, ny);
    if (n > 0.62) {
      const sc = 0.62 / n;
      gx *= sc;
      gy *= sc;
    }
    const ix = ex + gx - s * 0.004;
    const iy = ey + gy + 0.003;
    const irisC = surfAt(ix, iy, 0.012);
    const irisRing = [];
    for (let k = 0; k < 16; k++) {
      const tt = (k / 16) * TAU;
      irisRing.push(surfAt(ix + Math.cos(tt) * 0.04, iy + Math.sin(tt) * 0.04 * (0.45 + 0.55 * eo), 0.012));
    }
    const brow = [];
    for (let k = 0; k < 12; k++) {
      const tt = -1 + (2 * k) / 11;
      const bx = ex + tt * 0.178;
      const by = ey - 0.15 - 0.04 * (1 - tt * tt) + (s > 0 ? 0.004 : 0);
      brow.push(surfAt(bx, by, 0.012));
    }
    // 3D gaze endpoint
    const gl = 0.62 + 0.5 * clamp(Math.max(Math.abs(gh), Math.abs(gv)) * 0.8, 0, 1);
    const gazeDir = [gh * 1.25 * gl, gv * 0.95 * gl, 0.6];
    eyes.push({
      s, ex, ey,
      contour,
      irisC,
      irisRing,
      irisLocal: [ix, iy, irisC[2]],
      pupilR: 0.017,
      brow,
      gazeEnd: [irisC[0] + gazeDir[0], irisC[1] + gazeDir[1], irisC[2] + gazeDir[2]],
      eyeOpen: eo,
    });
  }

  // nose
  const noseBridge = [];
  for (let k = 0; k < 9; k++) {
    const y = -0.06 + (0.34 * k) / 8;
    noseBridge.push(surfAt(0.0, y, 0.022));
  }
  const nostrils = [];
  for (const s of [-1, 1]) {
    const arc = [];
    for (let k = 0; k <= 8; k++) {
      const tt = Math.PI * (k / 8);
      arc.push(surfAt(s * 0.058 + Math.cos(tt) * 0.03 * s, 0.296 + Math.sin(tt) * 0.014, 0.02));
    }
    nostrils.push(arc);
  }

  // lips — 40-point contour (20 outer + 20 inner)
  const cy0 = 0.505;
  const rxO = 0.208 + stretch * 0.045;
  const ryOu = 0.03 + open * 0.035;
  const ryOd = 0.048 + open * 0.105;
  const rxI = 0.16 + stretch * 0.03;
  const ryIu = 0.006 + open * 0.03;
  const ryId = 0.008 + open * 0.108;
  const outer = [];
  const inner = [];
  for (let k = 0; k < 20; k++) {
    const tt = (k / 20) * TAU;
    const cs = Math.cos(tt);
    const sn = Math.sin(tt);
    outer.push(surfAt(rxO * cs, cy0 + (sn > 0 ? sn * ryOd : sn * ryOu), 0.014));
    inner.push(surfAt(rxI * cs, cy0 + (sn > 0 ? sn * ryId : sn * ryIu), 0.016));
  }
  return { eyes, noseBridge, nostrils, lips: { outer, inner } };
}

export class FaceDemo {
  constructor(tracker) {
    this.tracker = tracker || null;
    this.metrics = createFaceMetrics();
    this.rnd = mulberry32(20261224);
    this.reset();
  }

  reset() {
    this.time = 0;
    this.gaze = { h: 0, v: 0, hs: 0, vs: 0, th: 0, tv: 0, nextAt: 0.8, returnAt: 0 };
    this.turn = { nextAt: 2.4, start: -1, rise: 0.7, hold: 1.2, amp: 0, pAmp: 0 };
    this.blink = { nextAt: 1.5, times: [] };
    this.talk = { nextAt: 1.7, start: 0, dur: 0, until: 0 };
    this.pose = { yaw: 0, pitch: 0, roll: 0 };
    this.openS = 0.02;
    this.stretchS = 0.02;
    this.blinkV = 0;
    this.prevLipLocal = null;
    this.prevDelta = 0;
    // reset metrics in place so references stay valid
    const m = this.metrics;
    m.hasData = true;
    m.gaze.h = 0; m.gaze.v = 0; m.pose.pitch = 0; m.pose.yaw = 0; m.pose.roll = 0;
    m.lips.open = 0; m.lips.stretch = 0; m.lips.delta = 0; m.lips.smooth = 0;
    m.blink.value = 0;
    m.tension.score = 0; m.tension.status = '데이터 부족'; m.tension.statusKey = 'nodata';
  }

  // ── animation choreography ──
  _updateAnim(dt) {
    const t = (this.time += dt);

    // head pose: slow layered drift + occasional full head turn
    let yaw = 5.0 * Math.sin(t * 0.42) + 1.3 * Math.sin(t * 1.31 + 0.7);
    let pitch = 2.6 * Math.sin(t * 0.61 + 1.2) + 1.0 * Math.sin(t * 1.7);
    let roll = 2.3 * Math.sin(t * 0.37 + 2.1);
    const tr = this.turn;
    if (t >= tr.nextAt) {
      tr.start = t;
      tr.rise = rand(0.55, 0.9);
      tr.hold = rand(0.9, 1.7);
      tr.amp = (Math.random() < 0.5 ? -1 : 1) * rand(15.5, 25);
      tr.pAmp = rand(-4, 5);
      tr.nextAt = t + tr.rise * 2 + tr.hold + rand(4.5, 8.5);
    }
    let env = 0;
    if (tr.start >= 0) {
      const d = t - tr.start;
      if (d < tr.rise) env = smoothstep(0, tr.rise, d);
      else if (d < tr.rise + tr.hold) env = 1;
      else if (d < tr.rise * 2 + tr.hold) env = 1 - smoothstep(tr.rise + tr.hold, tr.rise * 2 + tr.hold, d);
      else { env = 0; tr.start = -1; }
    }
    yaw += tr.amp * env;
    pitch += tr.pAmp * env;
    roll += tr.amp * 0.07 * env;
    this.pose.yaw = yaw;
    this.pose.pitch = pitch;
    this.pose.roll = roll;

    // gaze state machine
    const gz = this.gaze;
    if (gz.returnAt > 0 && t >= gz.returnAt) {
      // end of a sustained glance → return toward center
      gz.th = rand(-0.08, 0.1);
      gz.tv = rand(-0.06, 0.08);
      gz.returnAt = 0;
    }
    if (t >= gz.nextAt) {
      const r = Math.random();
      if (r < 0.36) {
        // sustained side glance (> 0.6s triggers alert)
        if (Math.random() < 0.78) {
          gz.th = (Math.random() < 0.5 ? -1 : 1) * rand(0.58, 0.92);
          gz.tv = rand(-0.12, 0.14);
        } else {
          gz.tv = (Math.random() < 0.5 ? -1 : 1) * rand(0.52, 0.82);
          gz.th = rand(-0.12, 0.12);
        }
        const dur = rand(0.9, 1.85);
        gz.returnAt = t + dur;
        gz.nextAt = t + dur + rand(2.0, 4.4);
      } else if (r < 0.78) {
        // quick glance (does not reach the 0.6s alert)
        gz.th = (Math.random() < 0.5 ? -1 : 1) * rand(0.36, 0.62);
        gz.tv = rand(-0.12, 0.14);
        const qdur = rand(0.14, 0.36);
        gz.returnAt = t + qdur;
        gz.nextAt = t + qdur + rand(1.4, 3.0);
      } else {
        gz.returnAt = 0;
        gz.th = rand(-0.1, 0.12);
        gz.tv = rand(-0.08, 0.1);
        gz.nextAt = t + rand(1.6, 3.4);
      }
    }
    gz.hs = expSmooth(gz.hs, gz.th, 15, dt);
    gz.vs = expSmooth(gz.vs, gz.tv, 15, dt);
    gz.h = clamp(gz.hs + 0.012 * Math.sin(t * 11.3), -1.2, 1.2);
    gz.v = clamp(gz.vs + 0.008 * Math.sin(t * 9.1 + 1), -1.2, 1.2);

    // blinks (occasional double/triple)
    const bl = this.blink;
    if (t >= bl.nextAt) {
      bl.times.push(t);
      if (Math.random() < 0.3) {
        bl.times.push(t + 0.24);
        if (Math.random() < 0.4) bl.times.push(t + 0.48);
      }
      bl.nextAt = t + rand(2.6, 6.0);
    }
    bl.times = bl.times.filter((x) => t - x < 0.5);
    let bv = 0;
    for (const bt of bl.times) {
      const d = t - bt;
      if (d >= 0 && d <= 0.16) bv = Math.max(bv, Math.pow(Math.sin((Math.PI * d) / 0.16), 0.75));
    }
    this.blinkV = bv;

    // talking bursts
    const tk = this.talk;
    if (t >= tk.nextAt) {
      tk.start = t;
      tk.dur = rand(1.3, 3.1);
      tk.until = t + tk.dur;
      tk.nextAt = tk.until + rand(2.2, 5.6);
    }
    let tenv = 0;
    if (t >= tk.start && t <= tk.until) {
      const d = t - tk.start;
      tenv = smoothstep(0, 0.22, d) * (1 - smoothstep(tk.dur - 0.28, tk.dur, d));
    }
    let openRaw = 0.02;
    let stretchRaw = 0.03;
    if (tenv > 0) {
      const syl = Math.pow(Math.abs(Math.sin(t * 7.4 + 0.5 * Math.sin(t * 2.3))), 1.25);
      openRaw = tenv * (0.18 + 0.5 * syl * (0.65 + 0.35 * Math.sin(t * 1.7 + 0.5)));
      stretchRaw = tenv * (0.08 + 0.24 * Math.abs(Math.sin(t * 4.1 + 1)));
    }
    this.openS = expSmooth(this.openS, clamp(openRaw, 0, 0.85), 18, dt);
    this.stretchS = expSmooth(this.stretchS, clamp(stretchRaw, 0, 0.5), 14, dt);
  }

  // ── main tick: simulate + draw + fill metrics ──
  tick(now, dt, env) {
    const { ctx, W, H } = env;
    this._updateAnim(dt);
    const m = this.metrics;
    m.hasData = true;

    // projection setup
    const S = Math.min(H * 0.4, W * 0.4);
    const cx = W / 2 + Math.sin(this.time * 0.33) * W * 0.004;
    const cy = H * 0.5 + Math.cos(this.time * 0.27) * H * 0.005;
    const yaw = (this.pose.yaw * Math.PI) / 180;
    const pitch = (this.pose.pitch * Math.PI) / 180;
    const roll = (this.pose.roll * Math.PI) / 180;
    const K = 0.16;
    const proj = (p) => {
      const r = rot3(p[0], p[1], p[2], yaw, pitch, roll);
      const persp = 1 / (1 - r[2] * K);
      return [cx + r[0] * S * persp, cy + r[1] * S * persp];
    };

    // ── background ──
    const bg = ctx.createRadialGradient(W * 0.5, H * 0.47, 8, W * 0.5, H * 0.5, Math.max(W, H) * 0.74);
    bg.addColorStop(0, '#0b1522');
    bg.addColorStop(0.55, '#070d15');
    bg.addColorStop(1, '#03060a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // HUD rings behind head
    const ringR = S * 1.46;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = 'rgba(0,240,255,.10)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 9]);
    ctx.beginPath(); ctx.arc(0, 0, ringR, 0, TAU); ctx.stroke();
    ctx.setLineDash([]);
    ctx.rotate(this.time * 0.07);
    ctx.strokeStyle = 'rgba(0,240,255,.16)';
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath(); ctx.arc(0, 0, ringR * 0.94, i * (TAU / 4), i * (TAU / 4) + 0.5); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(0,240,255,.2)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * TAU;
      const long = i % 5 === 0;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * (ringR + 4), Math.sin(a) * (ringR + 4));
      ctx.lineTo(Math.cos(a) * (ringR + (long ? 12 : 8)), Math.sin(a) * (ringR + (long ? 12 : 8)));
      ctx.stroke();
    }
    ctx.restore();
    // faint crosshair
    ctx.strokeStyle = 'rgba(0,240,255,.05)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, cy); ctx.lineTo(W, cy);
    ctx.moveTo(cx, 0); ctx.lineTo(cx, H);
    ctx.stroke();

    // ── mesh projection ──
    const n = GRID.length;
    if (!this._px || this._px.length !== n) {
      this._px = new Float32Array(n);
      this._py = new Float32Array(n);
    }
    for (let i = 0; i < n; i++) {
      const g = GRID[i];
      const [sx, sy] = proj([g.x, g.y, g.z]);
      this._px[i] = sx;
      this._py[i] = sy;
    }
    // wireframe
    ctx.save();
    ctx.strokeStyle = 'rgba(0,240,255,0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let k = 0; k < GRID_SEGS.length; k += 2) {
      const a = GRID_SEGS[k];
      const b = GRID_SEGS[k + 1];
      ctx.moveTo(this._px[a], this._py[a]);
      ctx.lineTo(this._px[b], this._py[b]);
    }
    ctx.stroke();
    // dots
    ctx.fillStyle = 'rgba(110,240,255,0.34)';
    for (let i = 0; i < n; i++) {
      const g = GRID[i];
      if (g.hole) continue;
      ctx.beginPath();
      ctx.arc(this._px[i], this._py[i], 1.05, 0, TAU);
      ctx.fill();
    }
    // outline
    const outlinePx = OUTLINE_UV.map(([u, v]) => proj(surf(u, v)));
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of outlinePx) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    ctx.strokeStyle = 'rgba(0,240,255,0.55)';
    ctx.lineWidth = 1.5;
    ctx.shadowColor = 'rgba(0,240,255,.8)';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    outlinePx.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.restore();

    // face pixel metrics
    const topP = proj([0, -0.95, 0]);
    const chinP = proj([0, 0.95, 0]);
    const faceHpx = Math.max(1, Math.hypot(chinP[0] - topP[0], chinP[1] - topP[1]));

    // ── features ──
    const open = this.openS;
    const stretch = this.stretchS;
    const blink = this.blinkV;
    const feat = buildFeatures(open, stretch, blink, this.gaze.h, this.gaze.v);

    // lip local delta (frame to frame, rotation-invariant)
    const lipLocal = new Float32Array(40 * 2);
    feat.lips.outer.forEach((p, i) => { lipLocal[i * 2] = p[0]; lipLocal[i * 2 + 1] = p[1]; });
    feat.lips.inner.forEach((p, i) => { lipLocal[(20 + i) * 2] = p[0]; lipLocal[(20 + i) * 2 + 1] = p[1]; });
    let rawDelta = 0;
    if (this.prevLipLocal) {
      let sum = 0;
      for (let i = 0; i < 80; i++) sum += Math.abs(lipLocal[i] - this.prevLipLocal[i]);
      const mean = sum / 80;
      rawDelta = clamp((mean / 1.9) * 100 * 950, 0, 100);
    }
    this.prevLipLocal = lipLocal;
    this.prevDelta = rawDelta;

    // brows + nose
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const eye of feat.eyes) {
      // brow
      ctx.strokeStyle = 'rgba(0,240,255,0.5)';
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      eye.brow.forEach((p, i) => {
        const [x, y] = proj(p);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
    // nose bridge + nostrils
    ctx.strokeStyle = 'rgba(0,240,255,0.34)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    feat.noseBridge.forEach((p, i) => {
      const [x, y] = proj(p);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    for (const arc of feat.nostrils) {
      ctx.beginPath();
      arc.forEach((p, i) => {
        const [x, y] = proj(p);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // eyes
    for (const eye of feat.eyes) {
      const cpx = eye.contour.map((p) => proj(p));
      ctx.beginPath();
      cpx.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = 'rgba(2,10,16,0.62)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(125,244,255,0.9)';
      ctx.lineWidth = 1.6;
      ctx.shadowColor = 'rgba(0,240,255,.7)';
      ctx.shadowBlur = 6;
      ctx.stroke();
      ctx.shadowBlur = 0;
      if (blink < 0.55) {
        // iris ring
        ctx.beginPath();
        eye.irisRing.forEach((p, i) => {
          const [x, y] = proj(p);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.closePath();
        ctx.strokeStyle = 'rgba(0,240,255,0.95)';
        ctx.lineWidth = 2.1;
        ctx.shadowColor = '#00f0ff';
        ctx.shadowBlur = 9;
        ctx.stroke();
        // pupil
        const [ix, iy] = proj(eye.irisC);
        ctx.fillStyle = 'rgba(234,252,255,0.95)';
        ctx.beginPath();
        ctx.arc(ix, iy, Math.max(1.6, 0.017 * S), 0, TAU);
        ctx.fill();
        // iris crosshair ticks
        ctx.shadowBlur = 0;
        ctx.strokeStyle = 'rgba(0,240,255,0.75)';
        ctx.lineWidth = 1;
        const tr = 0.052 * S;
        ctx.beginPath();
        ctx.moveTo(ix - tr, iy); ctx.lineTo(ix - tr * 0.55, iy);
        ctx.moveTo(ix + tr * 0.55, iy); ctx.lineTo(ix + tr, iy);
        ctx.moveTo(ix, iy - tr); ctx.lineTo(ix, iy - tr * 0.55);
        ctx.moveTo(ix, iy + tr * 0.55); ctx.lineTo(ix, iy + tr);
        ctx.stroke();
      }
    }

    // lips — 40-point contour highlight
    const glow = clamp(this.prevDelta / 55, 0, 1);
    const outerPx = feat.lips.outer.map((p) => proj(p));
    const innerPx = feat.lips.inner.map((p) => proj(p));
    ctx.beginPath();
    outerPx.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = `rgba(245,158,11,${0.05 + open * 0.14})`;
    ctx.fill();
    ctx.beginPath();
    innerPx.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = `rgba(4,7,12,${0.35 + open * 0.45})`;
    ctx.fill();
    ctx.strokeStyle = 'rgba(245,158,11,0.95)';
    ctx.lineWidth = 1.8;
    ctx.shadowColor = '#f59e0b';
    ctx.shadowBlur = 8 + glow * 14;
    ctx.beginPath();
    outerPx.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,205,110,0.8)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    innerPx.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(255,220,150,0.95)';
    for (const [x, y] of outerPx) { ctx.beginPath(); ctx.arc(x, y, 1.7, 0, TAU); ctx.fill(); }
    for (const [x, y] of innerPx) { ctx.beginPath(); ctx.arc(x, y, 1.3, 0, TAU); ctx.fill(); }

    // ── gaze rays ──
    const gz = this.metrics.gaze;
    const alert = !!gz.alert;
    const warm = gz.sustained > 0.12;
    const rayColor = alert ? COLORS.crimson : warm ? COLORS.amber : COLORS.cyan;
    const pulse = alert ? (Math.sin(this.time * 11) + 1) / 2 : 0;
    let mainRayEnd = null;
    for (const eye of feat.eyes) {
      if (blink > 0.55) break;
      const [ox, oy] = proj(eye.irisC);
      const [ex, ey] = proj(eye.gazeEnd);
      const dx = ex - ox;
      const dy = ey - oy;
      const mag = Math.hypot(dx, dy);
      const maxLen = Math.min(W, H) * (alert ? 0.5 : 0.44);
      const len = Math.min(mag, maxLen);
      const res = drawGazeVector(ctx, ox, oy, dx, dy, len, rayColor, 0.88, alert ? pulse : 0);
      mainRayEnd = res;
    }
    if (mainRayEnd && alert) {
      const txt = `SIDEWAYS LOCK · ${gz.sustained.toFixed(1)}s`;
      drawChipText(ctx, txt, mainRayEnd.x, mainRayEnd.y + 18, {
        color: '#ffd9d9', bg: 'rgba(40,8,8,.8)', border: 'rgba(239,68,68,.6)', size: 9.5, align: 'center',
      });
    }
    ctx.restore();

    // ── bracket box + labels ──
    const padX = S * 0.16;
    const padY = S * 0.1;
    const bx = minX - padX;
    const by = minY - padY;
    const bw = maxX - minX + padX * 2;
    const bh = maxY - minY + padY * 2;
    const boxColor = alert ? COLORS.crimson : COLORS.cyan;
    drawBracketBox(ctx, bx, by, bw, bh, boxColor, Math.max(12, S * 0.055), 1.8, 0.85);
    // keep canvas chips clear of the DOM stage-top tags on short (mobile) stages
    const chipY = by - 24 >= 44 ? by - 24 : 44;
    drawChipText(ctx, 'SUBJ-01 · MESH 478P', Math.max(6, bx), chipY, { color: '#d6f6ff', size: 9.5 });
    drawChipText(ctx, `LOCK ${alert ? 'ALERT' : '98%'}`, Math.min(W - 6, bx + bw), chipY, {
      color: alert ? '#ffd0d0' : '#9df3ff', size: 9.5, align: 'right', border: alert ? 'rgba(239,68,68,.5)' : 'rgba(0,240,255,.3)',
    });

    // ── pose gizmo ──
    const gr = clamp(Math.min(W, H) * 0.062, 18, 34);
    const gx = W - gr - 28;
    const gy = H - gr - 26;
    drawPoseGizmo(ctx, gx, gy, gr, yaw, pitch, roll, 'HEAD AXIS');

    // ── metrics ──
    m.gaze.h = this.gaze.h;
    m.gaze.v = this.gaze.v;
    m.pose.pitch = this.pose.pitch;
    m.pose.yaw = this.pose.yaw;
    m.pose.roll = this.pose.roll;
    m.lips.open = open;
    m.lips.stretch = stretch;
    m.lips.delta = rawDelta;
    m.blink.value = blink;
    return m;
  }
}
