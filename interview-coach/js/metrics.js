// Measurement layer: turns a raw session (telemetry samples + transcript) into
// descriptive statistics and timestamped highlight events.
// Scoring formulas live in scoring.js — this file only measures.

import { analyzeTranscript, countSyllables } from './text.js';
import { LOW_CONF, RATE_MIN, RATE_MAX, SAMPLE_DT, CUSTOM_TARGET_SEC, QUESTIONS } from './config.js';
import { clamp, clamp01, mean, std, weightedMean } from './utils.js';

export function runsWhere(samples, pred, dt, minDur = 0) {
  const runs = [];
  let start = -1;
  for (let i = 0; i < samples.length; i++) {
    const ok = !!pred(samples[i]);
    if (ok && start < 0) start = i;
    const last = i === samples.length - 1;
    if ((!ok || last) && start >= 0) {
      const end = ok && last ? i : i - 1;
      const t0 = samples[start].t;
      const t1 = samples[end].t + dt;
      const dur = Math.max(0, t1 - t0);
      if (dur >= minDur - 1e-6) runs.push({ t0, t1, dur, i0: start, i1: end });
      start = -1;
    }
  }
  return runs;
}

export function targetSecondsFor(questionId) {
  const q = QUESTIONS.find((x) => x.id === questionId);
  return q ? q.targetSec : CUSTOM_TARGET_SEC;
}

export function rateFitOf(rate) {
  if (rate == null || !isFinite(rate)) return null;
  if (rate >= RATE_MIN && rate <= RATE_MAX) return 1;
  const dist = rate < RATE_MIN ? RATE_MIN - rate : rate - RATE_MAX;
  return clamp01(1 - dist / 90);
}

export function lengthFitOf(durationSec, targetSec) {
  if (!targetSec || targetSec <= 0) return null;
  const ratio = durationSec / targetSec;
  if (ratio >= 0.8 && ratio <= 1.15) return 1;
  if (ratio > 1.15) return clamp01(1 - (ratio - 1.15) / 0.5);
  return clamp01(1 - (0.8 - ratio) / 0.4);
}

function blinkScoreOf(rate, durationSec) {
  if (durationSec < 12) return 0.85; // too short to judge
  if (rate >= 8 && rate <= 24) return 1;
  const dist = rate < 8 ? 8 - rate : rate - 24;
  return clamp01(1 - dist / 20);
}

export function summarizeSession(session) {
  const samples = (session.samples || []).slice().sort((a, b) => a.t - b.t);
  const dt = session.sampleDt || SAMPLE_DT;
  const lastT = samples.length ? samples[samples.length - 1].t + dt : 0;
  const durationSec = Math.max(0.1, Number.isFinite(session.durationSec) && session.durationSec > 0 ? session.durationSec : lastT);
  const targetSec = session.targetSec || targetSecondsFor(session.questionId);

  // ─────────────── FACE / VISUAL ───────────────
  const fs = samples.filter((s) => s.hasFace === true);
  const face = {
    available: fs.length >= 4,
    frameCount: fs.length,
    coverage: samples.length ? fs.length / samples.length : 0,
    gazeOnRatio: null,
    gazeDevMean: null,
    gazeOffSec: 0,
    driftEpisodes: [],
    yawStd: null,
    pitchStd: null,
    rollStd: null,
    headStability: null,
    blinkCount: 0,
    blinkPerMin: null,
    blinkScore: null,
    lipMean: null,
  };
  if (face.available) {
    face.gazeOnRatio = mean(fs.map((s) => (s.gazeOn ? 1 : 0)));
    face.gazeDevMean = mean(fs.map((s) => (Number.isFinite(s.gazeDev) ? s.gazeDev : 0)));
    face.driftEpisodes = runsWhere(fs, (s) => s.gazeOn === false, dt, 0.6).map((r) => ({ t0: r.t0, t1: r.t1, dur: r.dur }));
    face.gazeOffSec = face.driftEpisodes.reduce((a, b) => a + b.dur, 0);
    face.yawStd = std(fs.map((s) => s.yaw || 0));
    face.pitchStd = std(fs.map((s) => s.pitch || 0));
    face.rollStd = std(fs.map((s) => s.roll || 0));
    face.headStability = clamp01(1 - (face.yawStd / 24 + face.pitchStd / 20 + face.rollStd / 14) / 3);
    let maxBlink = 0;
    for (const s of fs) if ((s.blinkCount || 0) > maxBlink) maxBlink = s.blinkCount || 0;
    face.blinkCount = maxBlink;
    face.blinkPerMin = durationSec > 0 ? face.blinkCount / (durationSec / 60) : null;
    face.blinkScore = blinkScoreOf(face.blinkPerMin || 0, durationSec);
    face.lipMean = mean(fs.map((s) => (Number.isFinite(s.lip) ? s.lip : 0)));
  }

  // ─────────────── AUDIO ───────────────
  const aud = samples.filter((s) => typeof s.db === 'number' && isFinite(s.db));
  const maxDb = aud.length ? Math.max.apply(null, aud.map((s) => s.db)) : -999;
  const audio = {
    available: aud.length >= 4 && maxDb > -75,
    voicedRatio: null,
    speakingSec: null,
    dbMean: null,
    dbStd: null,
    volumeScore: null,
    tremorRatio: null,
    tremorEpisodes: [],
    pitchCv: null,
    pauses: [],
    longPauseCount: null,
    pauseRatio: null,
    longestRunSec: null,
  };
  if (audio.available) {
    const voiced = aud.filter((s) => s.voiced === true);
    audio.voicedRatio = voiced.length / aud.length;
    audio.speakingSec = voiced.length * dt;
    const voicedDbs = voiced.map((s) => s.db);
    audio.dbMean = voicedDbs.length ? mean(voicedDbs) : mean(aud.map((s) => s.db));
    audio.dbStd = std(voicedDbs);
    // loudness adequacy: too quiet (< -34 dBFS) or hot/clipping (> -6 dBFS) both lose points
    let vol = 1;
    if (audio.dbMean < -34) vol -= clamp01((-34 - audio.dbMean) / 18) * 0.8;
    if (audio.dbMean > -6) vol -= clamp01((audio.dbMean + 6) / 6) * 0.5;
    vol -= clamp01((audio.dbStd - 3.5) / 6) * 0.5;
    audio.volumeScore = clamp01(vol);

    audio.tremorRatio = voiced.length ? mean(voiced.map((s) => (Number.isFinite(s.tremor) ? s.tremor : 0))) : 0;
    audio.tremorEpisodes = runsWhere(aud, (s) => (Number.isFinite(s.tremor) && s.tremor >= 0.55), dt, 0.5)
      .map((r) => ({ t0: r.t0, t1: r.t1, dur: r.dur }));
    const pitches = voiced.map((s) => s.pitchHz).filter((p) => Number.isFinite(p) && p > 40 && p < 500);
    if (pitches.length >= 8) {
      const pm = mean(pitches);
      audio.pitchCv = pm > 0 ? std(pitches) / pm : null;
    }

    // pauses: silence runs after speech has started, ignoring trailing silence at the end
    const firstVoiced = aud.find((s) => s.voiced === true);
    const firstVoicedT = firstVoiced ? firstVoiced.t : 0;
    const silenceRuns = runsWhere(aud, (s) => s.voiced !== true, dt, 0.0);
    const pauseRuns = silenceRuns.filter((r) => {
      if (r.t0 < firstVoicedT) return false;
      if (r.t1 >= durationSec - dt * 1.5) return false; // trailing silence after finishing
      return r.dur >= 1.0;
    });
    audio.pauses = pauseRuns.map((r) => ({ t0: r.t0, t1: r.t1, dur: r.dur }));
    audio.longPauseCount = audio.pauses.filter((p) => p.dur >= 1.5).length;
    const pauseSec = audio.pauses.reduce((a, b) => a + b.dur, 0);
    audio.pauseRatio = durationSec > 0 ? pauseSec / durationSec : null;
    const voicedRuns = runsWhere(aud, (s) => s.voiced === true, dt, 0.0);
    audio.longestRunSec = voicedRuns.length ? Math.max.apply(null, voicedRuns.map((r) => r.dur)) : 0;
  }

  // ─────────────── TEXT / SPEECH ───────────────
  const transcript = (session.transcript || []).filter((s) => s && s.text && s.text.trim());
  const text = analyzeTranscript(transcript);
  const segSpan = transcript.reduce((a, s) => a + Math.max(0, (s.t1 || 0) - (s.t0 || 0)), 0);
  let speakingSec = null;
  if (audio.available && audio.speakingSec > 0.4) speakingSec = audio.speakingSec;
  else if (segSpan > 0.2) speakingSec = segSpan;
  let rate = null;
  if (text.hasText && speakingSec && speakingSec > 0.2) {
    rate = (text.syllableCount / speakingSec) * 60;
  }
  const speech = {
    hasTranscript: text.hasText,
    syllableCount: text.syllableCount,
    wordCount: text.wordCount,
    speakingSec,
    rate,
    rateFit: rateFitOf(rate),
    lengthFit: lengthFitOf(durationSec, targetSec),
  };

  const stats = {
    durationSec,
    targetSec,
    sampleCount: samples.length,
    face,
    audio,
    text,
    speech,
    events: [],
  };

  // ─────────────── HIGHLIGHT EVENTS ───────────────
  const events = [];
  if (face.available) {
    for (const ep of face.driftEpisodes) {
      events.push({
        t: ep.t0, end: ep.t1, type: 'gaze', label: '시선 이탈',
        detail: `${ep.dur.toFixed(1)}초`, severity: ep.dur >= 2 ? 'bad' : 'warn',
      });
    }
  }
  if (audio.available) {
    for (const ep of audio.tremorEpisodes) {
      events.push({
        t: ep.t0, end: ep.t1, type: 'tremor', label: '목소리 떨림 의심',
        detail: `${ep.dur.toFixed(1)}초`, severity: 'warn',
      });
    }
    for (const p of audio.pauses) {
      if (p.dur < 1.5) continue;
      events.push({
        t: p.t0, end: p.t1, type: 'pause', label: '긴 침묵',
        detail: `${p.dur.toFixed(1)}초`, severity: p.dur >= 2.4 ? 'bad' : 'warn',
      });
    }
  }
  if (text.hasText) {
    // filler bursts: >= 3 fillers within an 8 s window
    const ft = text.wordTimings.filter((w) => w.filler);
    let i = 0;
    while (i < ft.length) {
      let j = i;
      while (j + 1 < ft.length && ft[j + 1].t - ft[i].t <= 8) j++;
      const count = j - i + 1;
      if (count >= 3) {
        const span = Math.max(0.5, ft[j].t - ft[i].t);
        const words = ft.slice(i, j + 1).map((w) => w.text).join('·');
        events.push({
          t: Math.max(0, ft[i].t - 0.3), end: ft[j].t + 0.3, type: 'filler', label: '추임새 연발',
          detail: `${count}회 (${words})`, severity: count >= 4 ? 'bad' : 'warn', span,
        });
        i = j + 1;
      } else {
        i++;
      }
    }
    // low-confidence pronunciation / recognition segments
    for (const seg of text.lowConfSegments) {
      const snippet = seg.text.length > 18 ? `${seg.text.slice(0, 18)}…` : seg.text;
      events.push({
        t: seg.t0, end: seg.t1 || seg.t0 + 1, type: 'clarity', label: '발음 인식 저하',
        detail: `인식 ${Math.round(seg.confidence * 100)}% · “${snippet}”`, severity: 'warn',
      });
    }
  }
  events.sort((a, b) => a.t - b.t);
  stats.events = events;
  return stats;
}

// convenience for the report: one-line measured evidence per sub-score
export function subEvidence(key, stats) {
  const f = stats.face;
  const a = stats.audio;
  const t = stats.text;
  const sp = stats.speech;
  const perMin = (n, d) => (d > 0 ? n / (d / 60) : 0);
  switch (key) {
    case 'gaze': {
      if (!f.available) return '얼굴이 감지되지 않아 시각 항목은 계산하지 않았습니다.';
      return `정면 유지 ${Math.round(f.gazeOnRatio * 100)}% · 이탈 ${f.driftEpisodes.length}회(총 ${f.gazeOffSec.toFixed(1)}초) · 고개 안정도 ${Math.round(f.headStability * 100)} · 분당 깜빡임 ${f.blinkPerMin != null ? f.blinkPerMin.toFixed(1) : '—'}회`;
    }
    case 'clarity': {
      if (!t.hasText) return '음성 인식 텍스트가 없어 발음 항목은 계산하지 않았습니다.';
      const confPart = t.confidenceAvailable
        ? `평균 인식 신뢰도 ${Math.round(t.meanConfidence * 100)}%`
        : '신뢰도 미제공(브라우저) → 주변 지표로 근사';
      const lowPart = t.confidenceAvailable ? ` · 저신뢰 구간 ${t.lowConfSegments.length}개(${Math.round(t.lowConfShare * 100)}%)` : '';
      const ratePart = sp.rate != null ? ` · ${Math.round(sp.rate)}음절/분` : '';
      return confPart + lowPart + ratePart;
    }
    case 'pace': {
      const parts = [];
      if (sp.rate != null) parts.push(`${Math.round(sp.rate)}음절/분 (권장 ${RATE_MIN}–${RATE_MAX})`);
      if (a.available) {
        parts.push(`긴 침묵 ${a.longPauseCount}회`);
        parts.push(`침묵 비율 ${Math.round((a.pauseRatio || 0) * 100)}%`);
        parts.push(`최장 연속 발화 ${a.longestRunSec.toFixed(1)}초`);
      }
      return parts.length ? parts.join(' · ') : '말하기 속도를 계산할 데이터가 부족합니다.';
    }
    case 'voice': {
      if (!a.available) return '음성 데이터가 없어 목소리 항목은 계산하지 않았습니다.';
      return `떨림 의심 ${Math.round(a.tremorRatio * 100)}% · 떨림 구간 ${a.tremorEpisodes.length}회 · 음량 안정도 ${Math.round((a.volumeScore || 0) * 100)} · 음높이 변동 ${a.pitchCv != null ? Math.round(a.pitchCv * 100) + '%' : '—'}`;
    }
    case 'structure': {
      if (!t.hasText) return '음성 인식 텍스트가 없어 답변 구조는 계산하지 않았습니다.';
      const st = t.structure;
      const repPart = st.maxFreq >= 2 && st.topWord ? ` · 반복어 최다 ‘${st.topWord}’ ${st.maxFreq}회` : '';
      return `결론 선배치 ${st.conclusionFirst ? '✓' : '–'} · 숫자·성과 표현 ${st.numberCount}개 · 구조 신호 ${st.starHitCount}/${st.starTotal} · 분량 ${Math.round(stats.durationSec)}초/${stats.targetSec}초 목표${repPart}`;
    }
    case 'fillers': {
      if (!t.hasText) return '음성 인식 텍스트가 없어 추임새 항목은 계산하지 않았습니다.';
      const clusters = stats.events.filter((e) => e.type === 'filler').length;
      return `추임새 ${t.fillers.total}회(분당 ${perMin(t.fillers.total, stats.durationSec).toFixed(1)}회) · 추정 표현 ${t.hedges.total}회 · 연발 구간 ${clusters}회`;
    }
    default:
      return '';
  }
}

export { countSyllables, LOW_CONF };
