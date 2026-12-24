// Motion HUD · synthetic demo street — walking targets with curved paths, stops, approach/recede,
// persistent IDs, corner-bracket boxes, trails. Active by default with zero permission needed.

import { clamp, rand, expSmooth, mulberry32, TAU, hexA } from './utils.js';
import {
  RULES, NEAR_DIST, fmtId, createMotionMetrics, finalizeMotionMetrics,
} from './motion-core.js';
import { drawBracketBox, drawChipText } from './face-core.js';

const KIND = 'PERSON';
const NUM_TARGETS = 6;

export class MotionDemo {
  constructor(engine) {
    this.engine = engine;
    this.metrics = createMotionMetrics();
    this.rnd = mulberry32(7731);
    this.reset();
  }

  reset() {
    this.time = 0;
    this.nowMs = 0;
    this.idCounter = 0;
    this.targets = [];
    this.rnd = mulberry32(7731);
    this._initScene();
    this.engine.reset && this.engine.reset();
    finalizeMotionMetrics(this.metrics, this.targets, this.engine.index);
  }

  _add(x, z, theta, desiredSpeed) {
    const idNum = ++this.idCounter;
    const t = {
      id: fmtId(idNum),
      idNum,
      kind: KIND,
      kindLabel: KIND,
      x, z,
      theta,
      desiredSpeed: desiredSpeed || 1.2,
      vx: Math.cos(theta) * (desiredSpeed || 1.2),
      vz: Math.sin(theta) * (desiredSpeed || 1.2),
      speed: desiredSpeed || 1.2,
      stopping: false,
      stopUntil: 0,
      stopAccum: 0,
      stopDur: 0,
      stopped: false,
      lastStoppedAt: null,
      nextDecisionAt: rand(3800, 8800),
      phase: this.rnd() * TAU,
      height: rand(1.62, 1.84),
      trail: [],
      trailAcc: 0,
      distance: Math.hypot(x, z),
      near: false,
      cls: 0,
      clsLabel: '',
      clsPending: false,
    };
    // seed a couple of trail points behind the target so the path reads immediately
    for (let k = 4; k >= 1; k--) {
      t.trail.push({ x: x - Math.cos(theta) * k * desiredSpeed * 0.22, z: z - Math.sin(theta) * k * desiredSpeed * 0.22 });
    }
    this.targets.push(t);
    return t;
  }

  _initScene() {
    this._add(-4.3, 7.4, 0.02, 1.2);
    this._add(-3.35, 7.85, 0.05, 1.15); // near T-01 → cluster for "단독 vs 인접"
    this._add(3.4, 10.8, -Math.PI / 2 + 0.25, 1.55);
    this._add(5.6, 6.6, Math.PI - 0.05, 1.0);
    const t5 = this._add(-1.6, 16.0, Math.PI / 2 + 0.15, 1.45);
    t5.stopping = true;
    t5.stopUntil = 2600;
    t5.nextDecisionAt = 2600;
    t5.stopped = true;
    t5.lastStoppedAt = 0;
    t5.stopAccum = 0.4;
    this._add(2.2, 20.5, -Math.PI / 2 - 0.1, 0.85);
    for (const t of this.targets) {
      t.vx = Math.cos(t.theta) * t.desiredSpeed;
      t.vz = Math.sin(t.theta) * t.desiredSpeed;
      t.speed = t.desiredSpeed;
    }
  }

  _pickHeading(t) {
    const r = () => rand(-0.28, 0.28);
    const opts = [];
    if (t.z > 18) {
      opts.push(-Math.PI / 2 + r(), -Math.PI / 2 + r(), 0 + r(), Math.PI + r());
    } else if (t.z < 8.5) {
      opts.push(Math.PI / 2 + r(), Math.PI / 2 + r(), 0 + r(), Math.PI + r());
    } else {
      opts.push(0 + r(), Math.PI + r(), -Math.PI / 2 + r(), Math.PI / 2 + r());
    }
    return opts[Math.floor(this.rnd() * opts.length)];
  }

  _recycle(t) {
    const r = this.rnd();
    const idNum = ++this.idCounter;
    t.idNum = idNum;
    t.id = fmtId(idNum);
    if (r < 0.4) {
      const side = this.rnd() < 0.5 ? -1 : 1;
      t.x = side * 9.4;
      t.z = rand(6.8, 23);
      t.theta = side < 0 ? rand(-0.15, 0.15) : Math.PI + rand(-0.15, 0.15);
    } else if (r < 0.8) {
      t.x = rand(-6.5, 6.5);
      t.z = 27.6;
      t.theta = -Math.PI / 2 + rand(-0.3, 0.3);
    } else {
      t.x = rand(-5, 5);
      t.z = 4.9;
      t.theta = Math.PI / 2 + rand(-0.3, 0.3);
    }
    t.vx = Math.cos(t.theta) * 0.7;
    t.vz = Math.sin(t.theta) * 0.7;
    t.speed = 0.7;
    t.desiredSpeed = rand(0.85, 1.8);
    t.stopping = false;
    t.stopAccum = 0;
    t.stopDur = 0;
    t.stopped = false;
    t.lastStoppedAt = null;
    t.trail = [];
    t.trailAcc = 0;
    t.nextDecisionAt = this.nowMs + rand(3800, 8800);
    t.phase = this.rnd() * TAU;
    t.height = rand(1.62, 1.84);
    t.distance = Math.hypot(t.x, t.z);
  }

  _update(dt) {
    this.time += dt;
    const nowMs = (this.nowMs += dt * 1000);

    for (const t of this.targets) {
      if (nowMs >= t.nextDecisionAt) {
        if (t.stopping) {
          t.stopping = false;
          t.theta = this._pickHeading(t);
          t.desiredSpeed = rand(0.85, 1.85);
          t.nextDecisionAt = nowMs + rand(4800, 10500);
        } else if (this.rnd() < 0.3) {
          t.stopping = true;
          t.stopUntil = nowMs + rand(1.8, 4.0) * 1000;
          t.nextDecisionAt = t.stopUntil;
        } else {
          t.theta = this._pickHeading(t);
          t.desiredSpeed = rand(0.8, 1.9);
          t.nextDecisionAt = nowMs + rand(4200, 9200);
        }
      }

      // steer toward heading with soft boundary repulsion
      const ds = t.desiredSpeed;
      let dx = Math.cos(t.theta);
      let dz = Math.sin(t.theta);
      if (t.x > 6.8) dx -= (t.x - 6.8) * 0.45;
      if (t.x < -6.8) dx += (-6.8 - t.x) * 0.45;
      if (t.z > 24.2) dz -= (t.z - 24.2) * 0.42;
      if (t.z < 6.2) dz += (6.2 - t.z) * 0.55;
      const m = Math.hypot(dx, dz) || 1;
      dx /= m;
      dz /= m;
      const tvx = t.stopping ? 0 : dx * ds;
      const tvz = t.stopping ? 0 : dz * ds;
      const k = t.stopping ? 4.2 : 1.9;
      t.vx = expSmooth(t.vx, tvx, k, dt);
      t.vz = expSmooth(t.vz, tvz, k, dt);
      t.x += t.vx * dt;
      t.z += t.vz * dt;
      t.speed = Math.hypot(t.vx, t.vz);
      t.phase += dt * (4.0 + t.speed * 2.6);

      // stop history
      if (t.speed < 0.24) {
        t.stopAccum += dt;
        if (t.stopAccum > 0.3) {
          t.stopped = true;
          t.lastStoppedAt = nowMs;
          t.stopDur = t.stopAccum;
        }
      } else {
        t.stopAccum = 0;
        t.stopped = false;
        t.stopDur = 0;
      }

      // trail sampling (~8 fps)
      t.trailAcc += dt;
      if (t.trailAcc >= 0.12) {
        t.trailAcc = 0;
        t.trail.push({ x: t.x, z: t.z });
        if (t.trail.length > 28) t.trail.shift();
      }

      // recycle when out of bounds
      if (t.x < -10.2 || t.x > 10.2 || t.z < 4.35 || t.z > 29.4) this._recycle(t);
    }

    // distances & proximity
    for (const t of this.targets) {
      t.distance = Math.hypot(t.x, t.z);
      let minD = Infinity;
      for (const o of this.targets) {
        if (o === t) continue;
        const dd = Math.hypot(o.x - t.x, o.z - t.z);
        if (dd < minD) minD = dd;
      }
      t.near = minD < NEAR_DIST;
    }

    this.engine.classify(this.targets, nowMs);
    finalizeMotionMetrics(this.metrics, this.targets, this.engine.index);
  }

  // ── stage rendering ──
  _draw(ctx, W, H) {
    const horizon = H * 0.4;
    const f = H * 1.55;
    const camH = 1.55;
    const P = (x, z) => [W / 2 + (x / z) * f, horizon + (camH / z) * f];

    // sky
    const sky = ctx.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, '#04070d');
    sky.addColorStop(0.7, '#081221');
    sky.addColorStop(1, '#0d1e33');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, horizon + 1);
    // horizon glow
    const hg = ctx.createRadialGradient(W * 0.5, horizon, 10, W * 0.5, horizon, W * 0.55);
    hg.addColorStop(0, 'rgba(0,240,255,.14)');
    hg.addColorStop(0.5, 'rgba(168,85,247,.06)');
    hg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = hg;
    ctx.fillRect(0, horizon - H * 0.2, W, H * 0.4);

    // distant skyline
    ctx.fillStyle = '#0a1422';
    const bw = W / 26;
    for (let i = 0; i < 26; i++) {
      const seedH = Math.abs(Math.sin(i * 12.9898 + 4.1) * 43758.5453) % 1;
      const bh = H * (0.025 + seedH * 0.085);
      ctx.fillRect(i * bw, horizon - bh, bw - 2, bh);
    }
    ctx.fillStyle = 'rgba(0,240,255,.25)';
    for (let i = 0; i < 26; i++) {
      const seedH = Math.abs(Math.sin(i * 12.9898 + 4.1) * 43758.5453) % 1;
      if (seedH > 0.72) ctx.fillRect(i * bw + bw * 0.35, horizon - H * 0.03, 2, 2);
    }

    // ground
    const gr = ctx.createLinearGradient(0, horizon, 0, H);
    gr.addColorStop(0, '#0a1626');
    gr.addColorStop(0.5, '#071019');
    gr.addColorStop(1, '#04080e');
    ctx.fillStyle = gr;
    ctx.fillRect(0, horizon, W, H - horizon);

    // ground grid (perspective)
    ctx.save();
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.rect(0, horizon, W, H - horizon);
    ctx.clip();
    for (let X = -14; X <= 14; X += 2) {
      const a = P(X, 3.8);
      const b = P(X, 40);
      ctx.strokeStyle = X === 0 ? 'rgba(0,240,255,.22)' : 'rgba(70,120,170,.16)';
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }
    for (let Z = 4; Z <= 40; Z += 2) {
      const a = P(-16, Z);
      const b = P(16, Z);
      ctx.strokeStyle = Z % 10 === 0 ? 'rgba(90,150,210,.2)' : 'rgba(70,120,170,.11)';
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }
    // walkway band
    const w1 = P(-5.6, 3.8), w2 = P(-5.6, 40), w3 = P(5.6, 40), w4 = P(5.6, 3.8);
    ctx.beginPath();
    ctx.moveTo(w1[0], w1[1]); ctx.lineTo(w2[0], w2[1]); ctx.lineTo(w3[0], w3[1]); ctx.lineTo(w4[0], w4[1]);
    ctx.closePath();
    ctx.fillStyle = 'rgba(22,38,62,.28)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(245,158,11,.16)';
    ctx.beginPath();
    ctx.moveTo(w2[0], w2[1]); ctx.lineTo(w1[0], w1[1]);
    ctx.moveTo(w3[0], w3[1]); ctx.lineTo(w4[0], w4[1]);
    ctx.stroke();
    ctx.restore();

    // horizon line
    ctx.save();
    ctx.strokeStyle = 'rgba(0,240,255,.3)';
    ctx.lineWidth = 1;
    ctx.shadowColor = 'rgba(0,240,255,.7)';
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.moveTo(0, horizon + 0.5);
    ctx.lineTo(W, horizon + 0.5);
    ctx.stroke();
    ctx.restore();

    // range ticks on horizon (5m steps at center)
    ctx.font = '600 8px JetBrains Mono, monospace';
    ctx.fillStyle = 'rgba(110,140,175,.7)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const Z of [10, 20, 30]) {
      const gp = P(0, Z);
      ctx.fillText(`${Z}m`, gp[0] + 18, horizon + 4);
    }

    // targets far → near
    const sorted = [...this.targets].sort((a, b) => b.z - a.z);
    const labelRects = [];
    for (const t of sorted) this._drawTarget(ctx, t, P, f, W, H, labelRects);
  }

  _drawTarget(ctx, t, P, f, W, H, labelRects = []) {
    const color = t.cls === 0 ? '#a855f7' : '#f59e0b';
    const g = P(t.x, t.z);
    const h = (t.height / t.z) * f;
    const w = h * 0.44;
    const cx = g[0];
    const top = g[1] - h;
    const swing = Math.sin(t.phase);
    const moving = clamp(t.speed / 1.2, 0, 1.3);

    // ground trail
    if (t.trail.length > 1) {
      ctx.save();
      ctx.strokeStyle = hexA(color, 0.42);
      ctx.lineWidth = 1.4;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let started = false;
      for (const tp of t.trail) {
        if (tp.z < 3.9) continue;
        const pp = P(tp.x, tp.z);
        if (!started) { ctx.moveTo(pp[0], pp[1]); started = true; } else ctx.lineTo(pp[0], pp[1]);
      }
      ctx.lineTo(g[0], g[1]);
      ctx.stroke();
      ctx.restore();
    }

    // ground footprint + velocity arrow
    ctx.save();
    ctx.strokeStyle = hexA(color, 0.85);
    ctx.lineWidth = 1.3;
    ctx.fillStyle = hexA(color, 0.14);
    ctx.beginPath();
    ctx.ellipse(g[0], g[1], Math.max(3, w * 0.42), Math.max(1.4, w * 0.12), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (t.speed > 0.15) {
      const ez = Math.max(3.9, t.z + t.vz * 0.9);
      const ex = t.x + t.vx * 0.9;
      const ep = P(ex, ez);
      ctx.beginPath();
      ctx.moveTo(g[0], g[1]);
      ctx.lineTo(ep[0], ep[1]);
      ctx.stroke();
      const a = Math.atan2(ep[1] - g[1], ep[0] - g[0]);
      ctx.fillStyle = hexA(color, 0.9);
      ctx.beginPath();
      ctx.moveTo(ep[0], ep[1]);
      ctx.lineTo(ep[0] - Math.cos(a - 0.5) * 6, ep[1] - Math.sin(a - 0.5) * 6);
      ctx.lineTo(ep[0] - Math.cos(a + 0.5) * 6, ep[1] - Math.sin(a + 0.5) * 6);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // silhouette
    ctx.save();
    const bob = -Math.abs(swing) * h * 0.014 * moving;
    const hipY = top + h * 0.56 + bob;
    const shoulderY = top + h * 0.19 + bob;
    const legSwing = Math.max(h * 0.018, h * 0.09 * swing * moving);
    // legs
    ctx.strokeStyle = hexA(color, 0.85);
    ctx.lineWidth = Math.max(1.5, h * 0.05);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - h * 0.045, hipY);
    ctx.lineTo(cx - h * 0.055 - legSwing * 0.5, g[1] - 1);
    ctx.moveTo(cx + h * 0.045, hipY);
    ctx.lineTo(cx + h * 0.055 + legSwing * 0.5, g[1] - 1);
    ctx.stroke();
    // torso
    ctx.fillStyle = hexA(color, 0.26);
    ctx.strokeStyle = hexA(color, 0.92);
    ctx.lineWidth = Math.max(1.2, h * 0.022);
    ctx.beginPath();
    ctx.moveTo(cx - h * 0.135, shoulderY + h * 0.02);
    ctx.quadraticCurveTo(cx, shoulderY - h * 0.035, cx + h * 0.135, shoulderY + h * 0.02);
    ctx.lineTo(cx + h * 0.105, hipY + h * 0.03);
    ctx.quadraticCurveTo(cx, hipY + h * 0.06, cx - h * 0.105, hipY + h * 0.03);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // arms
    ctx.strokeStyle = hexA(color, 0.7);
    ctx.lineWidth = Math.max(1.2, h * 0.036);
    ctx.beginPath();
    ctx.moveTo(cx - h * 0.125, shoulderY + h * 0.05);
    ctx.lineTo(cx - h * 0.15 - legSwing * 0.35, shoulderY + h * 0.32);
    ctx.moveTo(cx + h * 0.125, shoulderY + h * 0.05);
    ctx.lineTo(cx + h * 0.15 + legSwing * 0.35, shoulderY + h * 0.32);
    ctx.stroke();
    // head
    const headR = h * 0.072;
    const headY = top + h * 0.085 + bob;
    ctx.fillStyle = hexA(color, 0.3);
    ctx.strokeStyle = hexA(color, 0.95);
    ctx.lineWidth = Math.max(1.2, h * 0.02);
    ctx.beginPath();
    ctx.arc(cx, headY, headR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // head target reticle dot
    if (h > 60) {
      ctx.fillStyle = hexA(color, 0.9);
      ctx.beginPath();
      ctx.arc(cx, headY, Math.max(1.2, h * 0.012), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // brackets
    const pad = Math.max(4, h * 0.05);
    const bx = cx - w / 2 - pad;
    const by = top - pad;
    const bwPx = w + pad * 2;
    const bhPx = h + pad * 2 + Math.abs(bob);
    drawBracketBox(ctx, bx, by, bwPx, bhPx, color, Math.max(8, h * 0.085), 1.8, 0.95);
    // pending flip indicator (hysteresis in progress)
    if (t.clsPending) {
      ctx.save();
      ctx.strokeStyle = 'rgba(234,246,255,.75)';
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.2;
      ctx.strokeRect(bx, by, bwPx, bhPx);
      ctx.restore();
    }

    // label (with collision-avoid stagger + canvas clamp)
    const label = `${t.id} · ${t.distance.toFixed(1)}m · ${t.speed.toFixed(1)}m/s${t.stopped ? ' · STOP' : ''}`;
    ctx.save();
    ctx.font = '700 9.5px JetBrains Mono, monospace';
    const tw = ctx.measureText(label).width + 12;
    ctx.restore();
    const lx = Math.max(4, Math.min(cx - tw / 2, W - tw - 4));
    let ly = Math.max(4, by - 22);
    let placed = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      const rect = { x: lx, y: ly, w: tw, h: 18 };
      const hit = labelRects.some((r) => !(rect.x + rect.w <= r.x || rect.x >= r.x + r.w || rect.y + rect.h <= r.y || rect.y >= r.y + r.h));
      if (!hit) {
        labelRects.push(rect);
        placed = true;
        break;
      }
      ly -= 19;
      if (ly < 3) break;
    }
    if (placed) {
      drawChipText(ctx, label, lx + tw / 2, ly, {
        color: t.cls === 0 ? '#ecd9ff' : '#ffe7b8',
        bg: 'rgba(4,8,14,.82)',
        border: hexA(color, 0.55),
        size: 9.5,
        align: 'center',
      });
    }
  }

  tick(now, dt, env) {
    const { ctx, W, H } = env;
    this._update(dt);
    this._draw(ctx, W, H);
    this.metrics.fps = env.fps || 0;
    return this.metrics;
  }
}
