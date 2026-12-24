// Rolling waveform timeline + speed sparkline (pure canvas 2D)

import { clamp, COLORS, hexA } from './utils.js';

const MONO = 'JetBrains Mono, ui-monospace, monospace';

export class TimelineChart {
  constructor() {
    this.samples = [];
    this.window = 30; // seconds
    this.lastPush = -1;
  }
  clear() {
    this.samples = [];
    this.lastPush = -1;
  }
  push(t, gazeDev, lipDelta, tension) {
    if (this.lastPush >= 0 && t - this.lastPush < 0.05) return;
    this.lastPush = t;
    this.samples.push({ t, g: clamp(gazeDev, 0, 1), l: clamp(lipDelta, 0, 1), te: clamp(tension, 0, 1) });
    const cut = t - this.window - 1;
    while (this.samples.length && this.samples[0].t < cut) this.samples.shift();
  }
  draw(ctx, W, H, now) {
    if (W < 10 || H < 10) return;
    ctx.clearRect(0, 0, W, H);
    const padL = 28, padR = 10, padT = 8, padB = 18;
    const iw = W - padL - padR;
    const ih = H - padT - padB;
    const yOf = (v) => padT + ih * (1 - clamp(v, 0, 1));
    const xOf = (t) => padL + iw * (1 - (now - t) / this.window);

    // backdrop
    ctx.fillStyle = 'rgba(6,10,17,.55)';
    ctx.fillRect(padL, padT, iw, ih);

    // horizontal grid
    ctx.font = `600 8.5px ${MONO}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (let k = 0; k <= 4; k++) {
      const v = k / 4;
      const y = yOf(v);
      ctx.strokeStyle = k === 0 ? 'rgba(90,125,170,.45)' : 'rgba(90,125,170,.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, y + 0.5);
      ctx.lineTo(padL + iw, y + 0.5);
      ctx.stroke();
      ctx.fillStyle = 'rgba(110,135,165,.75)';
      ctx.fillText(`${Math.round(v * 100)}`, padL - 5, y);
    }
    // vertical time grid every 5s
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const nowFloor = Math.floor(now);
    for (let s = 0; s <= this.window; s += 5) {
      const x = padL + iw * (1 - s / this.window);
      ctx.strokeStyle = 'rgba(90,125,170,.12)';
      ctx.beginPath();
      ctx.moveTo(x + 0.5, padT);
      ctx.lineTo(x + 0.5, padT + ih);
      ctx.stroke();
      ctx.fillStyle = 'rgba(110,135,165,.7)';
      ctx.fillText(s === 0 ? 'NOW' : `-${s}s`, x, padT + ih + 4);
    }
    // alert threshold (tension 58)
    const yTh = yOf(0.58);
    ctx.strokeStyle = 'rgba(239,68,68,.22)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, yTh);
    ctx.lineTo(padL + iw, yTh);
    ctx.stroke();
    ctx.setLineDash([]);

    if (this.samples.length < 2) {
      ctx.fillStyle = 'rgba(110,135,165,.6)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `600 10px ${MONO}`;
      ctx.fillText('AWAITING SIGNAL…', padL + iw / 2, padT + ih / 2);
      return;
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT - 2, iw, ih + 4);
    ctx.clip();

    const series = [
      { key: 'g', color: COLORS.cyan, lw: 1.5 },
      { key: 'l', color: COLORS.amber, lw: 1.4 },
      { key: 'te', color: COLORS.purple, lw: 1.9, fill: true },
    ];
    for (const s of series) {
      ctx.beginPath();
      let started = false;
      for (const smp of this.samples) {
        const x = xOf(smp.t);
        if (x < padL - 8) continue;
        const y = yOf(smp[s.key]);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.lw;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.shadowColor = s.color;
      ctx.shadowBlur = 7;
      ctx.stroke();
      ctx.shadowBlur = 0;

      if (s.fill) {
        // soft gradient under tension line
        const lastX = xOf(this.samples[this.samples.length - 1].t);
        const firstX = Math.max(padL, xOf(this.samples[0].t));
        const grad = ctx.createLinearGradient(0, padT, 0, padT + ih);
        grad.addColorStop(0, hexA(s.color, 0.16));
        grad.addColorStop(1, hexA(s.color, 0));
        ctx.save();
        ctx.beginPath();
        started = false;
        for (const smp of this.samples) {
          const x = xOf(smp.t);
          if (x < padL - 8) continue;
          const y = yOf(smp[s.key]);
          if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        }
        ctx.lineTo(lastX, padT + ih);
        ctx.lineTo(firstX, padT + ih);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.restore();
      }
      // live head dot
      const last = this.samples[this.samples.length - 1];
      const lx = xOf(last.t);
      const ly = yOf(last[s.key]);
      ctx.fillStyle = s.color;
      ctx.shadowColor = s.color;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(lx, ly, 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    ctx.restore();
  }
}

export class Sparkline {
  constructor() {
    this.samples = [];
    this.window = 60;
    this.lastPush = -1;
  }
  clear() { this.samples = []; this.lastPush = -1; }
  push(t, v) {
    if (this.lastPush >= 0 && t - this.lastPush < 0.15) return;
    this.lastPush = t;
    this.samples.push({ t, v });
    const cut = t - this.window - 1;
    while (this.samples.length && this.samples[0].t < cut) this.samples.shift();
  }
  draw(ctx, W, H, now, color = COLORS.cyan) {
    if (W < 10 || H < 10) return;
    ctx.clearRect(0, 0, W, H);
    const pad = 4;
    const iw = W - pad * 2;
    const ih = H - pad * 2;
    ctx.strokeStyle = 'rgba(90,125,170,.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, H - pad + 0.5);
    ctx.lineTo(W - pad, H - pad + 0.5);
    ctx.stroke();
    if (this.samples.length < 2) return;
    let vmax = 1;
    for (const s of this.samples) if (s.v > vmax) vmax = s.v;
    vmax *= 1.18;
    const xOf = (t) => pad + iw * (1 - (now - t) / this.window);
    const yOf = (v) => pad + ih * (1 - clamp(v / vmax, 0, 1));
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();
    // fill
    ctx.beginPath();
    let started = false;
    for (const s of this.samples) {
      const x = xOf(s.t);
      if (x < -4) continue;
      const y = yOf(s.v);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    const last = this.samples[this.samples.length - 1];
    ctx.lineTo(xOf(last.t), H - pad);
    ctx.lineTo(Math.max(pad, xOf(this.samples[0].t)), H - pad);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, hexA(color, 0.28));
    grad.addColorStop(1, hexA(color, 0));
    ctx.fillStyle = grad;
    ctx.fill();
    // line
    ctx.beginPath();
    started = false;
    for (const s of this.samples) {
      const x = xOf(s.t);
      if (x < -4) continue;
      const y = yOf(s.v);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.shadowColor = color;
    ctx.shadowBlur = 8;
    ctx.stroke();
    ctx.shadowBlur = 0;
    // head dot
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(xOf(last.t), yOf(last.v), 2.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    // max label
    ctx.font = `600 8.5px ${MONO}`;
    ctx.fillStyle = 'rgba(120,145,175,.8)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`${vmax.toFixed(1)} m/s`, pad + 2, pad);
  }
}
