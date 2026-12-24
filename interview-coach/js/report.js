// Report screen: 3-persona score cards, 6-axis radar, timeline highlights,
// coaching bullets, PREP rewrite, copy-ready AI prompt, optional BYOK drawer,
// PNG/JSON/TXT export and practice history.

import {
  escHtml, fmtMMSS, fmtDateTime, pct, one, stampName, downloadBlob, downloadText,
  toast, copyText, clamp, clamp01, hexA, COLORS, safeFileName,
} from './utils.js';
import {
  PERSONA_ORDER, PERSONA_META, SUB_ORDER, SUB_META, gradeColor, gradeOf,
} from './scoring.js';
import { buildHighlightHtml } from './text.js';
import { STORAGE_KEYS } from './config.js';

const SANS = "'Pretendard Variable', Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";
const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const esc = escHtml;

const MODE_KO = { demo: '데모 세션', camera: '카메라·마이크 세션', video: '업로드 영상 분석' };

// ─────────────── history record ───────────────
export function makeHistoryRecord(rd) {
  const { session, stats, scores } = rd;
  return {
    id: `h${Date.now()}`,
    ts: new Date().toISOString(),
    questionText: session.questionText,
    questionId: session.questionId,
    mode: session.mode,
    durationSec: Math.round(session.durationSec * 10) / 10,
    overall: scores.overall.score,
    grade: scores.overall.grade,
    personas: {
      ai: scores.personas.ai.score,
      hm: scores.personas.hm.score,
      exec: scores.personas.exec.score,
    },
    sub: { ...scores.sub },
    snippet: (stats.text.text || '').slice(0, 120),
  };
}

// ─────────────── radar chart ───────────────
function drawRadar(canvas, sub) {
  if (!canvas) return;
  const size = 720;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const W = size;
  const H = size;
  const cx = W / 2;
  const cy = H / 2 + 8;
  const R = 232;
  const n = SUB_ORDER.length;

  ctx.clearRect(0, 0, W, H);
  // rings
  for (let ring = 1; ring <= 5; ring++) {
    const r = (R * ring) / 5;
    ctx.beginPath();
    for (let i = 0; i <= n; i++) {
      const a = -Math.PI / 2 + (i % n) * (Math.PI * 2 / n);
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = ring === 5 ? 'rgba(120,160,200,0.35)' : 'rgba(120,160,200,0.16)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    if (ring < 5) {
      ctx.fillStyle = 'rgba(120,160,200,0.3)';
      ctx.font = `600 17px ${MONO}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(ring * 20), cx + 6, cy - r);
    }
  }
  // axes
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + i * (Math.PI * 2 / n);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
    ctx.strokeStyle = 'rgba(120,160,200,0.16)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  // data polygon
  const pts = SUB_ORDER.map((k, i) => {
    const a = -Math.PI / 2 + i * (Math.PI * 2 / n);
    const v = sub[k] == null ? 0 : clamp(sub[k], 0, 100);
    return { x: cx + Math.cos(a) * (R * v / 100), y: cy + Math.sin(a) * (R * v / 100), a, v, k };
  });
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();
  const grad = ctx.createRadialGradient(cx, cy, 10, cx, cy, R);
  grad.addColorStop(0, 'rgba(0,240,255,0.28)');
  grad.addColorStop(1, 'rgba(0,240,255,0.08)');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,240,255,0.9)';
  ctx.lineWidth = 3;
  ctx.shadowColor = 'rgba(0,240,255,0.5)';
  ctx.shadowBlur = 14;
  ctx.stroke();
  ctx.shadowBlur = 0;
  // points + labels
  pts.forEach((p) => {
    const col = SUB_META[p.k].color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
    ctx.fillStyle = col;
    ctx.fill();
    ctx.strokeStyle = '#08101a';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    const lx = cx + Math.cos(p.a) * (R + 58);
    const ly = cy + Math.sin(p.a) * (R + 50);
    ctx.textAlign = Math.cos(p.a) > 0.25 ? 'left' : Math.cos(p.a) < -0.25 ? 'right' : 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 22px ${SANS}`;
    ctx.fillStyle = '#cfe3f5';
    ctx.fillText(SUB_META[p.k].name, lx, ly - 12);
    ctx.font = `800 22px ${MONO}`;
    ctx.fillStyle = sub[p.k] == null ? '#64748b' : col;
    ctx.fillText(sub[p.k] == null ? '—' : String(Math.round(sub[p.k])), lx, ly + 14);
  });
}

// ─────────────── history chart ───────────────
function drawHistory(canvas, history) {
  if (!canvas) return;
  const size = canvas.width = 760;
  canvas.height = 150;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, 150);
  const recs = (history || []).slice(-10);
  if (!recs.length) return;
  const pad = { l: 34, r: 26, t: 16, b: 22 };
  const w = size - pad.l - pad.r;
  const h = 150 - pad.t - pad.b;
  // baseline
  ctx.strokeStyle = 'rgba(120,160,200,0.2)';
  ctx.lineWidth = 1;
  [0, 50, 100].forEach((v) => {
    const y = pad.t + h - (v / 100) * h;
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(size - pad.r, y); ctx.stroke();
    ctx.fillStyle = 'rgba(120,160,200,0.45)';
    ctx.font = `500 12px ${MONO}`;
    ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    ctx.fillText(String(v), 2, y - 1);
  });
  const step = recs.length > 1 ? w / (recs.length - 1) : 0;
  const pts = recs.map((r, i) => {
    const x = recs.length > 1 ? pad.l + step * i : pad.l + w / 2;
    const v = r.overall == null ? 0 : clamp(r.overall, 0, 100);
    const y = pad.t + h - (v / 100) * h;
    return { x, y, r };
  });
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.strokeStyle = 'rgba(0,240,255,0.8)';
  ctx.lineWidth = 2.5;
  ctx.stroke();
  pts.forEach((p, i) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = gradeColor(p.r.overall);
    ctx.fill();
    ctx.strokeStyle = '#08101a';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.font = `700 14px ${MONO}`;
    ctx.fillStyle = '#bfe9ff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(p.r.overall != null ? String(Math.round(p.r.overall)) : '—', p.x, p.y - 8);
    ctx.font = `500 11px ${MONO}`;
    ctx.fillStyle = 'rgba(140,170,200,0.65)';
    ctx.textBaseline = 'top';
    const d = new Date(p.r.ts);
    ctx.fillText(`${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`, p.x, 150 - pad.b + 4);
  });
}

// ─────────────── HTML rendering ───────────────
function barRow(name, val, color, evidence) {
  const has = val != null;
  const w = has ? clamp(val, 0, 100) : 0;
  return `<div class="subrow">
    <div class="subrow-head">
      <span class="subrow-name"><i style="background:${color}"></i>${esc(name)}</span>
      <span class="subrow-val mono" style="color:${has ? color : '#64748b'}">${has ? Math.round(val) : '—'}</span>
    </div>
    <div class="subbar"><i style="width:${w}%;background:linear-gradient(90deg,${hexA(color, 0.55)},${color})"></i></div>
    <div class="subrow-ev">${esc(evidence || '')}</div>
  </div>`;
}

function personaCard(p) {
  const gc = gradeColor(p.score);
  const parts = p.parts.map((pt) => `<div class="pp-row">
      <span class="pp-name">${esc(pt.label)}</span>
      <span class="pp-w mono">${Math.round(pt.weight * 100)}%</span>
      <span class="pp-bar"><i style="width:${Math.round(pt.score)}%;background:${p.color}"></i></span>
      <span class="pp-val mono">${Math.round(pt.score)}</span>
    </div>`).join('');
  return `<article class="persona-card" style="--pc:${p.color}">
    <div class="pc-head">
      <div><span class="pc-en mono">${esc(p.en)}</span><h4>${esc(p.name)}</h4></div>
      <span class="pc-grade mono" style="color:${gc};border-color:${hexA(gc, 0.45)};background:${hexA(gc, 0.1)}">${p.grade}</span>
    </div>
    <div class="pc-score"><strong>${p.score != null ? Math.round(p.score) : '—'}</strong><span>점</span></div>
    <p class="pc-comment">${esc(p.comment)}</p>
    <div class="pc-parts">${parts}</div>
    ${p.coverage < 0.99 ? `<p class="pc-cov">측정된 항목만으로 가중 평균 · 가중치 확보 ${Math.round(p.coverage * 100)}%${p.score == null ? ' (최소 50% 필요)' : ''}</p>` : ''}
    <p class="pc-desc">${esc(p.desc)}</p>
  </article>`;
}

function timelineHtml(events, durationSec) {
  const marks = events.map((e) => {
    const left = clamp((e.t / durationSec) * 100, 0, 100);
    const width = clamp(((e.end || e.t + 0.5) - e.t) / durationSec * 100, 0.8, 100);
    return `<button class="tl-mark tl-${e.severity}" data-seek="${e.t.toFixed(2)}" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%" title="${esc(e.label)} · ${esc(e.detail)}" aria-label="${esc(e.label)} ${fmtMMSS(e.t)}"></button>`;
  }).join('');
  const list = events.length
    ? events.map((e) => `<button class="tl-item tl-${e.severity}" data-seek="${e.t.toFixed(2)}">
        <span class="tl-time mono">${fmtMMSS(e.t)}</span>
        <span class="tl-dot tl-${e.severity}"></span>
        <span class="tl-label">${esc(e.label)}</span>
        <span class="tl-detail">${esc(e.detail)}</span>
      </button>`).join('')
    : `<div class="tl-empty">감지된 하이라이트 이벤트가 없습니다 — 깔끔한 세션이에요.</div>`;
  return `<div class="tl-bar" role="group" aria-label="타임라인 마커">
      <div class="tl-track">${marks}<span class="tl-end tl-start">0:00</span><span class="tl-end tl-fin">${fmtMMSS(durationSec)}</span></div>
    </div>
    <div class="tl-list">${list}</div>`;
}

function coachingCard(c) {
  const badge = { bad: '개선 필요', warn: '주의', tip: '팁', good: '강점' }[c.type] || c.type;
  return `<div class="coach-card cc-${c.type}">
    <div class="cc-head"><span class="cc-badge">${badge}</span><h4>${esc(c.title)}</h4></div>
    <p>${esc(c.body)}</p>
  </div>`;
}

// BEFORE box: highlight each transcript segment with its own STT confidence
// so low-confidence segments show crimson exactly as they did live.
function beforeHtml(session) {
  const segs = (session.transcript || []).filter((s) => s && s.text && s.text.trim());
  if (!segs.length) return '<span class="dim">음성 인식 전사가 없습니다.</span>';
  return segs.map((s) => `<span class="tr-seg">${buildHighlightHtml(s.text.trim(), s.confidence)}</span>`).join(' ');
}

function historyListHtml(history) {
  const recs = (history || []).slice(-10).reverse();
  if (!recs.length) return `<div class="hist-empty">아직 저장된 연습 기록이 없습니다. 카메라·영상 세션을 마치면 이 브라우저에 최근 10회가 저장됩니다.</div>`;
  return recs.map((r) => {
    const d = new Date(r.ts);
    const when = `${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const q = r.questionText.length > 26 ? `${r.questionText.slice(0, 26)}…` : r.questionText;
    const fmt = (v) => (v == null ? '—' : Math.round(v));
    return `<div class="hist-row">
      <span class="hist-when mono">${when}</span>
      <span class="hist-q">${esc(q)}</span>
      <span class="hist-scores mono"><b>${fmt(r.overall)}</b> <em>${esc(r.grade || '')}</em> · AI ${fmt(r.personas.ai)} · 실무 ${fmt(r.personas.hm)} · 경영 ${fmt(r.personas.exec)}</span>
    </div>`;
  }).join('');
}

export function renderReport(container, payload, handlers) {
  const { rd, recordingUrl, isDemo, mode, history, startedAt } = payload;
  const { session, stats, scores, coaching, rewrite, prompt } = rd;
  const dur = stats.durationSec;
  const sub = scores.sub;
  const overall = scores.overall;

  const metaBits = [
    fmtDateTime(startedAt || session.startedAt),
    `답변 ${dur.toFixed(1)}초 · 목표 ${stats.targetSec}초`,
    stats.speech.rate != null ? `말하기 ${Math.round(stats.speech.rate)}음절/분` : null,
    stats.text.hasText ? `음절 ${stats.speech.syllableCount}개` : null,
  ].filter(Boolean).join(' · ');

  const reviewBlock = recordingUrl
    ? `<video id="reviewVideo" class="review-video" controls playsinline preload="metadata" src="${escHtml(recordingUrl)}"></video>
       <p class="review-cap">타임라인 마커를 누르면 위 영상이 해당 시점으로 이동합니다. 영상은 이 브라우저 메모리에만 있습니다.</p>`
    : `<div class="review-empty">${isDemo ? '데모 세션은 녹화 영상이 저장되지 않습니다. 마커는 시점만 표시합니다.' : '이 세션에는 저장된 녹화 영상이 없습니다. (마이크 전용 세션이거나 녹화가 지원되지 않는 브라우저)'}</div>`;

  const html = `
  <div class="report">
    <header class="r-top">
      <div class="r-top-text">
        <div class="r-kicker mono">COACH REPORT · ${esc(MODE_KO[mode] || mode)}${isDemo ? ' · DEMO' : ''}</div>
        <h2 class="r-question">“${esc(session.questionText)}”</h2>
        <div class="r-meta mono">${esc(metaBits)}</div>
      </div>
      <div class="r-top-actions">
        <button class="btn sm primary" data-action="retry" title="같은 질문으로 카메라 세션을 바로 시작합니다">같은 질문 다시 연습</button>
        <button class="btn sm" data-action="new">새 연습</button>
        ${isDemo ? '<button class="btn sm ghost" data-action="replayDemo">데모 다시 보기</button>' : ''}
      </div>
    </header>

    <section class="panel r-overall" aria-label="종합 및 면접관별 점수">
      <div class="overall-head">
        <div class="overall-score">
          <span class="os-label mono">OVERALL SCORE</span>
          <div class="os-num"><strong style="color:${gradeColor(overall.score)}">${overall.score != null ? Math.round(overall.score) : '—'}</strong><span>점</span><em class="mono" style="color:${gradeColor(overall.score)};border-color:${hexA(gradeColor(overall.score), 0.4)};background:${hexA(gradeColor(overall.score), 0.1)}">${overall.grade}</em></div>
          <p class="os-desc">세 면접관 관점(AI 화상 · 실무자 · 경영진)을 동일 비중으로 평균한 종합 점수입니다. 점수는 브라우저 안에서 측정된 지표로만 계산됩니다.</p>
        </div>
        <div class="overall-legend">
          <span class="chip mini"><i class="ldot" style="background:${COLORS.cyan}"></i>AI 화상 면접관</span>
          <span class="chip mini"><i class="ldot" style="background:${COLORS.emerald}"></i>실무자 면접관</span>
          <span class="chip mini"><i class="ldot" style="background:${COLORS.purple}"></i>경영진 면접관</span>
          <span class="chip mini mono">0–100 · S≥90 · A≥80 · B≥70 · C≥60</span>
        </div>
      </div>
      <div class="persona-cards">
        ${PERSONA_ORDER.map((k) => personaCard(scores.personas[k])).join('')}
      </div>
    </section>

    <div class="r-grid2">
      <section class="panel r-radar" aria-label="6개 세부 역량">
        <div class="r-sec-head"><h3>6개 세부 역량</h3><span class="r-sec-sub mono">RADAR · 0–100</span></div>
        <div class="radar-wrap"><canvas id="radarCanvas" width="720" height="720" aria-label="6개 세부 역량 레이더 차트"></canvas></div>
        <div class="sub-bars">
          ${SUB_ORDER.map((k) => barRow(SUB_META[k].name, sub[k], SUB_META[k].color, scores.evidence[k])).join('')}
        </div>
        ${scores.meta.clarityEstimated ? '<p class="fine-note">※ 이 브라우저는 단어 인식 신뢰도를 제공하지 않아 ‘발음·인식률’을 문장 길이·추임새·속도로 근사했습니다. Chrome 계열에서 다시 측정하면 구간별 정확도가 반영됩니다.</p>' : ''}
      </section>

      <section class="panel r-timeline" aria-label="타임라인 하이라이트">
        <div class="r-sec-head"><h3>타임라인 하이라이트</h3><span class="r-sec-sub mono">${stats.events.length} EVENTS</span></div>
        <div class="tl-legend">
          <span><i class="tl-dot tl-warn"></i>주의</span>
          <span><i class="tl-dot tl-bad"></i>개선 필요</span>
          <span class="dim">시선 이탈 · 떨림 의심 · 긴 침묵 · 추임새 연발 · 발음 인식 저하</span>
        </div>
        ${timelineHtml(stats.events, dur)}
        <div class="review-box">${reviewBlock}</div>
      </section>
    </div>

    <section class="panel r-coach" aria-label="개선 제안">
      <div class="r-sec-head"><h3>개선 제안</h3><span class="r-sec-sub">실제 측정된 전사·텔레메트리 기반</span></div>
      <div class="coach-list">${coaching.map(coachingCard).join('')}</div>
    </section>

    <section class="panel r-rewrite" aria-label="더 나은 스피치 제안">
      <div class="r-sec-head"><h3>더 나은 스피치 — Before / After</h3><span class="r-sec-sub">${rewrite.hasTranscript ? `추임새 ${rewrite.removedFillers}개 제거 · PREP(결론→근거→행동→결과→마무리) 구조로 재배치` : '전사가 없어 기본 PREP 템플릿을 제공합니다'}</span></div>
      <div class="rw-grid">
        <div class="rw-col">
          <h4>BEFORE <span>내가 실제로 말한 답변</span></h4>
          <div class="rw-before" id="beforeBox">${beforeHtml(session)}</div>
          ${stats.text.hasText ? '<p class="rw-legend"><i class="hl-filler">추임새</i> · <i class="hl-low">AI가 헷갈린 단어</i></p>' : ''}
        </div>
        <div class="rw-col">
          <h4>AFTER <span>PREP 구조 제안 · 직접 수정 가능</span></h4>
          <textarea id="rewriteBox" class="rw-after" rows="14" spellcheck="false" aria-label="개선 스피치 초안">${escHtml(rewrite.text)}</textarea>
          <div class="rw-copy-row">
            <button class="btn sm" data-copy="rewrite">리라이트 복사</button>
            <button class="btn sm" data-copy="prompt">AI 심층 첨삭 프롬프트 복사</button>
          </div>
        </div>
      </div>

      <details class="byok" id="byokDrawer">
        <summary><span class="byok-title">고급 · 내 OpenAI API 키로 AI 심층 첨삭 받기</span><span class="dim">(선택 · 기본은 키 없이 동작)</span></summary>
        <div class="byok-body">
          <p class="byok-note">키를 넣으면 이 브라우저가 OpenAI API로 <b>직접</b> 요청합니다. 사이트 서버는 없으며, 요청에는 위 전사·측정 지표·점수만 담깁니다. ‘브라우저에만 저장’을 체크할 때만 이 기기의 localStorage에 키가 남습니다.</p>
          <div class="byok-row">
            <input id="byokKey" type="password" placeholder="sk-..." autocomplete="off" spellcheck="false" aria-label="OpenAI API 키">
            <select id="byokModel" aria-label="모델">
              <option value="gpt-4o-mini">gpt-4o-mini (빠름·저렴)</option>
              <option value="gpt-4o">gpt-4o (고품질)</option>
            </select>
          </div>
          <label class="byok-check"><input type="checkbox" id="byokSave"> 이 브라우저에만 키 저장 (localStorage)</label>
          <div class="byok-actions">
            <button class="btn sm primary" id="btnByok">AI 심층 첨삭 받기</button>
            <button class="btn sm ghost" id="btnByokClear">저장된 키 삭제</button>
          </div>
          <div id="byokOut" class="byok-out" hidden></div>
        </div>
      </details>
    </section>

    ${!stats.text.hasText ? `<section class="panel r-manual" aria-label="텍스트로 재분석">
      <div class="r-sec-head"><h3>답변 텍스트로 다시 분석</h3><span class="r-sec-sub">선택</span></div>
      <p class="fine-note">음성 인식 텍스트가 없습니다(브라우저 미지원 또는 업로드 영상). 실제로 말한 답변을 붙여넣으면 답변 구조·추임새·속도 분석을 다시 계산합니다. 시선·음성 지표는 그대로 유지됩니다.</p>
      <textarea id="manualTranscript" class="rw-after" rows="5" placeholder="예: 안녕하세요. 저는 ..." spellcheck="false"></textarea>
      <div class="rw-copy-row"><button class="btn sm primary" id="btnManualAnalyze">텍스트로 재분석</button></div>
    </section>` : ''}

    <section class="panel r-export" aria-label="저장 및 기록">
      <div class="r-sec-head"><h3>저장 &amp; 연습 기록</h3><span class="r-sec-sub">리포트 내보내기 · 최근 10회 추이</span></div>
      <div class="r-export-actions">
        <button class="btn sm" data-export="png">리포트 PNG 저장</button>
        <button class="btn sm" data-export="json">리포트 JSON 저장</button>
        <button class="btn sm" data-export="txt">리포트 TXT 저장</button>
        ${recordingUrl ? '<button class="btn sm" data-export="video">녹화 영상 저장</button>' : ''}
      </div>
      <div class="history">
        <div class="hist-head">
          <h4>연습 기록 <span class="dim">최근 10회 · 이 브라우저에만 저장 · 데모 제외</span></h4>
          <button class="btn sm ghost" data-action="clearHistory">기록 전체 삭제</button>
        </div>
        <canvas id="histCanvas" width="760" height="150" aria-label="최근 연습 점수 추이" style="${(history || []).length ? '' : 'display:none'}"></canvas>
        <div class="hist-list">${historyListHtml(history)}</div>
      </div>
    </section>

    <footer class="r-foot">
      <p>이 리포트는 브라우저 안에서만 계산·생성되었습니다. 영상·음성·전사·점수는 서버로 전송되지 않으며, 이 페이지를 닫으면 사라집니다(연습 기록·선택적 API 키만 localStorage, 내보낸 파일만 기기에 저장).</p>
    </footer>
  </div>`;

  container.innerHTML = html;
  drawRadar(container.querySelector('#radarCanvas'), sub);
  drawHistory(container.querySelector('#histCanvas'), history);
  fixBlobVideoDuration(container.querySelector('#reviewVideo'));

  // prefill BYOK
  const keyInput = container.querySelector('#byokKey');
  const modelSel = container.querySelector('#byokModel');
  const saveChk = container.querySelector('#byokSave');
  let savedKey = '';
  let savedModel = 'gpt-4o-mini';
  try {
    savedKey = localStorage.getItem(STORAGE_KEYS.byokKey) || '';
    savedModel = localStorage.getItem(STORAGE_KEYS.byokModel) || 'gpt-4o-mini';
  } catch (e) { /* storage blocked */ }
  if (modelSel) modelSel.value = savedModel;
  if (saveChk) saveChk.checked = !!savedKey;
  if (keyInput) {
    keyInput.placeholder = savedKey ? '저장된 키 사용 중 (변경하려면 새 키 입력)' : 'sk-...';
  }

  // ── event delegation (property handlers, replaced on re-render) ──
  container.onclick = async (ev) => {
    const t = ev.target;
    if (!(t instanceof Element)) return;

    const seekEl = t.closest('[data-seek]');
    if (seekEl) {
      const time = parseFloat(seekEl.getAttribute('data-seek'));
      const v = container.querySelector('#reviewVideo');
      container.querySelectorAll('.tl-item').forEach((el) => el.classList.toggle('active', el === seekEl));
      if (v) {
        try { v.currentTime = Math.max(0, Math.min(time, v.duration || time)); } catch (e) { /* noop */ }
        const p = v.play();
        if (p && p.catch) p.catch(() => {});
      } else {
        toast('녹화 영상이 없는 세션이라 시점은 표시만 됩니다.');
      }
      return;
    }

    const copyBtn = t.closest('[data-copy]');
    if (copyBtn) {
      const what = copyBtn.getAttribute('data-copy');
      const txt = what === 'rewrite'
        ? (container.querySelector('#rewriteBox') || {}).value || ''
        : prompt;
      const ok = await copyText(txt);
      toast(ok ? (what === 'rewrite' ? '리라이트 원고를 복사했습니다.' : 'AI 심층 첨삭 프롬프트를 복사했습니다 — ChatGPT·Claude에 붙여넣어 보세요.') : '복사에 실패했습니다. 직접 선택해 복사해 주세요.');
      return;
    }

    const expBtn = t.closest('[data-export]');
    if (expBtn) {
      const kind = expBtn.getAttribute('data-export');
      if (kind === 'png') await exportPNG(payload);
      else if (kind === 'json') exportJSON(payload);
      else if (kind === 'txt') exportTXT(payload);
      else if (kind === 'video' && recordingUrl) {
        fetch(recordingUrl).then((r) => r.blob()).then((blob) => {
          const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
          downloadBlob(blob, `interview-coach-recording-${stampName()}.${ext}`);
          toast('녹화 영상을 저장했습니다.');
        }).catch(() => toast('영상을 저장하지 못했습니다.'));
      }
      return;
    }

    if (t.closest('#btnManualAnalyze')) {
      const ta = container.querySelector('#manualTranscript');
      const txt = ta ? ta.value.trim() : '';
      if (txt.length < 5) { toast('답변 텍스트를 5자 이상 입력해 주세요.'); return; }
      if (handlers.onManualAnalyze) handlers.onManualAnalyze(txt);
      return;
    }

    if (t.closest('#btnByokClear')) {
      try { localStorage.removeItem(STORAGE_KEYS.byokKey); } catch (e) { /* noop */ }
      if (keyInput) keyInput.value = '';
      if (keyInput) keyInput.placeholder = 'sk-...';
      if (saveChk) saveChk.checked = false;
      toast('저장된 API 키를 삭제했습니다.');
      return;
    }

    if (t.closest('#btnByok')) {
      await runByok(container, payload);
      return;
    }

    const act = t.closest('[data-action]');
    if (act) {
      const a = act.getAttribute('data-action');
      if (a === 'retry' && handlers.onRetrySame) handlers.onRetrySame();
      else if (a === 'new' && handlers.onNewSession) handlers.onNewSession();
      else if (a === 'replayDemo' && handlers.onReplayDemo) handlers.onReplayDemo();
      else if (a === 'clearHistory' && handlers.onClearHistory) handlers.onClearHistory();
    }
  };

  container.onchange = (ev) => {
    const t = ev.target;
    if (t === modelSel) {
      try { localStorage.setItem(STORAGE_KEYS.byokModel, modelSel.value); } catch (e) { /* noop */ }
    }
  };
}

// MediaRecorder blobs report duration=Infinity in Chromium until the browser scans them.
// Seeking far ahead once forces the real duration to be computed so markers can seek.
function fixBlobVideoDuration(video) {
  if (!video) return;
  const onMeta = () => {
    if (!isFinite(video.duration)) {
      const onTime = () => {
        if (isFinite(video.duration)) {
          video.removeEventListener('timeupdate', onTime);
          try { video.currentTime = 0; } catch (e) { /* noop */ }
        }
      };
      video.addEventListener('timeupdate', onTime);
      try { video.currentTime = 1e7; } catch (e) { /* noop */ }
    }
  };
  if (video.readyState >= 1) onMeta();
  else video.addEventListener('loadedmetadata', onMeta, { once: true });
}

async function runByok(container, payload) {
  const keyInput = container.querySelector('#byokKey');
  const modelSel = container.querySelector('#byokModel');
  const saveChk = container.querySelector('#byokSave');
  const out = container.querySelector('#byokOut');
  const btn = container.querySelector('#btnByok');
  if (!keyInput || !out || !btn) return;
  let saved = '';
  try { saved = localStorage.getItem(STORAGE_KEYS.byokKey) || ''; } catch (e) { /* noop */ }
  const key = (keyInput.value || '').trim() || saved;
  if (!key) { toast('OpenAI API 키를 입력해 주세요.'); keyInput.focus(); return; }
  const model = modelSel ? modelSel.value : 'gpt-4o-mini';

  // storage only when the user explicitly opts in
  try {
    if (saveChk && saveChk.checked) localStorage.setItem(STORAGE_KEYS.byokKey, key);
    else localStorage.removeItem(STORAGE_KEYS.byokKey);
    localStorage.setItem(STORAGE_KEYS.byokModel, model);
  } catch (e) { /* noop */ }

  out.hidden = false;
  out.innerHTML = '<div class="byok-loading"><i class="spin"></i>AI가 첨삭 중입니다… (보통 10–30초)</div>';
  btn.disabled = true;
  try {
    const text = await callOpenAI({ key, model, prompt: payload.rd.prompt });
    out.innerHTML = `<div class="byok-result-head"><span class="mono">${escHtml(model)} · AI 심층 첨삭</span><button class="btn sm ghost" id="btnCopyByok">복사</button></div><pre class="byok-text">${escHtml(text)}</pre>`;
    const copyBtn = out.querySelector('#btnCopyByok');
    if (copyBtn) copyBtn.onclick = async () => {
      const ok = await copyText(text);
      toast(ok ? 'AI 첨삭을 복사했습니다.' : '복사 실패 — 직접 선택해 복사해 주세요.');
    };
  } catch (err) {
    out.innerHTML = `<div class="byok-error">${escHtml(err && err.message ? err.message : String(err))}</div>`;
  } finally {
    btn.disabled = false;
  }
}

async function callOpenAI({ key, model, prompt }) {
  let res;
  try {
    res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.4,
        messages: [
          { role: 'system', content: '당신은 10년 차 면접관이자 스피치 코치입니다. 한국어로, 과장 없이 실전에서 바로 쓸 수 있게 구체적으로 첨삭합니다.' },
          { role: 'user', content: prompt },
        ],
      }),
    });
  } catch (e) {
    throw new Error('네트워크 오류로 OpenAI에 연결하지 못했습니다. 인터넷 연결 또는 브라우저 확장 프로그램(광고 차단·CORS)을 확인해 주세요.');
  }
  let data = null;
  try { data = await res.json(); } catch (e) { /* non-json */ }
  if (!res.ok) {
    const msg = data && data.error && data.error.message ? data.error.message : '';
    if (res.status === 401) throw new Error('API 키가 올바르지 않습니다 (401). 키를 다시 확인해 주세요.');
    if (res.status === 429) throw new Error('요청 한도 또는 크레딧을 초과했습니다 (429). OpenAI 계정의 사용량·결제 상태를 확인해 주세요.');
    if (res.status === 404) throw new Error(`선택한 모델(${model})을 사용할 수 없습니다 (404). 다른 모델을 선택해 보세요.`);
    throw new Error(`OpenAI 요청 실패 (HTTP ${res.status})${msg ? `: ${msg}` : ''}`);
  }
  const text = data && data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : '';
  if (!text) throw new Error('OpenAI가 빈 응답을 반환했습니다. 잠시 후 다시 시도해 주세요.');
  return text.trim();
}

// ─────────────── exports ───────────────
function exportJSON(payload) {
  const { rd } = payload;
  const { session, stats, scores, coaching, rewrite, prompt } = rd;
  const out = {
    app: 'interview-coach',
    version: 1,
    exportedAt: new Date().toISOString(),
    mode: session.mode,
    question: session.questionText,
    startedAt: session.startedAt,
    durationSec: session.durationSec,
    targetSec: session.targetSec,
    overall: scores.overall,
    subScores: scores.sub,
    evidence: scores.evidence,
    personas: Object.fromEntries(PERSONA_ORDER.map((k) => {
      const p = scores.personas[k];
      return [k, { name: p.name, score: p.score, grade: p.grade, comment: p.comment, parts: p.parts }];
    })),
    metrics: {
      face: stats.face,
      audio: stats.audio,
      speech: stats.speech,
      text: {
        hasText: stats.text.hasText,
        syllableCount: stats.text.syllableCount,
        wordCount: stats.text.wordCount,
        confidenceAvailable: stats.text.confidenceAvailable,
        meanConfidence: stats.text.meanConfidence,
        lowConfSegments: stats.text.lowConfSegments,
        fillers: stats.text.fillers,
        hedges: stats.text.hedges,
        structure: stats.text.structure,
      },
    },
    events: stats.events,
    transcript: session.transcript.map((s) => ({ t0: s.t0, t1: s.t1, text: s.text, confidence: s.confidence })),
    coaching,
    rewrite,
    prompt,
    telemetry: session.samples,
  };
  downloadText(JSON.stringify(out, null, 2), `interview-coach-report-${stampName()}.json`, 'application/json');
  toast('리포트 JSON을 저장했습니다.');
}

function exportTXT(payload) {
  const { rd, isDemo } = payload;
  const { session, stats, scores, coaching, rewrite } = rd;
  const L = [];
  L.push('══════════════════════════════════════════');
  L.push('  SPEECH & INTERVIEW COACH · AI 면접·스피치 코치 리포트');
  L.push('══════════════════════════════════════════');
  L.push(`질문: ${session.questionText}`);
  L.push(`일시: ${fmtDateTime(session.startedAt)}` + (isDemo ? ' (DEMO)' : ''));
  L.push(`답변 시간: ${stats.durationSec.toFixed(1)}초 (목표 ${stats.targetSec}초)`);
  if (stats.speech.rate != null) L.push(`말하기 속도: ${Math.round(stats.speech.rate)}음절/분 · 음절 ${stats.speech.syllableCount}개`);
  L.push('');
  L.push(`[종합 점수] ${scores.overall.score != null ? Math.round(scores.overall.score) + '점 (' + scores.overall.grade + ')' : '계산 불가'}`);
  for (const k of PERSONA_ORDER) {
    const p = scores.personas[k];
    L.push(`- ${p.name}: ${p.score != null ? Math.round(p.score) + '점 (' + p.grade + ')' : '—'}`);
    L.push(`    ${p.comment}`);
  }
  L.push('');
  L.push('[6개 세부 역량]');
  for (const k of SUB_ORDER) {
    L.push(`- ${SUB_META[k].name}: ${scores.sub[k] != null ? Math.round(scores.sub[k]) + '점' : '—'}`);
    L.push(`    ${scores.evidence[k]}`);
  }
  L.push('');
  L.push('[타임라인 하이라이트]');
  if (!stats.events.length) L.push('- 없음');
  for (const e of stats.events) L.push(`- ${fmtMMSS(e.t)} ${e.label} · ${e.detail}`);
  L.push('');
  L.push('[개선 제안]');
  for (const c of coaching) L.push(`- [${c.type}] ${c.title}\n  ${c.body}`);
  L.push('');
  L.push('[내가 말한 답변]');
  L.push(stats.text.hasText ? stats.text.text : '(음성 인식 텍스트 없음)');
  L.push('');
  L.push('[더 나은 스피치 초안 — PREP]');
  L.push(rewrite.text);
  L.push('');
  L.push('※ 모든 분석은 브라우저 안에서만 실행되었습니다.');
  downloadText(L.join('\n'), `interview-coach-report-${stampName()}.txt`, 'text/plain');
  toast('리포트 TXT를 저장했습니다.');
}

function wrapLines(ctx, text, maxW, font) {
  ctx.font = font;
  const out = [];
  for (const para of String(text || '').split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    const words = para.split(' ');
    let line = '';
    for (const w of words) {
      const cand = line ? `${line} ${w}` : w;
      if (ctx.measureText(cand).width <= maxW) { line = cand; continue; }
      if (line) out.push(line);
      if (ctx.measureText(w).width > maxW) {
        let chunk = '';
        for (const ch of w) {
          if (ctx.measureText(chunk + ch).width > maxW) { out.push(chunk); chunk = ch; } else chunk += ch;
        }
        line = chunk;
      } else {
        line = w;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

async function exportPNG(payload) {
  const { rd, isDemo } = payload;
  const { session, stats, scores, coaching } = rd;
  try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (e) { /* noop */ }
  const W = 1080;
  const PAD = 56;
  const mc = document.createElement('canvas').getContext('2d');
  const blocks = [];
  const addBlock = (h, draw) => blocks.push({ h, draw });

  const addText = (text, opts = {}) => {
    const {
      font = `500 20px ${SANS}`, color = '#c8d7e6', maxW = W - PAD * 2, x = PAD, lineH = 30, gap = 10, align = 'left',
    } = opts;
    const lines = wrapLines(mc, text, maxW, font);
    const h = lines.length * lineH + gap;
    addBlock(h, (ctx, y) => {
      ctx.font = font;
      ctx.fillStyle = color;
      ctx.textAlign = align;
      ctx.textBaseline = 'top';
      const xx = align === 'center' ? W / 2 : x;
      lines.forEach((ln, i) => ctx.fillText(ln, xx, y + i * lineH));
      ctx.textAlign = 'left';
    });
  };

  // header
  addText('SPEECH & INTERVIEW COACH', { font: `800 22px ${MONO}`, color: '#00f0ff', maxW: W - PAD * 2, lineH: 30, gap: 2 });
  addText('AI 면접·스피치 코치 리포트', { font: `800 40px ${SANS}`, color: '#f2f9ff', lineH: 56, gap: 6 });
  addText(`${fmtDateTime(session.startedAt)} · ${MODE_KO[session.mode] || session.mode}${isDemo ? ' (DEMO)' : ''}${stats.text.hasText ? '' : ' · 텍스트 분석 없음'}`, { font: `500 18px ${MONO}`, color: '#7c93aa', lineH: 26, gap: 18 });

  // question
  addText('QUESTION', { font: `700 15px ${MONO}`, color: '#5e7690', gap: 4 });
  addText(`“${session.questionText}”`, { font: `800 30px ${SANS}`, color: '#eaf6ff', lineH: 42, gap: 6 });
  addText(`답변 ${stats.durationSec.toFixed(1)}초 · 목표 ${stats.targetSec}초${stats.speech.rate != null ? ` · 말하기 ${Math.round(stats.speech.rate)}음절/분` : ''} · 음절 ${stats.speech.syllableCount}개`, { font: `500 17px ${MONO}`, color: '#8aa1b7', gap: 22 });

  // overall + persona cards
  addText(`종합 ${scores.overall.score != null ? Math.round(scores.overall.score) : '—'}점 (${scores.overall.grade})`, { font: `800 30px ${SANS}`, color: gradeColor(scores.overall.score), lineH: 40, gap: 12 });
  const gapC = 18;
  const cw = (W - PAD * 2 - gapC * 2) / 3;
  const commentFont = `500 16px ${SANS}`;
  const personaBlocks = PERSONA_ORDER.map((k) => scores.personas[k]);
  const commentLines = personaBlocks.map((p) => wrapLines(mc, p.comment, cw - 36, commentFont).slice(0, 3));
  const cardH = 186 + Math.max(...commentLines.map((l) => l.length)) * 23;
  addBlock(cardH + 18, (ctx, y) => {
    personaBlocks.forEach((p, i) => {
      const x = PAD + i * (cw + gapC);
      const r = 16;
      ctx.beginPath();
      ctx.moveTo(x + r, y); ctx.lineTo(x + cw - r, y); ctx.quadraticCurveTo(x + cw, y, x + cw, y + r);
      ctx.lineTo(x + cw, y + cardH - r); ctx.quadraticCurveTo(x + cw, y + cardH, x + cw - r, y + cardH);
      ctx.lineTo(x + r, y + cardH); ctx.quadraticCurveTo(x, y + cardH, x, y + cardH - r);
      ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
      ctx.fillStyle = '#0d1522';
      ctx.fill();
      ctx.strokeStyle = hexA(p.color, 0.5);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      // accent bar
      ctx.fillStyle = p.color;
      ctx.fillRect(x, y, cw, 4);
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.font = `700 13px ${MONO}`; ctx.fillStyle = hexA(p.color, 0.9);
      ctx.fillText(p.en, x + 18, y + 18);
      ctx.font = `800 24px ${SANS}`; ctx.fillStyle = '#eef7ff';
      ctx.fillText(p.name, x + 18, y + 38);
      ctx.font = `800 58px ${MONO}`; ctx.fillStyle = gradeColor(p.score);
      ctx.fillText(p.score != null ? String(Math.round(p.score)) : '—', x + 18, y + 72);
      const sw = ctx.measureText(p.score != null ? String(Math.round(p.score)) : '—').width;
      ctx.font = `800 28px ${MONO}`;
      ctx.fillText(p.grade, x + 30 + sw, y + 90);
      ctx.font = commentFont; ctx.fillStyle = '#9fb3c8';
      commentLines[i].forEach((ln, li) => ctx.fillText(ln, x + 18, y + 148 + li * 23));
    });
  });

  // sub scores
  addText('6개 세부 역량', { font: `800 24px ${SANS}`, color: '#eaf6ff', gap: 10 });
  const subRowH = 52;
  addBlock(subRowH * SUB_ORDER.length + 8, (ctx, y) => {
    ctx.textBaseline = 'middle';
    SUB_ORDER.forEach((k, i) => {
      const yy = y + i * subRowH + 14;
      const v = scores.sub[k];
      const col = SUB_META[k].color;
      ctx.font = `700 19px ${SANS}`; ctx.fillStyle = '#d6e4f2'; ctx.textAlign = 'left';
      ctx.fillText(SUB_META[k].name, PAD, yy);
      const barX = PAD + 190;
      const barW = W - PAD * 2 - 190 - 70;
      ctx.fillStyle = 'rgba(120,150,180,0.18)';
      ctx.fillRect(barX, yy - 7, barW, 14);
      if (v != null) {
        ctx.fillStyle = col;
        ctx.fillRect(barX, yy - 7, (barW * clamp(v, 0, 100)) / 100, 14);
      }
      ctx.font = `800 22px ${MONO}`; ctx.fillStyle = v != null ? col : '#64748b'; ctx.textAlign = 'right';
      ctx.fillText(v != null ? String(Math.round(v)) : '—', W - PAD, yy);
    });
    ctx.textAlign = 'left';
  });
  addBlock(14, () => {});

  // coaching (top 4)
  addText('개선 제안', { font: `800 24px ${SANS}`, color: '#eaf6ff', gap: 10 });
  for (const c of coaching.slice(0, 5)) {
    const badge = { bad: '개선 필요', warn: '주의', tip: '팁', good: '강점' }[c.type] || c.type;
    const titleFont = `700 20px ${SANS}`;
    const bodyFont = `500 17px ${SANS}`;
    const tl = wrapLines(mc, `[${badge}] ${c.title}`, W - PAD * 2 - 28, titleFont);
    const bl = wrapLines(mc, c.body, W - PAD * 2 - 28, bodyFont).slice(0, 3);
    const bh = tl.length * 28 + bl.length * 24 + 26;
    const col = { bad: COLORS.crimson, warn: COLORS.amber, tip: COLORS.sky, good: COLORS.emerald }[c.type] || COLORS.cyan;
    addBlock(bh, (ctx, y) => {
      ctx.fillStyle = hexA(col, 0.08);
      ctx.fillRect(PAD, y + 4, W - PAD * 2, bh - 12);
      ctx.fillStyle = col;
      ctx.fillRect(PAD, y + 4, 4, bh - 12);
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.font = titleFont; ctx.fillStyle = '#eaf6ff';
      tl.forEach((ln, i) => ctx.fillText(ln, PAD + 18, y + 12 + i * 28));
      ctx.font = bodyFont; ctx.fillStyle = '#a9bdd1';
      const by = y + 12 + tl.length * 28 + 2;
      bl.forEach((ln, i) => ctx.fillText(ln, PAD + 18, by + i * 24));
    });
  }

  // transcript snippet
  if (stats.text.hasText) {
    addBlock(18, () => {});
    addText('내가 말한 답변 (Before)', { font: `800 24px ${SANS}`, color: '#eaf6ff', gap: 8 });
    const snip = stats.text.text.length > 420 ? `${stats.text.text.slice(0, 420)}…` : stats.text.text;
    addText(`“${snip}”`, { font: `500 17px ${SANS}`, color: '#a9bdd1', lineH: 27, gap: 18 });
  }

  // footer
  addBlock(52, (ctx, y) => {
    ctx.strokeStyle = 'rgba(120,150,180,0.2)';
    ctx.beginPath(); ctx.moveTo(PAD, y + 4); ctx.lineTo(W - PAD, y + 4); ctx.stroke();
    ctx.font = `500 15px ${MONO}`; ctx.fillStyle = '#5e7690'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText('100% 브라우저 내 로컬 분석 · 서버 전송 없음 · SPEECH & INTERVIEW COACH HUD', PAD, y + 16);
  });

  const totalH = blocks.reduce((a, b) => a + b.h, 0) + 24;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = Math.round(totalH);
  const ctx = canvas.getContext('2d');
  // background
  const bg = ctx.createLinearGradient(0, 0, 0, canvas.height);
  bg.addColorStop(0, '#0a111c');
  bg.addColorStop(1, '#070a0f');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, canvas.height);
  ctx.fillStyle = 'rgba(0,240,255,0.55)';
  ctx.fillRect(0, 0, W, 5);

  let y = 34;
  for (const b of blocks) {
    try { b.draw(ctx, y); } catch (e) { /* keep exporting */ }
    y += b.h;
  }

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) { toast('PNG 생성에 실패했습니다.'); return; }
  downloadBlob(blob, `interview-coach-report-${stampName()}.png`);
  toast('리포트 PNG를 저장했습니다.');
}

export { drawRadar, drawHistory };
