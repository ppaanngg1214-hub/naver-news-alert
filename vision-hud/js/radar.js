// 3D perspective X-Z ground radar for Mode B (tilted grid, sweeping beam, blips, trails, velocity vectors)

import { clamp, hexA, COLORS } from './utils.js';
import { PURPLE, AMBER } from './motion-core.js';

const flashState = new Map(); // id → { flash, lastT, prevDiff }

function angDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function resetRadarState() {
  flashState.clear();
}

export function drawRadar(ctx, W, H, targets, nowSec, dt = 0.016) {
  if (W < 40 || H < 40) return;
  ctx.clearRect(0, 0, W, H);

  const d0 = 3;
  const horizon = H * 0.15;
  const baseY = H - H * 0.055;
  const fR = W * 0.17;
  const camH = ((baseY - horizon) * d0) / fR;
  const cx = W / 2;
  const G = (X, Z) => {
    const zz = Math.max(0.5, Z + d0);
    return [cx + (X * fR) / zz, horizon + (camH * fR) / zz];
  };

  // backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, 'rgba(6,10,17,0)');
  bg.addColorStop(0.12, 'rgba(7,12,21,.85)');
  bg.addColorStop(1, 'rgba(3,6,11,.98)');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // ground plane fill
  ctx.beginPath();
  const p1 = G(-19, 0), p2 = G(-19, 34), p3 = G(19, 34), p4 = G(19, 0);
  ctx.moveTo(p1[0], p1[1]);
  ctx.lineTo(p2[0], p2[1]);
  ctx.lineTo(p3[0], p3[1]);
  ctx.lineTo(p4[0], p4[1]);
  ctx.closePath();
  const gg = ctx.createLinearGradient(0, horizon, 0, baseY);
  gg.addColorStop(0, 'rgba(20,32,54,.10)');
  gg.addColorStop(1, 'rgba(14,24,42,.5)');
  ctx.fillStyle = gg;
  ctx.fill();

  // ── grid: spokes (constant X) + range rings (constant Z) ──
  ctx.save();
  ctx.lineWidth = 1;
  for (let X = -16; X <= 16; X += 4) {
    const a = G(X, 0);
    const b = G(X, 34);
    ctx.strokeStyle = X === 0 ? 'rgba(0,240,255,.32)' : 'rgba(70,120,170,.20)';
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
  }
  ctx.font = '600 8.5px JetBrains Mono, monospace';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  for (let Z = 0; Z <= 30; Z += 3) {
    const l = G(-18, Z);
    const r = G(18, Z);
    ctx.strokeStyle = Z % 15 === 0 ? 'rgba(90,150,210,.34)' : 'rgba(70,120,170,.18)';
    ctx.beginPath();
    ctx.moveTo(l[0], l[1]);
    ctx.lineTo(r[0], r[1]);
    ctx.stroke();
    if (Z > 0 && Z % 10 === 0) {
      const lp = G(15.5, Z);
      ctx.fillStyle = 'rgba(120,150,185,.85)';
      ctx.fillText(`${Z}m`, Math.min(W - 30, lp[0] + 4), lp[1]);
    }
  }
  // range labels for lateral
  for (const X of [-12, -6, 6, 12]) {
    const lp = G(X, 3.2);
    ctx.fillStyle = 'rgba(100,130,165,.7)';
    ctx.textAlign = 'center';
    ctx.fillText(`${X > 0 ? '+' : ''}${X}`, lp[0], lp[1] + 10);
  }
  ctx.restore();

  // horizon glow
  const hg = ctx.createLinearGradient(0, horizon - 16, 0, horizon + 16);
  hg.addColorStop(0, 'rgba(0,240,255,0)');
  hg.addColorStop(0.5, 'rgba(0,240,255,.12)');
  hg.addColorStop(1, 'rgba(0,240,255,0)');
  ctx.fillStyle = hg;
  ctx.fillRect(0, horizon - 16, W, 32);

  // ── sweeping beam (ping-pong ±78°, peak ≈ 1.1 rad/s) ──
  const sweepMax = 1.36; // rad
  const th = Math.sin(nowSec * 0.8) * sweepMax;
  const dir = Math.cos(nowSec * 0.8) >= 0 ? 1 : -1;
  const o = G(0, 0);
  const L = 30;
  ctx.save();
  for (let k = 14; k >= 0; k--) {
    const a = th - dir * k * 0.032;
    const e = G(Math.sin(a) * L, Math.cos(a) * L);
    ctx.strokeStyle = `rgba(0,240,255,${k === 0 ? 0.85 : 0.22 * (1 - k / 15)})`;
    ctx.lineWidth = k === 0 ? 1.8 : 1;
    if (k === 0) {
      ctx.shadowColor = '#00f0ff';
      ctx.shadowBlur = 12;
    } else ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.moveTo(o[0], o[1]);
    ctx.lineTo(e[0], e[1]);
    ctx.stroke();
  }
  ctx.restore();

  // origin marker
  ctx.save();
  ctx.fillStyle = 'rgba(0,240,255,.9)';
  ctx.beginPath();
  ctx.moveTo(o[0], o[1] - 12);
  ctx.lineTo(o[0] - 5, o[1] + 2);
  ctx.lineTo(o[0] + 5, o[1] + 2);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,240,255,.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(o[0], o[1] - 4, 16 + Math.sin(nowSec * 3) * 2, 0, Math.PI * 2);
  ctx.stroke();
  ctx.font = '600 8px JetBrains Mono, monospace';
  ctx.fillStyle = 'rgba(120,160,200,.85)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('ORIGIN · CAM-02', o[0], o[1] + 8);
  ctx.restore();

  // "AHEAD" marker
  ctx.font = '600 8px JetBrains Mono, monospace';
  ctx.fillStyle = 'rgba(90,130,170,.8)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('▲ AHEAD · +Z', cx, horizon - 14);

  // ── blips ──
  const seen = new Set();
  for (const t of targets) {
    seen.add(t.id);
    const bearing = Math.atan2(t.x, Math.max(0.1, t.z));
    const diff = angDiff(bearing, th);
    let st = flashState.get(t.id);
    if (!st) {
      st = { flash: 0.6, lastT: nowSec, prevDiff: diff };
      flashState.set(t.id, st);
    }
    // sweep crossing → flash
    if (st.prevDiff * diff <= 0 && Math.abs(diff) < 0.2) st.flash = 1;
    st.prevDiff = diff;
    st.flash = Math.max(0, st.flash - dt * 0.85);
    st.lastT = nowSec;

    const color = t.cls === 0 ? PURPLE : AMBER;
    const p = G(t.x, t.z);

    // trail (ground path)
    if (t.trail && t.trail.length > 1) {
      ctx.save();
      ctx.strokeStyle = hexA(color, 0.38);
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < t.trail.length; i++) {
        const tp = G(t.trail[i].x, t.trail[i].z);
        if (!started) { ctx.moveTo(tp[0], tp[1]); started = true; } else ctx.lineTo(tp[0], tp[1]);
      }
      ctx.lineTo(p[0], p[1]);
      ctx.stroke();
      ctx.restore();
    }

    // glow
    const rad = 16 + st.flash * 10;
    const rg = ctx.createRadialGradient(p[0], p[1], 0, p[0], p[1], rad);
    rg.addColorStop(0, hexA(color, 0.6));
    rg.addColorStop(1, hexA(color, 0));
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(p[0], p[1], rad, 0, Math.PI * 2);
    ctx.fill();

    // pulse ring
    ctx.strokeStyle = hexA(color, 0.25 + st.flash * 0.65);
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(p[0], p[1], 7 + (1 - st.flash) * 9, 0, Math.PI * 2);
    ctx.stroke();

    // blip diamond
    ctx.save();
    ctx.translate(p[0], p[1]);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 10;
    ctx.fillRect(-4, -4, 8, 8);
    ctx.restore();

    // velocity vector
    if (t.speed > 0.15) {
      const ahead = G(t.x + t.vx * 1.15, t.z + t.vz * 1.15);
      const dx = ahead[0] - p[0];
      const dy = ahead[1] - p[1];
      const m = Math.hypot(dx, dy) || 1;
      ctx.strokeStyle = hexA(color, 0.9);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(p[0], p[1]);
      ctx.lineTo(ahead[0], ahead[1]);
      ctx.stroke();
      const a = Math.atan2(dy, dx);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(ahead[0], ahead[1]);
      ctx.lineTo(ahead[0] - Math.cos(a - 0.5) * 6, ahead[1] - Math.sin(a - 0.5) * 6);
      ctx.lineTo(ahead[0] - Math.cos(a + 0.5) * 6, ahead[1] - Math.sin(a + 0.5) * 6);
      ctx.closePath();
      ctx.fill();
      void m;
    }
  }

  // ── ID labels (second pass, collision-avoiding) ──
  ctx.font = '700 9.5px JetBrains Mono, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const labelRects = [];
  for (const t of targets) {
    const p = G(t.x, t.z);
    const color = t.cls === 0 ? PURPLE : AMBER;
    const label = t.id;
    const tw = ctx.measureText(label).width + 10;
    const th = 15;
    const cands = [
      [p[0] - tw / 2, p[1] - 25],
      [p[0] - tw / 2, p[1] + 10],
      [p[0] + 8, p[1] - 8],
      [p[0] - tw - 8, p[1] - 8],
      [p[0] - tw / 2, p[1] - 42],
      [p[0] - tw / 2, p[1] + 27],
    ];
    let lx = 0;
    let ly = 0;
    let placed = false;
    for (const [cx0, cy0] of cands) {
      const rx = Math.max(2, Math.min(cx0, W - tw - 2));
      const ry = Math.max(2, Math.min(cy0, H - th - 2));
      const rect = { x: rx, y: ry, w: tw, h: th };
      const hit = labelRects.some((r) => !(rect.x + rect.w <= r.x || rect.x >= r.x + r.w || rect.y + rect.h <= r.y || rect.y >= r.y + r.h));
      if (!hit) {
        labelRects.push(rect);
        lx = rx;
        ly = ry;
        placed = true;
        break;
      }
    }
    if (!placed) continue;
    ctx.fillStyle = 'rgba(4,8,14,.78)';
    ctx.fillRect(lx, ly, tw, th);
    ctx.strokeStyle = hexA(color, 0.55);
    ctx.lineWidth = 1;
    ctx.strokeRect(lx + 0.5, ly + 0.5, tw - 1, th - 1);
    ctx.fillStyle = t.cls === 0 ? '#e3ccff' : '#ffe0a3';
    ctx.fillText(label, lx + tw / 2, ly + th / 2 + 0.5);
  }
  // prune stale flashes
  for (const id of [...flashState.keys()]) {
    if (!seen.has(id)) flashState.delete(id);
  }

  // empty state
  if (!targets.length) {
    ctx.font = '600 10px JetBrains Mono, monospace';
    ctx.fillStyle = 'rgba(110,140,175,.65)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('AWAITING TARGETS · SCANNING', cx, baseY - (baseY - horizon) * 0.45);
  }

  // corner ticks
  ctx.strokeStyle = 'rgba(168,85,247,.5)';
  ctx.lineWidth = 1.5;
  const c = 12, pad = 8;
  ctx.beginPath();
  ctx.moveTo(pad, pad + c); ctx.lineTo(pad, pad); ctx.lineTo(pad + c, pad);
  ctx.moveTo(W - pad - c, pad); ctx.lineTo(W - pad, pad); ctx.lineTo(W - pad, pad + c);
  ctx.moveTo(W - pad, H - pad - c); ctx.lineTo(W - pad, H - pad); ctx.lineTo(W - pad - c, H - pad);
  ctx.moveTo(pad + c, H - pad); ctx.lineTo(pad, H - pad); ctx.lineTo(pad, H - pad - c);
  ctx.stroke();

  void clamp;
  void COLORS;
}
