// Motion HUD · real pipeline — TensorFlow.js + COCO-SSD object detection with a lightweight
// ground-plane (X-Z) multi-object tracker. Loaded lazily from jsDelivr when camera/video is used in Mode B.

import { clamp, expSmooth, hexA } from './utils.js';
import { createMotionMetrics, finalizeMotionMetrics, fmtId, NEAR_DIST } from './motion-core.js';
import { drawBracketBox, drawChipText } from './face-core.js';
import { coverTransform } from './face-real.js';

const TFJS_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js';
const COCO_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js';

const CLASS_REAL_HEIGHT = {
  person: 1.7, bicycle: 1.05, car: 1.5, motorcycle: 1.15, bus: 3.0, truck: 2.7, dog: 0.55, cat: 0.3, bird: 0.15,
};
const ALLOWED = new Set(Object.keys(CLASS_REAL_HEIGHT));

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-hud-src="${src}"]`);
    if (existing) {
      if (existing.dataset.loaded === '1') return resolve();
      existing.remove(); // remove pending/failed element so a retry re-requests it
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.dataset.hudSrc = src;
    s.addEventListener('load', () => { s.dataset.loaded = '1'; resolve(); });
    s.addEventListener('error', () => { s.remove(); reject(new Error('스크립트 로드 실패: ' + src)); });
    document.head.appendChild(s);
  });
}

export class MotionReal {
  constructor(engine) {
    this.engine = engine;
    this.metrics = createMotionMetrics();
    this.status = 'idle';
    this.error = null;
    this.model = null;
    this._loading = null;
    this.tracks = [];
    this.idCounter = 0;
    this.detecting = false;
    this.lastDetectAt = 0;
    this.lastVt = -1;
    this.detectInterval = 190;
    this.detectMs = 0;
  }

  reset() {
    this.tracks = [];
    this.idCounter = 0;
    this.lastVt = -1;
    this.metrics.hasData = false;
    this.metrics.targets = [];
    this.engine.reset && this.engine.reset();
  }

  async load() {
    if (this.status === 'ready' && this.model) return;
    if (this._loading) return this._loading;
    this.status = 'loading';
    this.error = null;
    this._loading = (async () => {
      await loadScript(TFJS_URL);
      await loadScript(COCO_URL);
      if (!window.cocoSsd || !window.tf) throw new Error('COCO-SSD 라이브러리를 찾을 수 없습니다');
      const tf = window.tf;
      // initialize a TF.js backend; some GPUs / remote sessions stall WebGL init → fall back to CPU
      let ready = false;
      try {
        ready = await Promise.race([
          tf.ready().then(() => true),
          new Promise((res) => setTimeout(() => res(false), 6000)),
        ]);
      } catch (e) {
        ready = false;
      }
      if (!ready || !tf.getBackend()) {
        try {
          await tf.setBackend('cpu');
          await tf.ready();
          ready = !!tf.getBackend();
        } catch (e2) {
          ready = false;
        }
      }
      if (!ready) throw new Error('TensorFlow.js 백엔드 초기화 시간 초과');
      this.model = await window.cocoSsd.load({ base: 'lite_mobilenet_v2' });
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

  _scheduleDetect(video, nowMs) {
    if (this.detecting || !this.model) return;
    if (nowMs - this.lastDetectAt < this.detectInterval) return;
    this.detecting = true;
    this.lastDetectAt = nowMs;
    const t0 = performance.now();
    this.model
      .detect(video)
      .then((preds) => {
        this.detectMs = performance.now() - t0;
        this._ingest(preds || [], video, performance.now());
      })
      .catch((err) => {
        console.warn('COCO-SSD detect failed', err);
      })
      .finally(() => {
        this.detecting = false;
      });
  }

  _ingest(preds, video, nowMs) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return;
    const f = vh * 0.95; // focal estimate (vertical FOV ≈ 55°)
    const dets = [];
    for (const p of preds) {
      if (!ALLOWED.has(p.class) || p.score < 0.42) continue;
      const [bx, by, bw, bh] = p.bbox;
      if (bh < 12 || bw < 6) continue;
      const realH = CLASS_REAL_HEIGHT[p.class];
      const z = clamp((realH * f) / bh, 1.5, 38);
      const x = (((bx + bw / 2) - vw / 2) / f) * z;
      dets.push({ cls: p.class, score: p.score, box: [bx, by, bw, bh], x, z });
    }
    // greedy nearest-neighbour association on the ground plane
    const used = new Set();
    const matchedTracks = new Set();
    for (const d of dets) {
      let best = null;
      let bestCost = Infinity;
      for (const t of this.tracks) {
        if (matchedTracks.has(t)) continue;
        const age = clamp((nowMs - t.lastSeen) / 1000, 0, 0.8);
        const px = t.x + t.vx * age;
        const pz = t.z + t.vz * age;
        let cost = Math.hypot(px - d.x, pz - d.z);
        if (t.kind !== d.cls) cost += 1.2;
        const gate = 2.2 + t.speed * 0.5;
        if (cost < gate && cost < bestCost) {
          best = t;
          bestCost = cost;
        }
      }
      if (best) {
        matchedTracks.add(best);
        used.add(d);
        this._updateTrack(best, d, nowMs);
      }
    }
    for (const d of dets) {
      if (used.has(d)) continue;
      this._newTrack(d, nowMs);
    }
    // prune stale
    this.tracks = this.tracks.filter((t) => nowMs - t.lastSeen < 1300);
    void NEAR_DIST;
  }

  _newTrack(d, nowMs) {
    const idNum = ++this.idCounter;
    this.tracks.push({
      id: fmtId(idNum),
      idNum,
      kind: d.cls,
      kindLabel: d.cls.toUpperCase(),
      score: d.score,
      box: d.box,
      x: d.x,
      z: d.z,
      vx: 0,
      vz: 0,
      speed: 0,
      trail: [{ x: d.x, z: d.z }],
      trailAcc: 0,
      lastSeen: nowMs,
      stopAccum: 0,
      stopDur: 0,
      stopped: false,
      lastStoppedAt: null,
      distance: Math.hypot(d.x, d.z),
      near: false,
      cls: 0,
      clsLabel: '',
      clsPending: false,
    });
  }

  _updateTrack(t, d, nowMs) {
    const dtSec = clamp((nowMs - t.lastSeen) / 1000, 0.05, 0.8);
    let ivx = (d.x - t.x) / dtSec;
    let ivz = (d.z - t.z) / dtSec;
    const ispeed = Math.hypot(ivx, ivz);
    if (ispeed > 6) {
      ivx = (ivx / ispeed) * 6;
      ivz = (ivz / ispeed) * 6;
    }
    t.vx = expSmooth(t.vx, ivx, 4.5, dtSec);
    t.vz = expSmooth(t.vz, ivz, 4.5, dtSec);
    t.x = d.x;
    t.z = d.z;
    t.kind = d.cls;
    t.kindLabel = d.cls.toUpperCase();
    t.score = d.score;
    t.box = d.box;
    t.lastSeen = nowMs;
    t.speed = Math.hypot(t.vx, t.vz);
    // stop history
    if (t.speed < 0.25) {
      t.stopAccum += dtSec;
      if (t.stopAccum > 0.4) {
        t.stopped = true;
        t.lastStoppedAt = nowMs;
        t.stopDur = t.stopAccum;
      }
    } else {
      t.stopAccum = 0;
      t.stopped = false;
      t.stopDur = 0;
    }
    // trail (~8 fps)
    t.trailAcc += dtSec;
    if (t.trailAcc >= 0.12) {
      t.trailAcc = 0;
      t.trail.push({ x: t.x, z: t.z });
      if (t.trail.length > 26) t.trail.shift();
    }
  }

  tick(now, dt, env) {
    const { ctx, W, H, video, live } = env;
    const m = this.metrics;
    const nowMs = performance.now();
    if (this.status !== 'ready' || !this.model) {
      m.hasData = false;
      m.targets = [];
      return m;
    }
    if (!video || video.readyState < 2 || !video.videoWidth) {
      m.hasData = false;
      m.targets = [];
      return m;
    }
    const vt = live ? -1 : video.currentTime;
    if (live || vt !== this.lastVt) {
      this.lastVt = vt;
      this._scheduleDetect(video, nowMs);
    }

    // projected (smoothed) positions for radar / rules
    const ageCap = (t) => clamp((nowMs - t.lastSeen) / 1000, 0, 0.35);
    const targets = this.tracks.map((t) => ({
      id: t.id,
      idNum: t.idNum,
      kind: t.kind,
      kindLabel: t.kindLabel,
      x: t.x + t.vx * ageCap(t),
      z: Math.max(1.2, t.z + t.vz * ageCap(t)),
      vx: t.vx,
      vz: t.vz,
      speed: t.speed,
      distance: Math.hypot(t.x, t.z),
      trail: t.trail,
      stopped: t.stopped,
      stopDur: t.stopDur,
      lastStoppedAt: t.lastStoppedAt,
      near: false,
      cls: t.cls || 0,
      clsLabel: t.clsLabel || '',
      clsPending: !!t.clsPending,
      box: t.box,
      score: t.score,
      _ref: t,
    }));
    // proximity
    for (const t of targets) {
      let minD = Infinity;
      for (const o of targets) {
        if (o === t) continue;
        const dd = Math.hypot(o.x - t.x, o.z - t.z);
        if (dd < minD) minD = dd;
      }
      t.near = minD < NEAR_DIST;
    }
    this.engine.classify(targets, nowMs);
    // write back classification to persistent tracks
    for (const t of targets) {
      const r = t._ref;
      r.cls = t.cls;
      r.clsLabel = t.clsLabel;
      r.clsPending = t.clsPending;
      r.distance = t.distance;
      r.near = t.near;
    }
    finalizeMotionMetrics(m, targets, this.engine.index);

    // ── draw brackets on the video frame ──
    if (video.videoWidth) {
      const T = coverTransform(video.videoWidth, video.videoHeight, W, H);
      const visible = targets.filter((t) => nowMs - t._ref.lastSeen < 900);
      for (const t of visible) {
        if (!t.box) continue;
        const [bx, by, bw, bh] = t.box;
        const x = T.dx + bx * T.scale;
        const y = T.dy + by * T.scale;
        const w = bw * T.scale;
        const h = bh * T.scale;
        const color = t.cls === 0 ? '#a855f7' : '#f59e0b';
        drawBracketBox(ctx, x, y, w, h, color, Math.max(10, Math.min(w, h) * 0.16), 2, 0.95);
        if (t.clsPending) {
          ctx.save();
          ctx.strokeStyle = 'rgba(234,246,255,.7)';
          ctx.setLineDash([3, 3]);
          ctx.lineWidth = 1.2;
          ctx.strokeRect(x, y, w, h);
          ctx.restore();
        }
        const label = `${t.id} · ${t.kindLabel} · ${t.distance.toFixed(1)}m · ${t.speed.toFixed(1)}m/s${t.stopped ? ' · STOP' : ''}`;
        drawChipText(ctx, label, x + w / 2, Math.max(4, y - 22), {
          color: t.cls === 0 ? '#ecd9ff' : '#ffe7b8',
          bg: 'rgba(4,8,14,.8)',
          border: hexA(color, 0.55),
          size: 9.5,
          align: 'center',
        });
      }
    }
    return m;
  }
}
