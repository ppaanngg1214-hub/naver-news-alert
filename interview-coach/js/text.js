// Korean transcript analysis: tokenizing, filler / hedge / number detection,
// answer-structure (PREP / STAR) signals and HTML highlighting helpers.

import {
  FILLER_WORDS, FILLER_ELONG_RE, HEDGE_PATTERNS, CONCLUSION_MARKERS, STRUCTURE_MARKERS,
  NUMBER_UNITS, STOPWORDS, LOW_CONF,
} from './config.js';
import { escHtml, clamp01 } from './utils.js';

const FILLER_SET = new Set(FILLER_WORDS);
const STOP_SET = new Set(STOPWORDS);
const TOKEN_RE = /[가-힣A-Za-z0-9]+|[^\s가-힣A-Za-z0-9]+|\s+/g;
const WORD_RE = /[가-힣A-Za-z0-9]+/g;
const NUM_RE = new RegExp(`\\d+(?:[.,]\\d+)?\\s*(?:${NUMBER_UNITS})?`, 'g');
const NUM_WORD_RE = /(?:절반|두\s*배|세\s*배|반으로|배로|두배|세배)/g;

export function isFillerToken(tok) {
  if (!tok) return false;
  if (FILLER_SET.has(tok)) return true;
  return FILLER_ELONG_RE.test(tok);
}

export function countSyllables(text) {
  if (!text) return 0;
  const hangul = (text.match(/[\uAC00-\uD7A3]/g) || []).length;
  const digits = (text.match(/[0-9]/g) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  return hangul + digits + Math.ceil(latin / 2);
}

// tokens with positions (used for HTML highlighting & word timing)
export function tokenize(text) {
  const out = [];
  let m;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(text)) !== null) {
    const raw = m[0];
    const isWord = /^[가-힣A-Za-z0-9]+$/.test(raw);
    out.push({ text: raw, index: m.index, isWord });
  }
  return out;
}

export function wordsOf(text) {
  return text ? (text.match(WORD_RE) || []) : [];
}

// Inline highlight: amber = 추임새/군더더기, crimson = 저신뢰도(인식 모호) 단어
export function buildHighlightHtml(text, confidence) {
  if (!text) return '';
  const low = typeof confidence === 'number' && confidence > 0 && confidence < LOW_CONF;
  let html = '';
  let m;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(text)) !== null) {
    const raw = m[0];
    const isWord = /^[가-힣A-Za-z0-9]+$/.test(raw);
    if (!isWord) {
      html += escHtml(raw);
      continue;
    }
    const filler = isFillerToken(raw);
    const cls = [];
    if (filler) cls.push('hl-filler');
    if (low) cls.push('hl-low');
    if (cls.length) {
      const title = low
        ? `AI가 헷갈린 발음/단어 · 인식 신뢰도 ${Math.round(confidence * 100)}%`
        : '추임새/군더더기';
      html += `<span class="${cls.join(' ')}" title="${title}">${escHtml(raw)}</span>`;
    } else {
      html += escHtml(raw);
    }
  }
  return html;
}

// ── fillers ──────────────────────────────────────────────────────
export function extractFillers(text) {
  const counts = new Map();
  const words = wordsOf(text);
  for (const w of words) {
    let key = null;
    if (FILLER_SET.has(w)) key = w;
    else if (FILLER_ELONG_RE.test(w) && w.length > 0) key = w;
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  // normalise elongations so "음~"/"음음" count under "음"
  const merged = new Map();
  for (const [k, v] of counts.entries()) {
    const base = FILLER_ELONG_RE.test(k) ? k[0] : k;
    merged.set(base, (merged.get(base) || 0) + v);
  }
  const list = Array.from(merged.entries())
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
  const total = list.reduce((a, b) => a + b.count, 0);
  return { total, counts: list };
}

// ── hedges (추정·확신 부족 어조) ──────────────────────────────────
export function extractHedges(text) {
  const items = [];
  let total = 0;
  for (const p of HEDGE_PATTERNS) {
    const re = new RegExp(p.source, 'g');
    const hits = text.match(re);
    if (hits && hits.length) {
      items.push({ label: p.label, count: hits.length });
      total += hits.length;
    }
  }
  items.sort((a, b) => b.count - a.count);
  return { total, items };
}

// ── numbers / achievements ───────────────────────────────────────
export function findNumbers(text) {
  const out = [];
  let m;
  NUM_RE.lastIndex = 0;
  while ((m = NUM_RE.exec(text)) !== null) {
    const s = m[0].trim();
    if (!s) continue;
    // skip digits embedded in Latin tokens such as "B2B"
    const start = m.index;
    const end = start + m[0].length;
    const prev = start > 0 ? text[start - 1] : '';
    const next = end < text.length ? text[end] : '';
    if (/[A-Za-z0-9]/.test(prev)) continue;
    if (/[A-Za-z]/.test(next)) continue;
    out.push(s);
  }
  NUM_WORD_RE.lastIndex = 0;
  while ((m = NUM_WORD_RE.exec(text)) !== null) out.push(m[0].replace(/\s+/g, ' '));
  return out;
}

// ── sentences ────────────────────────────────────────────────────
export function splitSentences(text) {
  if (!text) return [];
  const out = [];
  let cur = '';
  for (const ch of text) {
    cur += ch;
    if (ch === '.' || ch === '!' || ch === '?' || ch === '。') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    }
  }
  if (cur.trim()) out.push(cur.trim());
  // filter punctuation-only fragments
  return out.filter((s) => /[가-힣A-Za-z0-9]/.test(s));
}

// ── repetition ───────────────────────────────────────────────────
export function repetitionStats(text) {
  const PARTICLE_RE = /(?:에서|으로|들은|들을|에게|부터|까지|을|를|은|는|이|가|에|의|로|와|과|도|만)$/;
  const tokens = wordsOf(text)
    .map((w) => w.replace(/[0-9]+/g, ''))
    .map((w) => w.replace(PARTICLE_RE, ''))
    .filter((w) => w.length >= 2 && !STOP_SET.has(w) && !isFillerToken(w) && !/^[A-Za-z]+$/.test(w));
  const counts = new Map();
  for (const t of tokens) counts.set(t, (counts.get(t) || 0) + 1);
  let topWord = null;
  let maxFreq = 0;
  for (const [w, c] of counts.entries()) {
    if (c > maxFreq || (c === maxFreq && topWord && w.length > topWord.length)) {
      topWord = w;
      maxFreq = c;
    }
  }
  return {
    contentWordCount: tokens.length,
    uniqueWordCount: counts.size,
    topWord,
    maxFreq,
    lexicalDiversity: tokens.length ? counts.size / tokens.length : null,
  };
}

// ── answer structure (PREP / STAR) ───────────────────────────────
export function analyzeStructure(text) {
  const sentences = splitSentences(text);
  const firstZone = sentences.slice(0, 2).join(' ');
  let conclusionMarker = null;
  for (const mk of CONCLUSION_MARKERS) {
    if (firstZone.includes(mk)) { conclusionMarker = mk; break; }
  }
  const stars = {};
  const starMatched = {};
  let starHitCount = 0;
  for (const cat of Object.keys(STRUCTURE_MARKERS)) {
    const hits = STRUCTURE_MARKERS[cat].filter((mk) => text.includes(mk));
    stars[cat] = hits.length;
    starMatched[cat] = hits.slice(0, 3);
    if (hits.length) starHitCount += 1;
  }
  const numbers = findNumbers(text);
  const rep = repetitionStats(text);
  return {
    sentences,
    sentenceCount: sentences.length,
    conclusionFirst: !!conclusionMarker,
    conclusionMarker,
    stars,
    starMatched,
    starHitCount,
    starTotal: Object.keys(STRUCTURE_MARKERS).length,
    numbers,
    numberCount: numbers.length,
    ...rep,
  };
}

// word-level timings for filler bursts & timeline events
export function transcriptWordTimings(transcript) {
  const out = [];
  for (const seg of transcript || []) {
    const text = seg.text || '';
    const words = wordsOf(text);
    if (!words.length) continue;
    const t0 = Number.isFinite(seg.t0) ? seg.t0 : 0;
    const t1 = Number.isFinite(seg.t1) && seg.t1 > t0 ? seg.t1 : t0 + words.length * 0.28;
    const totalChars = words.reduce((a, w) => a + w.length + 1, 0);
    let acc = 0;
    const low = typeof seg.confidence === 'number' && seg.confidence > 0 && seg.confidence < LOW_CONF;
    for (const w of words) {
      const mid = (acc + (w.length + 1) / 2) / totalChars;
      acc += w.length + 1;
      out.push({
        t: t0 + (t1 - t0) * mid,
        text: w,
        filler: isFillerToken(w),
        lowConf: low,
        confidence: seg.confidence || 0,
      });
    }
  }
  return out;
}

// full merged text analysis for one transcript array
export function analyzeTranscript(transcript) {
  const segs = (transcript || []).filter((s) => s && s.text && s.text.trim());
  const fullText = segs.map((s) => s.text.trim()).join(' ');
  const hasText = fullText.length > 0;
  const syllableCount = countSyllables(fullText);
  const wordCount = wordsOf(fullText).length;

  // confidence: only final segments with a positive numeric confidence count.
  // (Web Speech API returns 0 on interim results, and some browsers never provide it.)
  let confSyll = 0;
  let confWeighted = 0;
  const confSegments = [];
  const lowConfSegments = [];
  for (const s of segs) {
    const c = typeof s.confidence === 'number' && s.confidence > 0 ? s.confidence : null;
    if (c == null) continue;
    const syl = Math.max(1, countSyllables(s.text));
    confSyll += syl;
    confWeighted += c * syl;
    confSegments.push({ t0: s.t0 || 0, t1: s.t1 || 0, text: s.text, confidence: c, syllables: syl });
    if (c < LOW_CONF) {
      lowConfSegments.push({ t0: s.t0 || 0, t1: s.t1 || 0, text: s.text, confidence: c, syllables: syl });
    }
  }
  const confidenceAvailable = confSegments.length > 0;
  const meanConfidence = confidenceAvailable ? confWeighted / confSyll : null;
  const lowConfSyll = lowConfSegments.reduce((a, b) => a + b.syllables, 0);
  const lowConfShare = confidenceAvailable && syllableCount ? lowConfSyll / syllableCount : 0;

  const fillers = extractFillers(fullText);
  const hedges = extractHedges(fullText);
  const structure = hasText ? analyzeStructure(fullText) : null;
  const wordTimings = transcriptWordTimings(segs);

  return {
    hasText,
    text: fullText,
    segmentCount: segs.length,
    syllableCount,
    wordCount,
    confidenceAvailable,
    meanConfidence,
    confSegments,
    lowConfSegments,
    lowConfShare,
    lowConfSyll,
    fillers: {
      total: fillers.total,
      counts: fillers.counts,
      share: wordCount ? fillers.total / wordCount : 0,
    },
    hedges,
    structure,
    wordTimings,
  };
}

// Remove standalone filler tokens from a sentence and tidy punctuation.
export function stripFillers(sentence) {
  if (!sentence) return '';
  const toks = tokenize(sentence);
  const kept = [];
  for (const tk of toks) {
    if (tk.isWord && isFillerToken(tk.text)) continue;
    kept.push(tk.text);
  }
  let out = kept.join('');
  out = out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/([,])\s*([,.!?])/g, '$2')
    .replace(/,{2,}/g, ',')
    .replace(/^[\s,]+/, '')
    .trim();
  return out;
}

export function clampScore(v) {
  return clamp01(v) * 100;
}
