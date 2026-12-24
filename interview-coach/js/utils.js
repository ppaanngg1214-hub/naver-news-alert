// Shared math / formatting / DOM helpers (zero dependencies)

export const TAU = Math.PI * 2;
export const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const expSmooth = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
export const rand = (a, b) => a + (b - a) * Math.random();
export const deg = (r) => (r * 180) / Math.PI;
export const rad = (d) => (d * Math.PI) / 180;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function mean(arr) {
  if (!arr || !arr.length) return null;
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
}

export function std(arr) {
  if (!arr || arr.length < 2) return 0;
  const m = mean(arr);
  let s = 0;
  for (let i = 0; i < arr.length; i++) {
    const d = arr[i] - m;
    s += d * d;
  }
  return Math.sqrt(s / arr.length);
}

export function weightedMean(values, weights) {
  let sv = 0;
  let sw = 0;
  for (let i = 0; i < values.length; i++) {
    const w = weights[i] || 0;
    sv += values[i] * w;
    sw += w;
  }
  return sw ? sv / sw : null;
}

// ── time / number formatting ─────────────────────────────────────
export const pad2 = (n) => String(Math.floor(n)).padStart(2, '0');

export function fmtMMSS(sec) {
  sec = Math.max(0, sec || 0);
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${pad2(m)}:${pad2(s)}`;
}

export function fmtElapsed(sec, dec = 1) {
  sec = Math.max(0, sec || 0);
  const m = Math.floor(sec / 60);
  const whole = Math.floor(sec % 60);
  if (dec <= 0) return `T+${pad2(m)}:${pad2(whole)}`;
  const frac = Math.floor((sec - Math.floor(sec)) * Math.pow(10, dec));
  return `T+${pad2(m)}:${pad2(whole)}.${String(frac).padStart(dec, '0')}`;
}

export function fmtDateTime(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}. ${pad2(d.getMonth() + 1)}. ${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function stampName(date = new Date()) {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

export const pct = (v) => (v == null || isNaN(v) ? '—' : `${Math.round(v * 100)}%`);
export const one = (v, d = 1) => (v == null || isNaN(v) ? '—' : Number(v).toFixed(d));

// ── colors ───────────────────────────────────────────────────────
export const COLORS = {
  cyan: '#00f0ff',
  purple: '#a855f7',
  amber: '#f59e0b',
  emerald: '#22c55e',
  crimson: '#ef4444',
  teal: '#2dd4bf',
  rose: '#fb7185',
  sky: '#38bdf8',
  white: '#eaf6ff',
};

export function hexA(hex, alpha) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

// ── HTML escaping ────────────────────────────────────────────────
export function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── downloads ────────────────────────────────────────────────────
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function downloadText(text, filename, mime = 'application/json') {
  downloadBlob(new Blob([text], { type: `${mime};charset=utf-8` }), filename);
}

export function safeFileName(s) {
  return String(s || 'report').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').slice(0, 48);
}

// ── clipboard ────────────────────────────────────────────────────
export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { /* fall through to legacy path */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (e) {
    return false;
  }
}

// ── toast ────────────────────────────────────────────────────────
let toastTimer = 0;
export function toast(msg, ms = 2600) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

export function sleep(ms) {
  return new Promise((res) => setTimeout(res, ms));
}
