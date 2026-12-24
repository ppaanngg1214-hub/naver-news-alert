// Scoring & coaching layer.
// Six sub-scores (0–100) -> three interviewer personas -> grades, comments,
// rule-based coaching bullets, PREP rewrite draft and a copy-ready AI prompt.

import {
  COLORS, clamp, clamp01, fmtMMSS, pct, one } from './utils.js';
import {
  RATE_MIN, RATE_MAX, CONCLUSION_MARKERS, STRUCTURE_MARKERS,
} from './config.js';
import {
  splitSentences, stripFillers, extractFillers, findNumbers,
} from './text.js';
import { summarizeSession, subEvidence } from './metrics.js';

export const SUB_ORDER = ['gaze', 'clarity', 'pace', 'voice', 'structure', 'fillers'];

export const SUB_META = {
  gaze: { name: '시선·표정', en: 'GAZE & POISE', color: COLORS.cyan, desc: '시선 정면 유지율, 고개 안정도, 깜빡임 리듬' },
  clarity: { name: '발음·인식률', en: 'ARTICULATION', color: COLORS.teal, desc: 'STT 인식 명확도, 저신뢰 구간, 적정 속도' },
  pace: { name: '속도·호흡', en: 'PACE & BREATH', color: COLORS.amber, desc: '음절/분 속도, 긴 침묵과 침묵 비율, 연속 발화' },
  voice: { name: '목소리 안정', en: 'VOICE STABILITY', color: COLORS.purple, desc: '떨림 의심 구간, 음량 안정도, 음높이 변동' },
  structure: { name: '답변 구조', en: 'ANSWER STRUCTURE', color: COLORS.emerald, desc: '두괄식 결론, 숫자·성과, STAR 신호, 분량, 반복어' },
  fillers: { name: '추임새·어조', en: 'FILLERS & TONE', color: COLORS.rose, desc: '추임새 빈도, 추정 표현, 연발 구간' },
};

export const PERSONA_ORDER = ['ai', 'hm', 'exec'];

export const PERSONA_META = {
  ai: {
    name: 'AI 화상 면접관', en: 'AI INTERVIEWER', color: COLORS.cyan,
    weights: { gaze: 0.34, clarity: 0.30, fillers: 0.20, pace: 0.16 },
    desc: '시선 정면 유지율 · 발음/STT 인식 명확도 · 군더더기/침묵 비율 · 적정 말하기 속도',
  },
  hm: {
    name: '실무자 면접관', en: 'HIRING MANAGER', color: COLORS.emerald,
    weights: { structure: 0.50, fillers: 0.22, clarity: 0.16, pace: 0.12 },
    desc: '답변 구조/두괄식 신호 · 답변 분량 적정성 · 반복어 최소화 · 전달 명확도',
  },
  exec: {
    name: '경영진 면접관', en: 'EXECUTIVE', color: COLORS.purple,
    weights: { voice: 0.32, gaze: 0.24, fillers: 0.24, structure: 0.20 },
    desc: '목소리 안정도(떨림 최소) · 비언어 침착도 · 확신 어조 · 핵심 집중도',
  },
};

export function gradeOf(score) {
  if (score == null || isNaN(score)) return '—';
  if (score >= 90) return 'S';
  if (score >= 85) return 'A+';
  if (score >= 80) return 'A';
  if (score >= 75) return 'B+';
  if (score >= 70) return 'B';
  if (score >= 65) return 'C+';
  if (score >= 60) return 'C';
  if (score >= 50) return 'D';
  return 'F';
}

export function gradeColor(score) {
  if (score == null) return '#64748b';
  if (score >= 85) return COLORS.emerald;
  if (score >= 75) return COLORS.cyan;
  if (score >= 60) return COLORS.amber;
  return COLORS.crimson;
}

function perMinOf(n, durationSec) {
  return durationSec > 0 ? n / (durationSec / 60) : 0;
}

// ─────────────── SUB-SCORES ───────────────
function scoreGaze(stats) {
  const f = stats.face;
  if (!f.available) return { score: null };
  const eyeContact = 0.75 * f.gazeOnRatio + 0.25 * f.headStability;
  let raw = 100 * (0.80 * eyeContact + 0.10 * f.blinkScore + 0.10 * (1 - clamp01(f.gazeDevMean / 0.9)));
  raw -= 3 * Math.min(f.driftEpisodes.length, 4);
  return { score: clamp(raw, 0, 100) };
}

function scoreClarity(stats) {
  const t = stats.text;
  const sp = stats.speech;
  if (!t.hasText) return { score: null, estimated: false };
  let confScore;
  let estimated = false;
  if (t.confidenceAvailable) {
    confScore = clamp01((t.meanConfidence - 0.55) / 0.40) * 100;
  } else {
    estimated = true;
    const fpm = perMinOf(t.fillers.total, stats.durationSec);
    confScore = 84 - Math.min(16, Math.max(0, fpm - 2) * 2.0);
  }
  let raw = sp.rateFit != null ? 0.78 * confScore + 0.22 * sp.rateFit * 100 : confScore;
  if (t.confidenceAvailable) raw -= clamp(t.lowConfShare * 100 * 0.5, 0, 15);
  return { score: clamp(raw, 0, 100), estimated };
}

function scorePace(stats) {
  const sp = stats.speech;
  const a = stats.audio;
  const parts = [];
  if (sp.rateFit != null) parts.push({ w: 0.45, v: sp.rateFit });
  if (a.available) {
    const pr = a.pauseRatio || 0;
    let pauseFit = 1;
    if (a.longPauseCount > 3) pauseFit -= Math.min(0.45, (a.longPauseCount - 3) * 0.13);
    if (pr > 0.24) pauseFit -= clamp01((pr - 0.24) / 0.2) * 0.4;
    if (pr < 0.02 && stats.durationSec > 35) pauseFit -= 0.15;
    pauseFit = clamp01(pauseFit);
    let runFit = 1;
    if (a.longestRunSec > 16) runFit = clamp01(1 - (a.longestRunSec - 16) / 22);
    parts.push({ w: 0.35, v: pauseFit });
    parts.push({ w: 0.20, v: runFit });
  }
  if (!parts.length) return { score: null };
  let sw = 0;
  let sv = 0;
  for (const p of parts) { sw += p.w; sv += p.w * p.v; }
  return { score: clamp((sv / sw) * 100, 0, 100) };
}

function scoreVoice(stats) {
  const a = stats.audio;
  if (!a.available) return { score: null };
  const tremorScore = clamp01(1 - a.tremorRatio * 3.0);
  const volumeScore = a.volumeScore != null ? a.volumeScore : 0.8;
  const pitchScore = a.pitchCv != null ? clamp01(1 - Math.max(0, a.pitchCv - 0.10) / 0.30) : 0.8;
  let raw = 100 * (0.52 * tremorScore + 0.26 * volumeScore + 0.22 * pitchScore);
  raw -= 2.5 * Math.max(0, a.tremorEpisodes.length - 1);
  return { score: clamp(raw, 0, 100) };
}

function scoreStructure(stats) {
  const t = stats.text;
  if (!t.hasText || !t.structure) return { score: null };
  const st = t.structure;
  const conclusion = st.conclusionFirst ? 1 : 0.35;
  const evidence = clamp01(st.numberCount / 3);
  const star = clamp01(st.starHitCount / 5);
  const lengthFit = stats.speech.lengthFit != null ? stats.speech.lengthFit : 0.8;
  const repetition = st.maxFreq >= 4 ? clamp01(1 - (st.maxFreq - 3) * 0.14) : 1;
  const raw = 100 * (0.24 * conclusion + 0.20 * evidence + 0.24 * star + 0.18 * lengthFit + 0.14 * repetition);
  return { score: clamp(raw, 0, 100) };
}

function scoreFillers(stats) {
  const t = stats.text;
  if (!t.hasText) return { score: null };
  const fpm = perMinOf(t.fillers.total, stats.durationSec);
  const hpm = perMinOf(t.hedges.total, stats.durationSec);
  const fillerScore = clamp01(1 - Math.max(0, fpm - 1.5) / 9);
  const hedgeScore = clamp01(1 - hpm / 5);
  const clusters = stats.events.filter((e) => e.type === 'filler').length;
  let raw = 100 * (0.66 * fillerScore + 0.34 * hedgeScore) - 3 * Math.min(clusters, 4);
  return { score: clamp(raw, 0, 100) };
}

// ─────────────── PERSONAS ───────────────
function weightedPersona(sub, weights) {
  let sv = 0;
  let sw = 0;
  const parts = [];
  for (const key of Object.keys(weights)) {
    const v = sub[key];
    if (v == null) continue;
    sv += v * weights[key];
    sw += weights[key];
    parts.push({ key, weight: weights[key], score: v });
  }
  return { score: sw > 0 ? sv / sw : null, parts, coverage: sw };
}

function componentShort(key, stats) {
  const f = stats.face;
  const a = stats.audio;
  const t = stats.text;
  const sp = stats.speech;
  switch (key) {
    case 'gaze':
      return `정면 유지 ${pct(f.gazeOnRatio)}·이탈 ${f.driftEpisodes.length}회`;
    case 'clarity':
      if (!t.confidenceAvailable) return '인식 신뢰도 미제공 → 근사';
      return `인식 명확도 ${pct(t.meanConfidence)}·저신뢰 ${t.lowConfSegments.length}구간`;
    case 'pace':
      return `${sp.rate != null ? Math.round(sp.rate) : '—'}음절/분·긴 침묵 ${a.longPauseCount != null ? a.longPauseCount : '—'}회`;
    case 'voice':
      return `떨림 의심 ${pct(a.tremorRatio)}·떨림 구간 ${a.tremorEpisodes.length}회`;
    case 'structure': {
      const st = t.structure;
      return `결론 선배치 ${st.conclusionFirst ? '✓' : '–'}·숫자 ${st.numberCount}개·구조 신호 ${st.starHitCount}/${st.starTotal}`;
    }
    case 'fillers':
      return `추임새 ${t.fillers.total}회(분당 ${one(perMinOf(t.fillers.total, stats.durationSec))}회)·추정 표현 ${t.hedges.total}회`;
    default:
      return '';
  }
}

const PERSONA_LEAD = {
  ai: '화상 면접 관점: ',
  hm: '실무 관점: ',
  exec: '경영진 관점: ',
};

function personaComment(meta, key, res, stats, sub) {
  if (res.score == null) {
    const cov = Math.round((res.coverage || 0) * 100);
    return `측정된 항목이 적어 이 관점은 계산하지 않았습니다(가중치 확보 ${cov}% · 최소 50% 필요).`;
  }
  const sorted = res.parts.slice().sort((a, b) => b.score - a.score);
  const strong = sorted[0];
  const weak = sorted[sorted.length - 1];
  const strongLabel = SUB_META[strong.key].name;
  const weakLabel = SUB_META[weak.key].name;
  const lead = PERSONA_LEAD[key] || '';
  const hasWeak = sorted.length > 1 && weak.score < 78;
  if (hasWeak) {
    return `${lead}${strongLabel}(${Math.round(strong.score)}점)은 강점. 다만 ${weakLabel} ${Math.round(weak.score)}점 — ${componentShort(weak.key, stats)}가 발목을 잡습니다.`;
  }
  return `${lead}균형 잡힌 답변입니다. ${strongLabel} ${Math.round(strong.score)}점(${componentShort(strong.key, stats)})이 특히 좋았습니다.`;
}

export function computeScores(stats) {
  const sub = {
    gaze: scoreGaze(stats).score,
    clarity: scoreClarity(stats).score,
    pace: scorePace(stats).score,
    voice: scoreVoice(stats).score,
    structure: scoreStructure(stats).score,
    fillers: scoreFillers(stats).score,
  };
  const meta = {
    clarityEstimated: !!scoreClarity(stats).estimated,
  };

  const personas = {};
  for (const key of PERSONA_ORDER) {
    const pm = PERSONA_META[key];
    const res = weightedPersona(sub, pm.weights);
    // Require at least half of the persona's weight to be backed by real measurements,
    // otherwise the score would be a misleading extrapolation from one secondary signal.
    const scorable = res.coverage >= 0.5;
    const score = scorable ? res.score : null;
    personas[key] = {
      key,
      name: pm.name,
      en: pm.en,
      color: pm.color,
      desc: pm.desc,
      score,
      grade: gradeOf(score),
      parts: res.parts.map((p) => ({ ...p, label: SUB_META[p.key].name })),
      coverage: res.coverage,
      comment: personaComment(pm, key, { ...res, score }, stats, sub),
    };
  }
  const avail = PERSONA_ORDER.map((k) => personas[k].score).filter((v) => v != null);
  const overallScore = avail.length ? avail.reduce((a, b) => a + b, 0) / avail.length : null;

  return {
    sub,
    subGrade: Object.fromEntries(SUB_ORDER.map((k) => [k, gradeOf(sub[k])])),
    evidence: Object.fromEntries(SUB_ORDER.map((k) => [k, subEvidence(k, stats)])),
    personas,
    overall: { score: overallScore, grade: gradeOf(overallScore) },
    meta,
  };
}

// ─────────────── COACHING ───────────────
export function buildCoaching(stats, scores) {
  const f = stats.face;
  const a = stats.audio;
  const t = stats.text;
  const sp = stats.speech;
  const items = [];
  const push = (type, title, body, icon) => items.push({ type, title, body, icon });

  // fillers
  if (t.hasText) {
    const fpm = perMinOf(t.fillers.total, stats.durationSec);
    if (t.fillers.total > 0) {
      const top = t.fillers.counts.slice(0, 5).map((c) => `‘${c.word}’ ${c.count}회`).join(', ');
      push(fpm >= 5 ? 'bad' : fpm >= 2.5 ? 'warn' : 'tip',
        `추임새 ${t.fillers.total}회 (분당 ${fpm.toFixed(1)}회)`,
        `가장 잦은 표현: ${top}. 문장을 시작하기 전 ‘음/그’ 대신 1초 침묵을 넣으면 같은 내용도 훨씬 단단하게 들립니다. (권장: 분당 2회 이하)`);
    } else {
      push('good', '추임새 없음 — 깔끔한 전달', '‘음·어·그’ 같은 군더더기가 감지되지 않았습니다. 지금의 문장 시작 습관을 유지하세요.');
    }
  }

  // low confidence pronunciation
  if (t.hasText && t.confidenceAvailable) {
    if (t.lowConfSegments.length) {
      const seg = t.lowConfSegments[0];
      const snip = seg.text.length > 28 ? `${seg.text.slice(0, 28)}…` : seg.text;
      push('bad', `AI가 헷갈린 발음 ${t.lowConfSegments.length}구간 (평균 인식 ${pct(t.meanConfidence)})`,
        `“${snip}” 구간의 인식 신뢰도가 ${Math.round(seg.confidence * 100)}%로 떨어졌습니다. 핵심 용어와 숫자는 또박또박, 한 박자 쉬어 발음하고 문장 끝을 흐리지 마세요.`);
    } else {
      push('good', `발음 인식 명확도 ${pct(t.meanConfidence)} — 모든 구간 또렷`,
        '모든 문장이 78% 이상의 신뢰도로 인식됐습니다. 외래어·숫자를 말할 때 지금의 또렷함을 유지하세요.');
    }
  } else if (t.hasText) {
    push('tip', '이 브라우저는 단어 신뢰도를 제공하지 않음',
      `발음 점수는 문장 길이·추임새·속도로 근사했습니다. Chrome 계열 브라우저에서 다시 연습하면 구간별 인식 신뢰도까지 측정됩니다.`);
  }

  // voice tremor
  if (a.available) {
    if (a.tremorEpisodes.length) {
      const times = a.tremorEpisodes.slice(0, 3).map((e) => fmtMMSS(e.t0)).join(', ');
      push('warn', `목소리 떨림 의심 ${a.tremorEpisodes.length}회 (${times} 부근)`,
        `발화 중 음높이·음량 흔들림이 커진 구간이 ${Math.round(a.tremorRatio * 100)}% 측정됐습니다. 떨린 구간 바로 앞에서 짧게 숨을 들이쉬고 첫 단어를 평소보다 20% 천천히 시작해 보세요.`);
    } else {
      push('good', '목소리 안정 — 떨림 의심 구간 없음',
        `음높이 변동 ${a.pitchCv != null ? Math.round(a.pitchCv * 100) + '%' : '—'}, 음량 안정도 ${Math.round((a.volumeScore || 0) * 100)}로 흔들림이 크지 않았습니다.`);
    }
  }

  // pauses
  if (a.available) {
    const sec = a.pauses.reduce((x, y) => x + y.dur, 0);
    if ((a.longPauseCount || 0) >= 4) {
      push('warn', `1.5초 이상 긴 침묵 ${a.longPauseCount}회 (총 ${sec.toFixed(1)}초)`,
        `침묵 비율 ${Math.round((a.pauseRatio || 0) * 100)}%. 생각을 정리하는 침묵은 좋지만 2.4초를 넘으면 답변이 끊긴 느낌을 줍니다. 문단 사이는 1초, 첫 문장은 질문 후 0.5초 안에 시작해 보세요.`);
    } else if (a.longPauseCount === 0 && stats.durationSec > 25) {
      push('tip', `쉼표 없이 이어진 발화 (최장 ${a.longestRunSec.toFixed(1)}초)`,
        '문단이 바뀔 때마다 0.8~1.2초 호흡을 넣으면 듣는 사람이 핵심을 정리할 여유가 생깁니다.');
    } else {
      push('good', `침묵 비율 ${Math.round((a.pauseRatio || 0) * 100)}% — 안정적인 호흡`,
        `긴 침묵 ${a.longPauseCount}회로 과하지 않았고, 최장 연속 발화도 ${a.longestRunSec.toFixed(1)}초로 리듬이 괜찮았습니다.`);
    }
  }

  // gaze
  if (f.available) {
    if (f.gazeOnRatio < 0.85 || f.driftEpisodes.length >= 2) {
      const eps = f.driftEpisodes.slice(0, 4).map((e) => fmtMMSS(e.t0)).join(', ');
      push(f.gazeOnRatio < 0.72 ? 'bad' : 'warn',
        `시선 정면 유지율 ${pct(f.gazeOnRatio)} · 이탈 ${f.driftEpisodes.length}회 (총 ${f.gazeOffSec.toFixed(1)}초)`,
        `이탈 시점: ${eps || '—'}. 카메라 렌즈 바로 아래에 질문 메모를 두고, 생각할 때도 시선은 화면에 고정하세요. 시선 이탈을 줄이는 것만으로 AI 화상 면접관 점수가 크게 오릅니다.`);
    } else {
      push('good', `시선 정면 유지율 ${pct(f.gazeOnRatio)} — 카메라를 안정적으로 응시`,
        `이탈 ${f.driftEpisodes.length}회(총 ${f.gazeOffSec.toFixed(1)}초)로 적고, 고개 안정도는 ${Math.round(f.headStability * 100)}점입니다.`);
    }
    if (f.blinkPerMin != null && f.blinkPerMin > 26 && stats.durationSec >= 12) {
      push('tip', `분당 깜빡임 ${f.blinkPerMin.toFixed(1)}회 — 다소 많음`,
        '긴장하면 깜빡임이 늘어 보입니다. 질문을 들을 때와 문단 전환에서 의식적으로 눈을 한 번 감고 뜨며 호흡을 고르세요.');
    }
  }

  // pace
  if (sp.rate != null) {
    if (sp.rate > RATE_MAX) {
      push('warn', `말하기 속도가 빠릅니다 (${Math.round(sp.rate)}음절/분)`,
        `권장 범위는 ${RATE_MIN}–${RATE_MAX}음절/분입니다. 문장 끝을 살짝 늘리고 문단마다 한 박자 쉬면 인식률도 함께 올라갑니다.`);
    } else if (sp.rate < RATE_MIN) {
      push('warn', `말하기 속도가 느립니다 (${Math.round(sp.rate)}음절/분)`,
        `권장 범위는 ${RATE_MIN}–${RATE_MAX}음절/분입니다. 핵심 문장은 또렷하게, 연결 문장은 조금 더 이어서 말해 보세요.`);
    } else {
      push('good', `말하기 속도 ${Math.round(sp.rate)}음절/분 — 권장 범위(${RATE_MIN}–${RATE_MAX})`,
        `음절 ${sp.syllableCount}개를 약 ${sp.speakingSec != null ? sp.speakingSec.toFixed(0) : '—'}초에 말했습니다. 이해하기 편한 속도입니다.`);
    }
  }

  // length
  if (sp.lengthFit != null && sp.lengthFit < 0.9) {
    const over = stats.durationSec - stats.targetSec;
    if (over > 0) {
      push('tip', `목표 ${stats.targetSec}초 대비 ${Math.round(over)}초 김 (${Math.round(stats.durationSec)}초)`,
        '서두의 배경 설명을 한 문장으로 줄이고, 가장 강한 사례 하나에만 숫자를 몰아주면 목표 시간 안에 들어옵니다.');
    } else {
      push('tip', `목표 ${stats.targetSec}초 대비 ${Math.round(-over)}초 짧음 (${Math.round(stats.durationSec)}초)`,
        '행동과 결과 사이에 구체적 사례·수치를 한 문단 보강해 답변을 채워 보세요.');
    }
  }

  // structure
  if (t.hasText && t.structure) {
    const st = t.structure;
    if (!st.conclusionFirst) {
      push('warn', '첫 두 문장에 결론이 보이지 않습니다',
        '“핵심은 ~입니다” 형태의 한 줄 결론을 첫 1~2문장 안에 배치하세요. 실무자 면접관은 첫 15초에 답의 방향을 찾습니다.');
    }
    if (st.numberCount === 0) {
      push('warn', '숫자·성과 표현이 없습니다',
        '“3일 → 30분”, “40건”, “절반으로”처럼 결과를 수치로 말하면 설득력이 바로 올라갑니다.');
    } else if (st.conclusionFirst && st.numberCount >= 2) {
      push('good', `두괄식 결론 + 숫자 근거 ${st.numberCount}개 — 구조가 명확`,
        `구조 신호 ${st.starHitCount}/${st.starTotal}개(상황·행동·결과·배운점)가 잡혔습니다. 지금의 뼈대를 유지하세요.`);
    }
    if (st.maxFreq >= 4 && st.topWord) {
      push('tip', `반복어 ‘${st.topWord}’ ${st.maxFreq}회 — 동의어로 바꿔보세요`,
        `같은 단어가 반복되면 답변이 단조롭게 들립니다. ‘${st.topWord}’를 두세 번은 다른 표현으로 바꿔 말해 보세요.`);
    }
  }

  // hedges
  if (t.hasText && t.hedges.total >= 2) {
    const labels = t.hedges.items.slice(0, 3).map((h) => `‘${h.label}’ ${h.count}회`).join(', ');
    push('warn', `확신을 깎는 추정 표현 ${t.hedges.total}회 (${labels})`,
      '‘~일 것 같습니다 / 아마 / 잘 모르겠’ 대신 ‘~하겠습니다 / ~했습니다’로 문장을 끊어 말해 보세요. 경영진 면접관은 말끝의 확신을 봅니다.');
  }

  // sort: bad -> warn -> tip -> good
  const rank = { bad: 0, warn: 1, tip: 2, good: 3 };
  items.sort((a, b) => rank[a.type] - rank[b.type]);
  return items.slice(0, 11);
}

// ─────────────── REWRITE (PREP draft from actual transcript) ───────────────
function blankRewriteTemplate(questionText) {
  return [
    `[결론 — “${questionText}”에 대한 답을 첫 문장에]`,
    '핵심은 ~입니다. (한 문장으로 정체성·주장을 먼저 말하세요)',
    '',
    '[근거 — 숫자와 사실]',
    '예: 4년간 ~, 오류 확인 시간 3일 → 30분',
    '',
    '[행동 — 내가 한 일]',
    '예: 그 결과를 기준표 한 장으로 정리했습니다.',
    '',
    '[결과 — 달라진 점]',
    '예: 회의 시간이 절반으로 줄었습니다.',
    '',
    '[마무리 — 직무와 연결]',
    '예: 이 경험으로 ~에 기여하겠습니다.',
  ].join('\n');
}

function classifySentence(s) {
  const isConclusion = CONCLUSION_MARKERS.some((mk) => s.includes(mk));
  const hasNum = findNumbers(s).length > 0;
  const cats = {};
  for (const cat of Object.keys(STRUCTURE_MARKERS)) {
    cats[cat] = STRUCTURE_MARKERS[cat].some((mk) => s.includes(mk));
  }
  if (isConclusion) return 'conclusion';
  if (hasNum && cats.result) return 'result';
  if (hasNum) return 'evidence';
  if (cats.result) return 'result';
  if (cats.action) return 'action';
  if (cats.situation) return 'situation';
  if (cats.takeaway) return 'takeaway';
  return 'extra';
}

export function buildRewrite(session, stats) {
  const transcript = (session.transcript || []).filter((s) => s && s.text && s.text.trim());
  const raw = transcript.map((s) => s.text.trim()).join(' ');
  const questionText = session.questionText || '면접 질문';
  if (!raw) {
    return { text: blankRewriteTemplate(questionText), removedFillers: 0, hasTranscript: false };
  }
  const sentences = splitSentences(raw);
  const cleaned = [];
  for (const s of sentences) {
    const c = stripFillers(s);
    if (c && /[가-힣A-Za-z0-9]/.test(c)) cleaned.push(c);
  }
  const removedFillers = Math.max(0, extractFillers(raw).total - extractFillers(cleaned.join(' ')).total);

  const b = { conclusion: [], evidence: [], situation: [], action: [], result: [], takeaway: [], extra: [] };
  const owner = [];
  cleaned.forEach((s, i) => {
    const k = classifySentence(s);
    b[k].push({ s, i });
    owner[i] = k;
  });

  // no explicit conclusion marker -> promote the first content sentence (skip pure greetings)
  if (!b.conclusion.length && cleaned.length) {
    const GREET_RE = /^(?:안녕하세요|안녕하십니까|반갑습니다|처음 뵙겠습니다|감사합니다|감사해요|수고하셨습니다)[\s.,!~]*$/;
    const cand = cleaned.find((s) => !GREET_RE.test(s.trim()));
    if (cand) {
      const idx = cleaned.indexOf(cand);
      const k = owner[idx];
      b[k] = b[k].filter((x) => x.i !== idx);
      b.conclusion.push({ s: cand, i: idx });
    }
  }
  // no takeaway -> promote last sentence if it sounds like a closing, else placeholder
  if (!b.takeaway.length && cleaned.length) {
    const lastI = cleaned.length - 1;
    const k = owner[lastI];
    if (k !== 'conclusion' && k !== 'result' && k !== 'evidence') {
      b[k] = b[k].filter((x) => x.i !== lastI);
      b.takeaway.push({ s: cleaned[lastI], i: lastI });
    }
  }

  const lines = [];
  const sec = (title, arr, placeholder) => {
    lines.push(`[${title}]`);
    if (arr.length) {
      for (const x of arr) lines.push(x.s);
    } else if (placeholder) {
      lines.push(placeholder);
    }
    lines.push('');
  };
  sec('결론 — 첫 문장에 답부터', b.conclusion, '(질문에 대한 답을 한 문장으로 먼저 말하세요 — 예: “핵심은 ~입니다.”)');
  sec('근거 — 숫자와 사실', [...b.evidence, ...b.situation], '(경험 속 수치를 한 가지 넣어보세요 — 예: “3일 → 30분”, “40건”)');
  sec('행동 — 내가 한 일', b.action, '(내가 직접 결정하고 실행한 일을 한 문장으로 정리하세요.)');
  sec('결과 — 달라진 점', b.result, '(행동 뒤에 무엇이 달라졌는지 수치로 마무리하세요.)');
  sec('마무리 — 직무와 연결', b.takeaway, '(지원 직무와 연결된 한 문장 — 예: “이 경험으로 ~에 기여하겠습니다.”)');
  if (b.extra.length) sec('보충', b.extra, null);

  return {
    text: lines.join('\n').trim(),
    removedFillers,
    hasTranscript: true,
    sentenceCount: cleaned.length,
  };
}

// ─────────────── AI DEEP-CRITIQUE PROMPT ───────────────
export function buildPrompt(session, stats, scores) {
  const f = stats.face;
  const a = stats.audio;
  const t = stats.text;
  const sp = stats.speech;
  const perMin = (n) => one(perMinOf(n, stats.durationSec));
  const L = [];
  const q = session.questionText || '면접 질문';
  L.push('당신은 10년 차 면접관이자 스피치 코치입니다. 아래는 한 지원자의 면접 답변 연습 기록입니다. 냉정하고 구체적으로 첨삭해 주세요.');
  L.push('');
  L.push('[질문]');
  L.push(q);
  L.push('');
  L.push(`[답변 시간] ${stats.durationSec.toFixed(1)}초 (목표 ${stats.targetSec}초) · 말하기 속도 ${sp.rate != null ? Math.round(sp.rate) + '음절/분' : '—'} · 음절 ${sp.syllableCount}개`);
  L.push('');
  L.push('[지원자가 실제로 말한 내용 — 음성 인식 전사]');
  const rawText = (session.transcript || []).map((s) => (s.text || '').trim()).filter(Boolean).join(' ');
  L.push(rawText || '(음성 인식 텍스트 없음)');
  L.push('');
  L.push('[측정 지표]');
  if (f.available) {
    L.push(`- 시선 정면 유지율: ${pct(f.gazeOnRatio)} (이탈 ${f.driftEpisodes.length}회, 총 ${f.gazeOffSec.toFixed(1)}초) · 고개 안정도 ${Math.round(f.headStability * 100)} · 분당 깜빡임 ${f.blinkPerMin != null ? f.blinkPerMin.toFixed(1) : '—'}회`);
  } else {
    L.push('- 시선: 얼굴 미감지로 측정되지 않음');
  }
  if (t.hasText) {
    if (t.confidenceAvailable) {
      const lowTxt = t.lowConfSegments.length
        ? ` · 저신뢰 구간 ${t.lowConfSegments.length}개(${t.lowConfSegments.map((s) => Math.round(s.confidence * 100) + '%').join(', ')})`
        : '';
      L.push(`- 발음 인식 명확도: ${pct(t.meanConfidence)}${lowTxt}`);
    } else {
      L.push('- 발음 인식 명확도: 브라우저가 단어 신뢰도를 제공하지 않아 미측정');
    }
    const fl = t.fillers.counts.slice(0, 8).map((c) => `${c.word} ${c.count}`).join(', ');
    L.push(`- 추임새: ${t.fillers.total}회 (분당 ${perMin(t.fillers.total)}회)${fl ? ` — ${fl}` : ''}`);
    const hd = t.hedges.items.slice(0, 5).map((h) => `${h.label} ${h.count}`).join(', ');
    L.push(`- 추정·확신 부족 표현: ${t.hedges.total}회${hd ? ` — ${hd}` : ''}`);
    const st = t.structure;
    L.push(`- 답변 구조: 결론 선배치 ${st.conclusionFirst ? '✓' : '–'} · 숫자·성과 표현 ${st.numberCount}개 · STAR/PREP 신호 ${st.starHitCount}/${st.starTotal} · 문장 ${st.sentenceCount}개 · 최다 반복어 ‘${st.topWord || '—'}’ ${st.maxFreq}회`);
  }
  if (a.available) {
    L.push(`- 목소리 떨림 의심: 발화 프레임 ${Math.round(a.tremorRatio * 100)}%, 구간 ${a.tremorEpisodes.length}회${a.tremorEpisodes.length ? ` (${a.tremorEpisodes.slice(0, 3).map((e) => fmtMMSS(e.t0) + ' 부근').join(', ')})` : ''}`);
    L.push(`- 긴 침묵(1.5초 이상): ${a.longPauseCount}회 · 침묵 비율 ${Math.round((a.pauseRatio || 0) * 100)}% · 최장 연속 발화 ${a.longestRunSec.toFixed(1)}초`);
  } else {
    L.push('- 음성: 오디오 데이터 없음');
  }
  L.push('');
  L.push('[자동 채점 결과 (0–100)]');
  for (const k of PERSONA_ORDER) {
    const p = scores.personas[k];
    L.push(`- ${p.name}: ${p.score != null ? Math.round(p.score) + '점 (' + p.grade + ')' : '계산 불가'}`);
  }
  L.push(`- 세부: ${SUB_ORDER.map((k) => `${SUB_META[k].name} ${scores.sub[k] != null ? Math.round(scores.sub[k]) : '—'}`).join(' · ')}`);
  L.push('');
  L.push('[요청]');
  L.push('1. 경영진·실무자 관점에서 이 답변의 치명적 약점 3가지 (이유와 함께)');
  L.push(`2. 목표 시간(${stats.targetSec}초)에 맞춘 최종 리라이트 원고 — 결론 → 근거(수치) → 경험/행동 → 마무리, 추임새 제거`);
  L.push('3. 면접관이 이어서 물을 꼬리 질문 3개와 각각의 답변 방향');
  L.push('4. 다음 연습에서 측정할 목표 수치 (말하기 속도, 긴 침묵 횟수, 시선 유지율, 추임새 횟수)');
  L.push('');
  L.push('한국어로, 과장 없이 실전에서 바로 쓸 수 있게 답해 주세요.');
  return L.join('\n');
}

export function buildReportData(session) {
  const stats = summarizeSession(session);
  const scores = computeScores(stats);
  const coaching = buildCoaching(stats, scores);
  const rewrite = buildRewrite(session, stats);
  const prompt = buildPrompt(session, stats, scores);
  return { session, stats, scores, coaching, rewrite, prompt };
}

export { subEvidence };
