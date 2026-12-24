// Motion HUD core — behavioral rules (Purple vs Amber) with 0.5s hysteresis, metrics, event log

export const PURPLE = '#a855f7';
export const AMBER = '#f59e0b';
export const NEAR_DIST = 1.9; // meters — "인접" threshold

export function fmtId(n) {
  return 'T-' + String(n).padStart(2, '0');
}

function minOtherDist(t, all) {
  let d = Infinity;
  for (const o of all) {
    if (o === t) continue;
    const dd = Math.hypot(o.x - t.x, o.z - t.z);
    if (dd < d) d = dd;
  }
  return d;
}

export const RULES = [
  {
    key: 'toward',
    name: '접근 vs 이탈',
    en: 'TOWARD / AWAY',
    a: { ko: '접근', en: 'TOWARD' },
    b: { ko: '이탈', en: 'AWAY' },
    eval: (t) => (t.vz < -0.12 ? 0 : t.vz > 0.12 ? 1 : null),
  },
  {
    key: 'speed',
    name: '빠른 이동 vs 느린 이동',
    en: 'SPEED VS AVG',
    a: { ko: '빠른 이동', en: 'FASTER' },
    b: { ko: '느린 이동', en: 'SLOWER' },
    eval: (t, all) => {
      if (all.length < 2) return null;
      let s = 0;
      for (const o of all) s += o.speed;
      const avg = s / all.length;
      const d = t.speed - avg;
      if (d > 0.05) return 0;
      if (d < -0.05) return 1;
      return null;
    },
  },
  {
    key: 'stop',
    name: '정지 이력 vs 계속 이동',
    en: 'STOP HISTORY · 6s',
    a: { ko: '정지 이력', en: 'STOPPED <6s' },
    b: { ko: '계속 이동', en: 'MOVING' },
    eval: (t, all, now) => (t.lastStoppedAt != null && now - t.lastStoppedAt < 6000 ? 0 : 1),
  },
  {
    key: 'direction',
    name: '우측 이동 vs 좌측 이동',
    en: 'DRIFT L / R',
    a: { ko: '우측 이동', en: 'DRIFT RIGHT' },
    b: { ko: '좌측 이동', en: 'DRIFT LEFT' },
    eval: (t) => (t.vx > 0.08 ? 0 : t.vx < -0.08 ? 1 : null),
  },
  {
    key: 'alone',
    name: '단독 vs 인접',
    en: 'ALONE / NEAR',
    a: { ko: '단독', en: 'ALONE' },
    b: { ko: '인접', en: 'NEAR SOMEONE' },
    eval: (t, all) => (minOtherDist(t, all) < NEAR_DIST ? 1 : 0),
  },
  {
    key: 'depth',
    name: '가까운 절반 vs 먼 절반',
    en: 'NEAR / FAR HALF',
    a: { ko: '가까운 절반', en: 'NEAREST HALF' },
    b: { ko: '먼 절반', en: 'FARTHEST HALF' },
    eval: (t, all) => {
      const sorted = [...all].sort((p, q) => p.distance - q.distance);
      const idx = sorted.indexOf(t);
      return idx < Math.ceil(sorted.length / 2) ? 0 : 1;
    },
  },
];

export function createMotionMetrics() {
  return {
    hasData: false,
    targets: [],
    ruleIndex: 0,
    counts: { purple: 0, amber: 0 },
    avgSpeed: 0,
    maxSpeed: 0,
  };
}

/**
 * RuleEngine — assigns each target a binary class (0 = purple / 1 = amber) for the
 * selected rule. A class only flips after the new raw state has persisted for
 * 500 ms (hysteresis) so two-colour tracking does not flicker.
 */
export class RuleEngine {
  constructor() {
    this.index = 0;
    this.state = new Map();
  }
  setRule(i) {
    if (i === this.index || i < 0 || i >= RULES.length) return false;
    this.index = i;
    this.state.clear();
    return true;
  }
  reset() {
    this.state.clear();
  }
  classify(targets, nowMs) {
    const rule = RULES[this.index];
    const seen = new Set();
    for (const t of targets) {
      seen.add(t.id);
      const raw = rule.eval(t, targets, nowMs);
      let st = this.state.get(t.id);
      if (!st) {
        st = { cls: raw === null ? 0 : raw, pending: raw, since: nowMs };
        this.state.set(t.id, st);
      } else {
        if (raw === null) {
          st.pending = null;
        } else if (raw !== st.pending) {
          st.pending = raw;
          st.since = nowMs;
        }
        if (st.pending !== null && st.pending !== st.cls && nowMs - st.since >= 500) {
          st.cls = st.pending;
        }
      }
      t.cls = st.cls;
      t.clsLabel = st.cls === 0 ? rule.a.ko : rule.b.ko;
      t.clsPending = st.pending !== null && st.pending !== st.cls;
    }
    for (const id of [...this.state.keys()]) {
      if (!seen.has(id)) this.state.delete(id);
    }
  }
}

/** Finalises per-frame motion metrics from the classified targets. */
export function finalizeMotionMetrics(m, targets, ruleIndex) {
  let purple = 0;
  let amber = 0;
  let sumSpeed = 0;
  let maxSpeed = 0;
  for (const t of targets) {
    if (t.cls === 0) purple += 1; else amber += 1;
    sumSpeed += t.speed;
    if (t.speed > maxSpeed) maxSpeed = t.speed;
  }
  m.hasData = targets.length > 0;
  m.targets = targets;
  m.ruleIndex = ruleIndex;
  m.counts.purple = purple;
  m.counts.amber = amber;
  m.avgSpeed = targets.length ? sumSpeed / targets.length : 0;
  m.maxSpeed = maxSpeed;
  return m;
}

/** Emits motion log events (target enter/leave, stop, cluster, rule change). */
export class MotionLog {
  constructor(emit) {
    this.emit = emit || (() => {});
    this.reset();
  }
  reset() {
    this.ids = new Set();
    this.stopFlags = new Map();
    this.stopEmittedAt = new Map();
    this.clusterOn = false;
    this.lastRule = -1;
    this.primed = false;
  }
  update(m, nowMs) {
    const rule = RULES[m.ruleIndex];
    if (this.lastRule !== m.ruleIndex) {
      if (this.lastRule >= 0) {
        this.emit({ kind: 'RULE', sev: 'ok', text: `행동 규칙 전환 · <b>${rule.name}</b> (${rule.a.ko} vs ${rule.b.ko})` });
      }
      this.lastRule = m.ruleIndex;
    }
    const seen = new Set();
    for (const t of m.targets) {
      seen.add(t.id);
      if (!this.ids.has(t.id)) {
        this.ids.add(t.id);
        if (this.primed) {
          this.emit({ kind: 'TRACK', sev: 'ok', text: `타겟 <b>${t.id}</b> 추적 시작 · ${t.kindLabel || 'PERSON'} · ${t.distance.toFixed(1)}m` });
        }
      }
      if (t.stopped && !this.stopFlags.get(t.id)) {
        this.stopFlags.set(t.id, true);
        const lastEmit = this.stopEmittedAt.get(t.id) ?? -1e9;
        if (this.primed && nowMs - lastEmit > 12000) {
          this.stopEmittedAt.set(t.id, nowMs);
          this.emit({ kind: 'STOP', sev: 'warn', text: `<b>${t.id}</b> 정지 감지 · ${t.distance.toFixed(1)}m 지점 (${(t.stopDur || 0).toFixed(1)}s)` });
        }
      } else if (!t.stopped) {
        this.stopFlags.set(t.id, false);
      }
    }
    for (const id of [...this.ids]) {
      if (!seen.has(id)) {
        this.ids.delete(id);
        if (this.primed) this.emit({ kind: 'TRACK', sev: 'warn', text: `타겟 <b>${id}</b> 추적 종료 · 시야 이탈` });
      }
    }
    const near = m.targets.some((t) => t.near);
    if (near && !this.clusterOn && this.primed) {
      this.emit({ kind: 'CLUSTER', sev: 'purple', text: `인접 클러스터 감지 · 2개 이상 타겟이 <b>${NEAR_DIST}m</b> 이내` });
    }
    this.clusterOn = near;
    this.primed = true;
  }
}
