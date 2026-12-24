// DOM binding layer — telemetry panels, logs, overlays, toasts

import { clamp, fmtSigned, pad2 } from './utils.js';
import { RULES } from './motion-core.js';

const $ = (id) => document.getElementById(id);

const cache = new WeakMap();
function setText(el, text) {
  if (!el) return;
  const prev = cache.get(el);
  if (prev === text) return;
  cache.set(el, text);
  el.textContent = text;
}

const ARROWS = {
  CENTER: '◎', LEFT: '←', RIGHT: '→', UP: '↑', DOWN: '↓',
  'UP-LEFT': '↖', 'UP-RIGHT': '↗', 'DOWN-LEFT': '↙', 'DOWN-RIGHT': '↘',
};

export const UI = {
  els: {},
  onRuleSelect: null,
  onRetry: null,
  _toastTimer: 0,

  init() {
    const ids = [
      'sourceChip', 'sourceChipText', 'clockChip', 'fpsChip', 'bootBanner', 'toast',
      'tabFace', 'tabMotion', 'panelFace', 'panelMotion',
      'btnDemo', 'btnCamera', 'btnCameraText', 'btnFlip', 'btnFlipText', 'btnNight', 'btnSnap', 'btnRec', 'btnRecText', 'btnLog',
      'fileInput', 'videoControls', 'btnPlay', 'playIconPath', 'seek', 'videoTime', 'speedGroup', 'sourceNote',
      'faceStage', 'motionStage',
      'faceOverlay', 'faceNoSubject', 'motionOverlay',
      'faceFeedLabel', 'faceTimeLabel', 'motionFeedLabel', 'motionTimeLabel', 'motionAlgoLabel',
      'recIndFace', 'recTimeFace', 'recIndMotion', 'recTimeMotion',
      'gazeDir', 'gazeArrow', 'gazeBarH', 'gazeBarV', 'gazeH', 'gazeV', 'gazeSustain', 'gazeAlertPill', 'cardGaze',
      'poseBarPitch', 'poseBarYaw', 'poseBarRoll', 'posePitch', 'poseYaw', 'poseRoll',
      'lipDelta', 'lipOpenVal', 'lipOpenBar', 'lipStretchVal', 'lipStretchBar', 'lipState',
      'blinkRate', 'blinkCount', 'blinkValue', 'blinkBar', 'blinkState', 'blinkNote',
      'gaugeArc', 'tensionScore', 'tensionStatus', 'tensionSub',
      'compGaze', 'compGazeVal', 'compBlink', 'compBlinkVal', 'compLip', 'compLipVal', 'compPose', 'compPoseVal',
      'faceLog', 'faceLogCount', 'faceCsvBtn', 'motionLog', 'motionLogCount', 'motionCsvBtn',
      'ruleGrid', 'ruleLabelA', 'ruleLabelB', 'radarRuleLabel',
      'mActive', 'splitP', 'splitA', 'cntPurple', 'cntAmber', 'lblPurple', 'lblAmber', 'mAvgSpeed', 'mMaxSpeed',
      'roster',
    ];
    for (const id of ids) this.els[id] = $(id);
    this._buildRules();
  },

  // ── mode tabs ──
  setActiveTab(mode) {
    const isFace = mode === 'face';
    this.els.tabFace.classList.toggle('active', isFace);
    this.els.tabMotion.classList.toggle('active', !isFace);
    this.els.tabFace.setAttribute('aria-selected', String(isFace));
    this.els.tabMotion.setAttribute('aria-selected', String(!isFace));
    this.els.panelFace.classList.toggle('active', isFace);
    this.els.panelMotion.classList.toggle('active', !isFace);
  },

  // ── rules ──
  _buildRules() {
    const grid = this.els.ruleGrid;
    grid.innerHTML = '';
    RULES.forEach((r, i) => {
      const b = document.createElement('button');
      b.className = 'rule-btn' + (i === 0 ? ' active' : '');
      b.type = 'button';
      b.dataset.rule = String(i);
      b.innerHTML = `<span class="rn"><span class="ridx">R${i + 1}</span>${r.name}</span>
        <span class="rpair"><span class="rp"><i></i>${r.a.ko}</span><span class="ra"><i></i>${r.b.ko}</span></span>`;
      b.addEventListener('click', () => {
        if (this.onRuleSelect) this.onRuleSelect(i);
      });
      grid.appendChild(b);
    });
  },

  setActiveRule(i) {
    const rule = RULES[i];
    [...this.els.ruleGrid.children].forEach((b) => b.classList.toggle('active', Number(b.dataset.rule) === i));
    setText(this.els.ruleLabelA, rule.a.ko);
    setText(this.els.ruleLabelB, rule.b.ko);
    setText(this.els.lblPurple, rule.a.ko);
    setText(this.els.lblAmber, rule.b.ko);
    setText(this.els.radarRuleLabel, `RULE · ${rule.name}`);
  },

  // ── top bar ──
  setClock(elapsedTex, fps) {
    setText(this.els.clockChip, elapsedTex);
    setText(this.els.fpsChip, `${Math.round(fps)} FPS`);
    setText(this.els.faceTimeLabel, elapsedTex);
    setText(this.els.motionTimeLabel, elapsedTex);
  },

  setSourceChip(text, kind = 'cyan') {
    setText(this.els.sourceChipText, text);
    const dot = this.els.sourceChip.querySelector('.ldot');
    if (dot) dot.className = 'ldot ' + kind + (kind === 'crimson' ? ' pulse' : '');
  },

  setFeedLabels(mode, feedText, algoText) {
    if (mode === 'face') {
      if (feedText) setText(this.els.faceFeedLabel, feedText);
    } else {
      if (feedText) setText(this.els.motionFeedLabel, feedText);
      if (algoText) setText(this.els.motionAlgoLabel, algoText);
    }
  },

  setSourceNote(text) {
    setText(this.els.sourceNote, text);
  },

  // ── overlays ──
  setOverlay(mode, state, { title = '', sub = '', tag = '' } = {}) {
    const el = mode === 'face' ? this.els.faceOverlay : this.els.motionOverlay;
    if (!el) return;
    if (state === 'hidden') {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.hidden = false;
    el.className = 'stage-overlay' + (state === 'error' ? ' error' : '');
    if (state === 'loading' || state === 'waiting') {
      el.innerHTML = `<div class="spinner"></div>
        <div class="ov-tag">${tag || (state === 'loading' ? 'MODEL INITIALIZING' : 'SOURCE STANDBY')}</div>
        <div class="ov-title">${title}</div>
        <div class="ov-sub">${sub}</div>`;
    } else if (state === 'error') {
      el.innerHTML = `<div class="ov-tag">${tag || 'MODEL LOAD FAILED'}</div>
        <div class="ov-title">${title}</div>
        <div class="ov-sub">${sub}</div>
        <button class="ov-retry" type="button" id="ovRetryBtn">다시 시도</button>`;
      const btn = el.querySelector('#ovRetryBtn');
      if (btn) btn.addEventListener('click', () => { if (this.onRetry) this.onRetry(mode); });
    }
  },

  setNoSubject(show) {
    if (this.els.faceNoSubject) this.els.faceNoSubject.hidden = !show;
  },

  // ── toast / banner ──
  toast(msg, ms = 2600, err = false) {
    const el = this.els.toast;
    if (!el) return;
    el.textContent = msg;
    el.className = 'toast' + (err ? ' err' : '');
    el.hidden = false;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  },

  banner(msg) {
    const el = this.els.bootBanner;
    if (!el) return;
    if (!msg) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.textContent = msg;
  },

  // ── recording indicators ──
  setRecUI(on, secs = 0) {
    const txt = `${pad2(Math.floor(secs / 60))}:${pad2(Math.floor(secs % 60))}`;
    for (const id of ['recIndFace', 'recIndMotion']) {
      const el = this.els[id];
      if (el) el.classList.toggle('on', on);
    }
    setText(this.els.recTimeFace, txt);
    setText(this.els.recTimeMotion, txt);
    this.els.btnRec.classList.toggle('rec-on', on);
    setText(this.els.btnRecText, on ? `녹화 중지 ${txt}` : '녹화');
  },

  // ── helpers ──
  _bipolar(bar, v, range) {
    if (!bar) return;
    const n = clamp(v / range, -1, 1);
    if (n >= 0) {
      bar.style.left = '50%';
      bar.style.width = `${n * 50}%`;
    } else {
      bar.style.left = `${50 + n * 50}%`;
      bar.style.width = `${-n * 50}%`;
    }
  },
  _meter(bar, frac) {
    if (!bar) return;
    bar.style.width = `${clamp(frac, 0, 1) * 100}%`;
  },

  // ── FACE HUD telemetry ──
  updateFace(m) {
    const e = this.els;
    const g = m.gaze;
    const alert = !!g.alert;
    const warm = g.sustained > 0.12;
    const has = !!m.hasData;

    // GAZE
    setText(e.gazeDir, has ? g.dir : '—');
    e.gazeDir.className = 'big ' + (alert ? 'c-crimson' : warm ? 'c-amber' : 'c-cyan');
    setText(e.gazeArrow, has ? ARROWS[g.dir] || '◎' : '◎');
    e.gazeArrow.className = 'dir-arrow' + (alert ? ' alert' : warm ? ' warn' : '');
    setText(e.gazeH, has ? fmtSigned(g.h, 2) : '—');
    setText(e.gazeV, has ? fmtSigned(g.v, 2) : '—');
    this._bipolar(e.gazeBarH, g.h, 1.2);
    this._bipolar(e.gazeBarV, g.v, 1.2);
    for (const b of [e.gazeBarH, e.gazeBarV]) {
      b.className = alert ? 'crimson' : warm ? 'amber' : '';
    }
    setText(e.gazeSustain, has ? `${g.sustained.toFixed(1)}s` : '0.0s');
    e.gazeAlertPill.classList.toggle('off', !alert);
    setText(e.gazeAlertPill, `SIDEWAYS ${g.sustained.toFixed(1)}s`);

    // HEAD POSE
    const p = m.pose;
    setText(e.posePitch, `${fmtSigned(p.pitch, 1)}°`);
    setText(e.poseYaw, `${fmtSigned(p.yaw, 1)}°`);
    setText(e.poseRoll, `${fmtSigned(p.roll, 1)}°`);
    this._bipolar(e.poseBarPitch, p.pitch, 35);
    this._bipolar(e.poseBarYaw, p.yaw, 40);
    this._bipolar(e.poseBarRoll, p.roll, 30);
    e.poseBarYaw.className = Math.abs(p.yaw) > 15 ? 'amber' : '';

    // LIP
    const lp = m.lips;
    setText(e.lipDelta, has ? (lp.delta ?? 0).toFixed(1) : '0.0');
    setText(e.lipOpenVal, (lp.open ?? 0).toFixed(2));
    setText(e.lipStretchVal, (lp.stretch ?? 0).toFixed(2));
    this._meter(e.lipOpenBar, lp.open ?? 0);
    this._meter(e.lipStretchBar, (lp.stretch ?? 0) * 2);
    setText(e.lipState, lp.active ? 'MOVING' : 'IDLE');
    e.lipState.className = 'pill' + (lp.active ? ' amber' : '');

    // BLINK
    const bl = m.blink;
    setText(e.blinkRate, String(has ? bl.rate : 0));
    setText(e.blinkCount, String(bl.count || 0));
    setText(e.blinkValue, (bl.value ?? 0).toFixed(2));
    this._meter(e.blinkBar, bl.value ?? 0);
    const blinking = (bl.value ?? 0) > 0.5;
    setText(e.blinkState, blinking ? 'BLINK' : 'OPEN');
    e.blinkState.className = 'pill' + (blinking ? ' amber' : ' ok');

    // TENSION
    const tn = m.tension;
    const score = has ? tn.score : 0;
    setText(e.tensionScore, String(Math.round(score)));
    const arcLen = 245.04;
    e.gaugeArc.style.strokeDasharray = `${((clamp(score, 0, 100) / 100) * arcLen).toFixed(1)} ${arcLen}`;
    setText(e.tensionStatus, tn.status);
    e.tensionStatus.className = 'status-chip s-' + tn.statusKey;
    setText(e.tensionSub, tn.statusKey === 'nodata' ? 'SIGNAL FUSION · WAITING' : 'SIGNAL FUSION · BEHAVIORAL');
    const comp = tn.comp || { gaze: 0, blink: 0, lip: 0, pose: 0 };
    this._meter(e.compGaze, comp.gaze / 38);
    this._meter(e.compBlink, comp.blink / 14);
    this._meter(e.compLip, comp.lip / 26);
    this._meter(e.compPose, comp.pose / 16);
    setText(e.compGazeVal, String(Math.round(comp.gaze)));
    setText(e.compBlinkVal, String(Math.round(comp.blink)));
    setText(e.compLipVal, String(Math.round(comp.lip)));
    setText(e.compPoseVal, String(Math.round(comp.pose)));
  },

  // ── MOTION HUD telemetry ──
  updateMotion(m) {
    const e = this.els;
    const n = m.targets.length;
    setText(e.mActive, pad2(n));
    const total = Math.max(1, m.counts.purple + m.counts.amber);
    e.splitP.style.width = `${(m.counts.purple / total) * 100}%`;
    e.splitA.style.width = `${(m.counts.amber / total) * 100}%`;
    setText(e.cntPurple, String(m.counts.purple));
    setText(e.cntAmber, String(m.counts.amber));
    setText(e.mAvgSpeed, m.avgSpeed.toFixed(2));
    setText(e.mMaxSpeed, m.maxSpeed.toFixed(2));

    // roster
    const rows = [...m.targets].sort((a, b) => a.distance - b.distance);
    let html = `<div class="rost-head"><span>ID</span><span class="rkind">KIND</span><span>DIST</span><span>SPEED</span><span>STATE</span><span>CLASS</span></div>`;
    if (!rows.length) {
      html += `<div class="log-empty">타겟 대기 중…</div>`;
    } else {
      for (const t of rows) {
        const state = t.stopped
          ? `STOP ${(t.stopDur || 0).toFixed(1)}s`
          : t.near
            ? 'NEAR'
            : t.vz < -0.12 ? '→ CAM' : t.vz > 0.12 ? 'CAM →' : '—';
        html += `<div class="rost-row cls${t.cls}">
          <span class="rid">${t.id}</span>
          <span class="rkind">${t.kindLabel || 'PERSON'}</span>
          <span>${t.distance.toFixed(1)}m</span>
          <span>${t.speed.toFixed(1)}m/s</span>
          <span class="rst">${state}</span>
          <span class="rcls">${t.clsLabel || ''}</span>
        </div>`;
      }
    }
    if (this._rosterHtml !== html) {
      this._rosterHtml = html;
      e.roster.innerHTML = html;
    }
  },

  // ── logs ──
  clearLog(mode) {
    const list = mode === 'face' ? this.els.faceLog : this.els.motionLog;
    const cnt = mode === 'face' ? this.els.faceLogCount : this.els.motionLogCount;
    if (list) list.innerHTML = `<div class="log-empty">${mode === 'face'
      ? '이벤트 대기 중 — 측면 시선 지속, 빠른 깜빡임, 고강도 입술 움직임, 고개 회전, 긴장도 상승이 감지되면 타임스탬프와 함께 기록됩니다.'
      : '이벤트 대기 중 — 타겟 진입/이탈, 정지 감지, 인접 클러스터, 규칙 전환이 기록됩니다.'}</div>`;
    setText(cnt, '0 EVENTS');
    this._lastLogCount = this._lastLogCount || {};
    this._lastLogCount[mode] = 0;
  },

  addLog(mode, ev, wallTime, totalCount) {
    const list = mode === 'face' ? this.els.faceLog : this.els.motionLog;
    const cnt = mode === 'face' ? this.els.faceLogCount : this.els.motionLogCount;
    if (!list) return;
    const empty = list.querySelector('.log-empty');
    if (empty) empty.remove();
    const item = document.createElement('div');
    item.className = 'log-item';
    const tag = (ev.kind || 'EVT').toUpperCase();
    item.innerHTML = `<span class="lt">${wallTime}</span><span class="ltag k-${tag.toLowerCase()}">${tag}</span><span class="lmsg">${ev.text}</span>`;
    list.insertBefore(item, list.firstChild);
    while (list.children.length > 60) list.removeChild(list.lastChild);
    setText(cnt, `${totalCount} EVENTS`);
  },
};
