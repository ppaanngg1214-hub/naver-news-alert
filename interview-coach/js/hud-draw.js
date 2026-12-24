// Shared canvas drawing helpers for the live HUD overlay, demos and stage chrome.

import { clamp, clamp01, hexA, COLORS, deg } from './utils.js';

export function fitCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.max(1, Math.round(rect.width));
  const H = Math.max(1, Math.round(rect.height));
  const bw = Math.round(W * dpr);
  const bh = Math.round(H * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, W, H, dpr };
}

export function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

export function drawChip(ctx, text, x, y, opts = {}) {
  const {
    color = '#d6f6ff', bg = 'rgba(7,12,20,.82)', border = 'rgba(0,240,255,.32)',
    size = 11, align = 'left', weight = 700, mono = true, padX = 9, h = 24, dot = null, radius = 7,
  } = opts;
  ctx.save();
  ctx.font = `${weight} ${size}px ${mono ? "'JetBrains Mono', ui-monospace, Menlo, monospace" : "'Pretendard Variable', Pretendard, -apple-system, 'Apple SD Gothic Neo', sans-serif"}`;
  const tw = ctx.measureText(text).width;
  const dotW = dot ? 12 : 0;
  const w = tw + padX * 2 + dotW;
  let bx = x;
  if (align === 'right') bx = x - w;
  else if (align === 'center') bx = x - w / 2;
  roundRect(ctx, bx, y, w, h, radius);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.stroke();
  let tx = bx + padX;
  if (dot) {
    ctx.beginPath();
    ctx.arc(tx + 3.5, y + h / 2, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = dot;
    ctx.shadowColor = dot;
    ctx.shadowBlur = 8;
    ctx.fill();
    ctx.shadowBlur = 0;
    tx += dotW;
  }
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(text, tx, y + h / 2 + 0.5);
  ctx.restore();
  return w;
}

export function drawBracketBox(ctx, x, y, w, h, color, len, lw = 1.6, alpha = 0.85) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x, y + len); ctx.lineTo(x, y); ctx.lineTo(x + len, y);
  ctx.moveTo(x + w - len, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + len);
  ctx.moveTo(x + w, y + h - len); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - len, y + h);
  ctx.moveTo(x + len, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - len);
  ctx.stroke();
  ctx.restore();
}

export function drawPoseGizmo(ctx, cx, cy, r, yawRad, pitchRad, rollRad, color = COLORS.cyan) {
  ctx.save();
  ctx.translate(cx, cy);
  // ring
  ctx.strokeStyle = hexA(color, 0.35);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-r * 0.55, 0); ctx.lineTo(r * 0.55, 0);
  ctx.moveTo(0, -r * 0.55); ctx.lineTo(0, r * 0.55);
  ctx.strokeStyle = hexA(color, 0.25);
  ctx.stroke();
  // head normal (pitch/yaw) and roll axis
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  const hx = Math.sin(yawRad) * r * 0.92;
  const hy = -Math.sin(pitchRad) * r * 0.92;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(hx, hy);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(hx, hy, 2.6, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.save();
  ctx.rotate(rollRad);
  ctx.strokeStyle = hexA(color, 0.8);
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(-r * 0.78, 0);
  ctx.lineTo(r * 0.78, 0);
  ctx.stroke();
  ctx.restore();
  ctx.restore();
}

// Stage-level HUD chrome (status pill, mode, REC, pose readout, gizmo)
export function drawStageChrome(ctx, W, H, info) {
  const {
    modeLabel = 'DEMO SIM', statusText = '정면 응시', statusColor = COLORS.emerald,
    statusPulse = false, rec = false, faceKnown = true,
    yaw = 0, pitch = 0, roll = 0, timeText = '',
  } = info;
  ctx.save();
  // corner brackets
  const m = 14;
  const L = 20;
  drawBracketBox(ctx, m, m, W - m * 2, H - m * 2, 'rgba(0,240,255,0.28)', L, 1.4, 0.8);

  // top-left status pill (flashes its border softly while gaze drift is sustained)
  const pulseAlpha = statusPulse ? 0.55 + 0.45 * Math.abs(Math.sin((info.tSec || 0) * 6)) : 1;
  ctx.save();
  ctx.globalAlpha = pulseAlpha;
  const statusW = drawChip(ctx, statusText, m + 12, m + 12, {
    color: '#e9fbff', bg: 'rgba(6,11,18,.84)', border: hexA(statusColor, 0.55), size: 12.5,
    dot: statusColor, h: 28, padX: 11, weight: 700,
  });
  ctx.restore();

  // top-right mode chip + REC
  let rx = W - m - 12;
  if (rec) {
    const wRec = drawChip(ctx, 'REC', rx, m + 12, {
      color: '#ffe4e4', bg: 'rgba(30,6,8,.84)', border: 'rgba(239,68,68,.6)', size: 11.5, align: 'right',
      dot: '#ef4444', h: 28, padX: 10,
    });
    rx -= wRec + 8;
  }
  if (timeText) {
    const wT = drawChip(ctx, timeText, rx, m + 12, {
      color: '#bdf7ff', bg: 'rgba(6,11,18,.84)', border: 'rgba(0,240,255,.28)', size: 11.5, align: 'right', h: 28, padX: 10,
    });
    rx -= wT + 8;
  }
  drawChip(ctx, modeLabel, rx, m + 12, {
    color: '#9fb5c9', bg: 'rgba(6,11,18,.84)', border: 'rgba(120,150,180,.3)', size: 10.5, align: 'right', h: 28, padX: 10,
  });

  // bottom bar: pose readout / gizmo
  const by = H - m - 46;
  if (faceKnown) {
    const poseText = `PITCH ${pitch >= 0 ? '+' : ''}${pitch.toFixed(1)}°  YAW ${yaw >= 0 ? '+' : ''}${yaw.toFixed(1)}°  ROLL ${roll >= 0 ? '+' : ''}${roll.toFixed(1)}°`;
    drawChip(ctx, poseText, m + 12, by, {
      color: faceKnown ? '#b8f3ff' : '#8aa0b5', bg: 'rgba(6,11,18,.8)', border: 'rgba(0,240,255,.22)', size: 10.5, h: 26, padX: 10,
    });
    const gr = 20;
    drawPoseGizmo(ctx, W - m - 12 - gr - 6, by + 9, gr,
      (yaw * Math.PI) / 180, (pitch * Math.PI) / 180, (roll * Math.PI) / 180,
      statusColor === COLORS.emerald ? COLORS.cyan : statusColor);
  } else {
    drawChip(ctx, '얼굴 감지 대기 — 시선·자세 분석 대기 중', m + 12, by, {
      color: '#9fb5c9', bg: 'rgba(6,11,18,.8)', border: 'rgba(120,150,180,.3)', size: 11, h: 26, padX: 10, mono: false,
    });
  }
  ctx.restore();
  return statusW;
}

// Scrolling dB bar waveform. history: array of {db, voiced, tremor}
export function drawWaveform(canvas, history, opts = {}) {
  const { ctx, W, H } = fitCanvas(canvas);
  ctx.clearRect(0, 0, W, H);
  const { maxBars = 64, silenceDb = -46 } = opts;
  const bars = maxBars;
  const padX = 2;
  const gap = 2;
  const bw = Math.max(1.5, (W - padX * 2 - gap * (bars - 1)) / bars);
  const midY = H - 6;
  const maxH = H - 14;

  // baseline & threshold
  ctx.strokeStyle = 'rgba(120,150,180,0.14)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, midY + 0.5);
  ctx.lineTo(W, midY + 0.5);
  ctx.stroke();
  const thrNorm = clamp01((silenceDb + 60) / 56);
  const thrY = midY - thrNorm * maxH;
  ctx.setLineDash([3, 4]);
  ctx.strokeStyle = 'rgba(120,150,180,0.22)';
  ctx.beginPath();
  ctx.moveTo(0, thrY);
  ctx.lineTo(W, thrY);
  ctx.stroke();
  ctx.setLineDash([]);

  const data = history.slice(-bars);
  const offset = bars - data.length;
  for (let i = 0; i < data.length; i++) {
    const s = data[i];
    const norm = clamp01((s.db + 62) / 56);
    const h = Math.max(1.5, norm * maxH);
    const x = padX + (offset + i) * (bw + gap);
    let color = 'rgba(90,120,150,0.35)';
    if (s.voiced) {
      if (s.tremor >= 0.55) color = COLORS.amber;
      else if (norm > 0.82) color = COLORS.teal;
      else color = COLORS.cyan;
    }
    ctx.fillStyle = color;
    const alpha = s.voiced ? 0.55 + 0.45 * norm : 1;
    ctx.globalAlpha = alpha;
    roundRect(ctx, x, midY - h, bw, h, Math.min(2, bw / 2));
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}
