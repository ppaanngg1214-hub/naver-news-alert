// Face HUD core — metrics schema, signal fusion (tension index), event detection, shared HUD drawing helpers

import { clamp, expSmooth, COLORS, hexA } from './utils.js';

export const NV_FILTER = 'grayscale(1) brightness(1.22) contrast(1.22) sepia(1) hue-rotate(68deg) saturate(2.9)';

export function createFaceMetrics() {
  return {
    hasData: false,
    gaze: { h: 0, v: 0, dir: 'CENTER', axis: null, sustained: 0, alert: false },
    pose: { pitch: 0, yaw: 0, roll: 0 },
    motion: 0,
    lips: { open: 0, stretch: 0, delta: 0, smooth: 0, active: false },
    blink: { value: 0, count: 0, rate: 0, lastAt: -10 },
    tension: {
      score: 0,
      status: '데이터 부족',
      statusKey: 'nodata',
      comp: { gaze: 0, blink: 0, lip: 0, pose: 0 },
    },
  };
}

export function classifyGaze(h, v) {
  const hx = Math.abs(h) > 0.28 ? (h > 0 ? 'RIGHT' : 'LEFT') : '';
  const vy = Math.abs(v) > 0.34 ? (v > 0 ? 'DOWN' : 'UP') : '';
  if (!hx && !vy) return { dir: 'CENTER', axis: null };
  if (hx && vy) return { dir: `${vy}-${hx}`, axis: 'diag' };
  return { dir: hx || vy, axis: hx ? 'h' : 'v' };
}

export function tensionStatus(score) {
  if (score < 30) return { text: '안정', key: 'calm' };
  if (score < 58) return { text: '주의', key: 'warn' };
  return { text: '변화 감지', key: 'high' };
}

/**
 * Consumes face metrics frame by frame (works for both the synthetic demo and
 * the real MediaPipe FaceLandmarker pipeline), maintains rolling state and
 * emits timestamped signal events through `emit({kind, sev, text})`.
 */
export class FaceSignalTracker {
  constructor(emit) {
    this.emit = emit || (() => {});
    this.reset();
  }

  reset() {
    this.elapsed = 0;
    // blink
    this.blinkOpen = false;
    this.blinkTimes = [];
    this.blinkCount = 0;
    this.lastBlinkAt = -10;
    this.blinkCooldown = 0;
    // gaze
    this.gazeSustained = 0;
    this.gazeAlert = false;
    this.gazePeak = 0;
    // lips
    this.lipSmooth = 0;
    this.lipHold = 0;
    this.lipCooldown = 0;
    // pose
    this.firstPose = true;
    this.prevYaw = 0;
    this.prevPitch = 0;
    this.prevRoll = 0;
    this.headSpeed = 0;
    this.turnOn = false;
    // tension
    this.tension = 0;
    this.tensionSpiking = false;
    this.tensionCooldown = 0;
    // tracking
    this.locked = false;
    this.lostTime = 0;
    this.lostEmitted = false;
  }

  _say(kind, sev, text) {
    this.emit({ kind, sev, text, t: this.elapsed });
  }

  update(m, dt) {
    dt = clamp(dt, 0, 0.2);
    const t = (this.elapsed += dt);

    // ── blink counting (from blink intensity 0..1, demo or blendshape) ──
    const bv = clamp(m.blink.value || 0, 0, 1);
    if (bv > 0.5 && !this.blinkOpen && t - this.lastBlinkAt > 0.11) {
      this.blinkOpen = true;
      this.lastBlinkAt = t;
      this.blinkCount += 1;
      this.blinkTimes.push(t);
    } else if (bv < 0.32) {
      this.blinkOpen = false;
    }
    while (this.blinkTimes.length && t - this.blinkTimes[0] > 60) this.blinkTimes.shift();
    const observed = Math.min(60, Math.max(10, t));
    m.blink.count = this.blinkCount;
    m.blink.rate = Math.round((this.blinkTimes.length * 60) / observed);
    m.blink.lastAt = this.lastBlinkAt;

    // ── subject presence ──
    if (!m.hasData) {
      this.locked = false;
      this.lostTime += dt;
      if (this.lostTime > 1.0 && !this.lostEmitted) {
        this.lostEmitted = true;
        this._say('TRACK', 'warn', '얼굴 추적 상실 · 1.0s 이상 감지 없음');
      }
      if (this.lostTime > 0.5) {
        m.gaze.sustained = 0;
        m.gaze.alert = false;
        m.gaze.dir = 'CENTER';
        m.lips.active = false;
        this.gazeSustained = 0;
        this.gazeAlert = false;
        this.tension = 0;
        m.tension.score = 0;
        m.tension.status = '데이터 부족';
        m.tension.statusKey = 'nodata';
        m.tension.comp = { gaze: 0, blink: 0, lip: 0, pose: 0 };
      }
      return;
    }
    if (!this.locked) {
      this.locked = true;
      this.lostTime = 0;
      this.lostEmitted = false;
      this._say('TRACK', 'ok', '얼굴 추적 시작 · <b>478</b> 포인트 메시 활성');
    }

    // ── gaze ──
    const g = m.gaze;
    const sideH = Math.abs(g.h) > 0.28;
    const sideV = Math.abs(g.v) > 0.34;
    const side = sideH || sideV;
    if (side) {
      this.gazeSustained = Math.min(9.9, this.gazeSustained + dt);
      if (this.gazeAlert) this.gazePeak = this.gazeSustained;
    } else {
      this.gazeSustained = 0;
    }
    g.sustained = this.gazeSustained;
    const cls = classifyGaze(g.h, g.v);
    g.dir = cls.dir;
    g.axis = cls.axis;
    if (!this.gazeAlert && this.gazeSustained >= 0.6) {
      this.gazeAlert = true;
      this.gazePeak = this.gazeSustained;
      this._say(
        'GAZE',
        'alert',
        `측면 시선 지속 <b>${this.gazeSustained.toFixed(1)}s</b> · ${cls.dir} (H ${g.h >= 0 ? '+' : ''}${g.h.toFixed(2)} · V ${g.v >= 0 ? '+' : ''}${g.v.toFixed(2)})`
      );
    }
    if (this.gazeAlert && !side) {
      this.gazeAlert = false;
      this._say('GAZE', 'ok', `시선 중앙 복귀 · 측면 지속 ${this.gazePeak.toFixed(1)}s`);
      this.gazePeak = 0;
    }
    g.alert = this.gazeAlert;

    // ── head pose dynamics ──
    if (this.firstPose) {
      this.prevYaw = m.pose.yaw;
      this.prevPitch = m.pose.pitch;
      this.prevRoll = m.pose.roll;
      this.firstPose = false;
    }
    const dy = m.pose.yaw - this.prevYaw;
    const dp = m.pose.pitch - this.prevPitch;
    const dr = m.pose.roll - this.prevRoll;
    const instSpeed = Math.sqrt(dy * dy + dp * dp + dr * dr) / Math.max(dt, 1e-3);
    this.headSpeed = expSmooth(this.headSpeed, Math.min(instSpeed, 400), 6, dt);
    m.motion = this.headSpeed;
    this.prevYaw = m.pose.yaw;
    this.prevPitch = m.pose.pitch;
    this.prevRoll = m.pose.roll;
    if (!this.turnOn && Math.abs(m.pose.yaw) > 15) {
      this.turnOn = true;
      const dirTxt = m.pose.yaw > 0 ? '우측' : '좌측';
      this._say(
        'POSE',
        'purple',
        `고개 회전 감지 · YAW <b>${m.pose.yaw > 0 ? '+' : ''}${m.pose.yaw.toFixed(1)}°</b> (${dirTxt}) · PITCH ${m.pose.pitch >= 0 ? '+' : ''}${m.pose.pitch.toFixed(1)}°`
      );
    } else if (this.turnOn && Math.abs(m.pose.yaw) < 7) {
      this.turnOn = false;
    }

    // ── lips ──
    this.lipSmooth = expSmooth(this.lipSmooth, clamp(m.lips.delta, 0, 100), 9, dt);
    m.lips.smooth = this.lipSmooth;
    m.lips.active = this.lipSmooth > 16;
    this.lipCooldown = Math.max(0, this.lipCooldown - dt);
    if (this.lipSmooth > 34) this.lipHold += dt;
    else this.lipHold = Math.max(0, this.lipHold - dt * 2.5);
    if (this.lipHold >= 0.3 && this.lipCooldown <= 0) {
      this.lipCooldown = 6;
      this._say(
        'LIP',
        'warn',
        `고강도 입술 움직임 감지 · LIP Δ <b>${this.lipSmooth.toFixed(1)}</b> (시각적 움직임 에너지 · 음성 인식 아님)`
      );
    }

    // ── blink burst ──
    this.blinkCooldown = Math.max(0, this.blinkCooldown - dt);
    const recent = this.blinkTimes.filter((x) => t - x <= 5).length;
    if (recent >= 3 && this.blinkCooldown <= 0) {
      this.blinkCooldown = 8;
      this._say('BLINK', 'warn', `빠른 깜빡임 감지 · 5초 내 <b>${recent}회</b> (${m.blink.rate}/min)`);
    }

    // ── experimental tension index (behavioral signal fusion) ──
    const comp = {
      gaze: clamp(this.gazeSustained / 1.5) * 30 + clamp(Math.abs(g.h) / 0.85) * 8,
      blink: clamp((m.blink.rate - 24) / 26) * 14,
      lip: clamp(this.lipSmooth / 42) * 26,
      pose: clamp(this.headSpeed / 42) * 16,
    };
    const raw = clamp(6 + comp.gaze + comp.blink + comp.lip + comp.pose, 0, 100);
    const k = raw > this.tension ? 4.2 : 1.1;
    this.tension = expSmooth(this.tension, raw, k, dt);
    const st = tensionStatus(this.tension);
    m.tension.score = this.tension;
    m.tension.status = st.text;
    m.tension.statusKey = st.key;
    m.tension.comp = comp;

    this.tensionCooldown = Math.max(0, this.tensionCooldown - dt);
    if (this.tension >= 58 && !this.tensionSpiking && this.tensionCooldown <= 0) {
      this.tensionSpiking = true;
      this.tensionCooldown = 7;
      this._say('TENSION', 'alert', `긴장도 참고 지수 상승 · <b>${Math.round(this.tension)}</b> / 100 (${st.text})`);
    } else if (this.tension < 44) {
      this.tensionSpiking = false;
    }
  }
}

// ═══════════════════════════════════════════════════════════════════
// Drawing helpers
// ═══════════════════════════════════════════════════════════════════

/** Rotate a 3D point: yaw about Y (positive → toward image right), pitch about X (positive → look down), roll about Z (positive → clockwise). */
export function rot3(x, y, z, yaw, pitch, roll) {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const x1 = x * cy + z * sy;
  const z1 = -x * sy + z * cy;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y2 = y * cp + z1 * sp;
  const z2 = -y * sp + z1 * cp;
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const x3 = x1 * cr - y2 * sr;
  const y3 = x1 * sr + y2 * cr;
  return [x3, y3, z2];
}

export function rr(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export function drawBracketBox(ctx, x, y, w, h, color, len = 14, lw = 1.6, alpha = 0.9) {
  ctx.save();
  ctx.strokeStyle = hexA(color, alpha);
  ctx.lineWidth = lw;
  ctx.shadowColor = hexA(color, 0.8);
  ctx.shadowBlur = 8;
  ctx.lineCap = 'square';
  const l = Math.min(len, w / 3, h / 3);
  ctx.beginPath();
  // tl
  ctx.moveTo(x, y + l); ctx.lineTo(x, y); ctx.lineTo(x + l, y);
  // tr
  ctx.moveTo(x + w - l, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + l);
  // br
  ctx.moveTo(x + w, y + h - l); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - l, y + h);
  // bl
  ctx.moveTo(x + l, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - l);
  ctx.stroke();
  ctx.restore();
}

export function drawChipText(ctx, text, x, y, { color = '#dbe9f7', bg = 'rgba(4,8,14,.72)', border = 'rgba(120,170,220,.28)', size = 10, weight = 700, align = 'left', padX = 6, padY = 4, font = 'JetBrains Mono, monospace' } = {}) {
  ctx.save();
  ctx.font = `${weight} ${size}px ${font}`;
  const tw = ctx.measureText(text).width;
  const bw = tw + padX * 2;
  const bh = size + padY * 2;
  let bx = x;
  if (align === 'right') bx = x - bw;
  else if (align === 'center') bx = x - bw / 2;
  ctx.fillStyle = bg;
  rr(ctx, bx, y, bw, bh, 4);
  ctx.fill();
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(text, bx + padX, y + bh / 2 + 0.5);
  ctx.restore();
  return { w: bw, h: bh };
}

/** Gaze vector with arrowhead + target reticle. dir is unit-ish screen vector. */
export function drawGazeVector(ctx, ox, oy, dx, dy, len, color, alpha = 1, alertPulse = 0) {
  const mag = Math.hypot(dx, dy) || 1;
  const ux = dx / mag;
  const uy = dy / mag;
  const ex = ox + ux * len;
  const ey = oy + uy * len;
  ctx.save();
  ctx.globalAlpha = alpha;
  const grad = ctx.createLinearGradient(ox, oy, ex, ey);
  grad.addColorStop(0, hexA(color, 0.05));
  grad.addColorStop(0.25, hexA(color, 0.85));
  grad.addColorStop(1, hexA(color, 0.95));
  ctx.strokeStyle = grad;
  ctx.lineWidth = 1.8;
  ctx.shadowColor = color;
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.moveTo(ox, oy);
  ctx.lineTo(ex, ey);
  ctx.stroke();
  // arrow head
  const a = Math.atan2(uy, ux);
  const hl = 9;
  ctx.beginPath();
  ctx.moveTo(ex, ey);
  ctx.lineTo(ex - Math.cos(a - 0.45) * hl, ey - Math.sin(a - 0.45) * hl);
  ctx.moveTo(ex, ey);
  ctx.lineTo(ex - Math.cos(a + 0.45) * hl, ey - Math.sin(a + 0.45) * hl);
  ctx.stroke();
  // reticle
  ctx.shadowBlur = 8;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(ex, ey, 8 + alertPulse * 3, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(ex - 13, ey); ctx.lineTo(ex - 4, ey);
  ctx.moveTo(ex + 4, ey); ctx.lineTo(ex + 13, ey);
  ctx.moveTo(ex, ey - 13); ctx.lineTo(ex, ey - 4);
  ctx.moveTo(ex, ey + 4); ctx.lineTo(ex, ey + 13);
  ctx.stroke();
  // center dot
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(ex, ey, 2.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  return { x: ex, y: ey };
}

/** 3D head-axis gizmo (X red = pitch axis, Y green = yaw axis, Z cyan = roll axis) */
export function drawPoseGizmo(ctx, cx, cy, r, yaw, pitch, roll, label = 'HEAD AXIS') {
  ctx.save();
  // backdrop
  ctx.fillStyle = 'rgba(4,8,14,.55)';
  ctx.beginPath();
  ctx.arc(cx, cy, r + 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(90,130,175,.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, r + 12, 0, Math.PI * 2);
  ctx.stroke();
  // faint ring ticks
  ctx.strokeStyle = 'rgba(90,130,175,.28)';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (r + 7), cy + Math.sin(a) * (r + 7));
    ctx.lineTo(cx + Math.cos(a) * (r + 11), cy + Math.sin(a) * (r + 11));
    ctx.stroke();
  }
  const axes = [
    { v: [1, 0, 0], c: '#ff6262', t: 'X' },
    { v: [0, 1, 0], c: '#4ade80', t: 'Y' },
    { v: [0, 0, 1], c: '#00f0ff', t: 'Z' },
  ];
  // sort by depth (z) so nearer axes draw on top
  const mapped = axes.map((a) => {
    const [x, y, z] = rot3(a.v[0], a.v[1], a.v[2], yaw, pitch, roll);
    return { x, y, z, c: a.c, t: a.t };
  });
  mapped.sort((a, b) => a.z - b.z);
  for (const a of mapped) {
    const px = cx + a.x * r;
    const py = cy + a.y * r;
    ctx.strokeStyle = a.c;
    ctx.fillStyle = a.c;
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.shadowColor = a.c;
    ctx.shadowBlur = 8;
    ctx.globalAlpha = 0.55 + 0.45 * clamp((a.z + 1) / 2);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(px, py);
    ctx.stroke();
    // tip
    const m = Math.hypot(a.x, a.y) || 1;
    const tx = cx + (a.x / m) * (r + 5);
    const ty = cy + (a.y / m) * (r + 5);
    ctx.beginPath();
    ctx.arc(tx, ty, 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.font = '700 9px JetBrains Mono, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(a.t, tx + (a.x / m) * 8, ty + (a.y / m) * 8);
  }
  // origin
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#eaf6ff';
  ctx.beginPath();
  ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
  ctx.fill();
  // label
  ctx.font = '600 8px JetBrains Mono, monospace';
  ctx.fillStyle = 'rgba(140,165,195,.8)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText(label, cx, cy - r - 17);
  ctx.restore();
}
