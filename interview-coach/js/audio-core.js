// Web Audio analysis: live dB level, voice activity, rough pitch and a
// heuristic "voice tremor / instability" estimator from AnalyserNode frames.
// Runs entirely in the browser (no audio is recorded or uploaded by this module).

import { clamp, clamp01, expSmooth } from './utils.js';

const SILENCE_DB = -46;

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.source = null;
    this.analyser = null;
    this.elSource = null;
    this.elAnalyser = null;
    this.kind = null; // 'stream' | 'element'
    this.buf = null;
    this.sr = 44100;
    this.smoothRms = 0;
    this.smoothPitch = 0;
    this.smoothZcr = 0;
    this.tremor = 0;
    this.pitch = 0;
    this.lastStat = { db: -90, voiced: false, pitchHz: 0, tremor: 0, zcr: 0, rms: 0 };
  }

  _ensureCtx() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error('Web Audio API를 지원하지 않는 브라우저입니다.');
      this.ctx = new AC();
    }
    return this.ctx;
  }

  _resetSmooth() {
    this.smoothRms = 0;
    this.smoothPitch = 0;
    this.smoothZcr = 0;
    this.tremor = 0;
    this.pitch = 0;
    this.lastStat = { db: -90, voiced: false, pitchHz: 0, tremor: 0, zcr: 0, rms: 0 };
  }

  async resume() {
    if (this.ctx && this.ctx.state === 'suspended') {
      try { await this.ctx.resume(); } catch (e) { /* user gesture may still be required */ }
    }
  }

  async attachStream(stream) {
    const ctx = this._ensureCtx();
    if (this.source) {
      try { this.source.disconnect(); } catch (e) { /* noop */ }
    }
    this.source = ctx.createMediaStreamSource(stream);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.4;
    this.source.connect(this.analyser); // NOT connected to destination (no feedback)
    this.kind = 'stream';
    this.buf = new Float32Array(this.analyser.fftSize);
    this.sr = ctx.sampleRate;
    await this.resume();
    this._resetSmooth();
  }

  attachElement(videoEl) {
    const ctx = this._ensureCtx();
    if (!this.elSource) {
      this.elSource = ctx.createMediaElementSource(videoEl);
      this.elAnalyser = ctx.createAnalyser();
      this.elAnalyser.fftSize = 2048;
      this.elAnalyser.smoothingTimeConstant = 0.4;
      this.elSource.connect(this.elAnalyser);
      this.elAnalyser.connect(ctx.destination); // keep video audio audible
    }
    this.analyser = this.elAnalyser;
    this.kind = 'element';
    this.buf = new Float32Array(this.analyser.fftSize);
    this.sr = ctx.sampleRate;
    this._resetSmooth();
  }

  detach() {
    try { if (this.source) this.source.disconnect(); } catch (e) { /* noop */ }
    if (this.kind === 'stream' && this.ctx) {
      try { this.ctx.close(); } catch (e) { /* noop */ }
      this.ctx = null;
      this.source = null;
    }
    this.analyser = null;
    this.kind = null;
    this._resetSmooth();
  }

  _estimatePitch(buf, sr) {
    const step = sr > 32000 ? 2 : 1;
    const dsr = sr / step;
    const n = Math.floor(buf.length / step);
    const minLag = Math.max(2, Math.floor(dsr / 350));
    const maxLag = Math.min(n - 4, Math.floor(dsr / 70));
    let e0 = 0;
    for (let i = 0; i < n; i++) {
      const v = buf[i * step];
      e0 += v * v;
    }
    e0 /= n;
    if (e0 < 1e-6) return 0;
    let bestLag = -1;
    let bestVal = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let c = 0;
      const cnt = n - lag;
      for (let i = 0; i < cnt; i++) c += buf[i * step] * buf[(i + lag) * step];
      c /= cnt;
      if (c > bestVal) {
        bestVal = c;
        bestLag = lag;
      }
    }
    const norm = bestVal / e0;
    if (bestLag > 0 && norm > 0.45) return dsr / bestLag;
    return 0;
  }

  tick(dt) {
    if (!this.analyser || !this.ctx) return this.lastStat;
    const n = this.buf.length;
    if (this.analyser.getFloatTimeDomainData) {
      this.analyser.getFloatTimeDomainData(this.buf);
    } else {
      const u = new Uint8Array(n);
      this.analyser.getByteTimeDomainData(u);
      for (let i = 0; i < n; i++) this.buf[i] = (u[i] - 128) / 128;
    }
    let sum = 0;
    let zc = 0;
    let prev = 0;
    for (let i = 0; i < n; i++) {
      const v = this.buf[i];
      sum += v * v;
      if ((v >= 0) !== (prev >= 0)) zc++;
      prev = v;
    }
    const rms = Math.sqrt(sum / n);
    const db = 20 * Math.log10(Math.max(rms, 1e-6));
    const voiced = db > SILENCE_DB && db < -0.5;
    const zcr = (zc / n) * (this.sr / 2);

    let pitch = 0;
    if (voiced && db > -40) pitch = this._estimatePitch(this.buf, this.sr);

    // ── heuristic voice-stability (tremor) estimator ──
    // Frame-to-frame pitch jitter (strongest cue), amplitude jitter and
    // spectral-proxy (zero-crossing) jitter in voiced segments only.
    this.smoothRms = expSmooth(this.smoothRms, rms, 10, dt);
    this.smoothZcr = expSmooth(this.smoothZcr, zcr, 6, dt);
    let tremorRaw = 0;
    if (voiced) {
      const ampJit = Math.abs(rms - this.smoothRms) / Math.max(this.smoothRms, 0.004);
      const ampScore = clamp01((ampJit - 0.30) / 0.45);
      let pitchScore = 0;
      if (pitch > 0) {
        if (this.smoothPitch <= 0) this.smoothPitch = pitch;
        const pjit = Math.abs(pitch - this.smoothPitch) / Math.max(this.smoothPitch, 1);
        pitchScore = clamp01((pjit - 0.035) / 0.11);
        this.smoothPitch = expSmooth(this.smoothPitch, pitch, 5, dt);
        this.pitch = this.smoothPitch;
      } else {
        this.pitch = 0;
      }
      const zjit = Math.abs(zcr - this.smoothZcr) / Math.max(this.smoothZcr, 1);
      const zScore = clamp01((zjit - 0.25) / 0.6);
      tremorRaw = clamp01(0.45 * pitchScore + 0.35 * ampScore + 0.20 * zScore);
    } else {
      this.smoothPitch = 0;
      this.pitch = 0;
    }
    this.tremor = expSmooth(this.tremor, tremorRaw, 5, dt);

    this.lastStat = {
      db: clamp(db, -99, 0),
      voiced,
      pitchHz: this.pitch > 0 ? this.pitch : 0,
      tremor: voiced || this.tremor > 0.05 ? clamp01(this.tremor) : 0,
      zcr,
      rms,
    };
    return this.lastStat;
  }
}

export { SILENCE_DB };
