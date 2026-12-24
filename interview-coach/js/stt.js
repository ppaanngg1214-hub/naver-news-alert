// Korean Speech-to-Text wrapper around the browser's built-in Web Speech API
// (window.SpeechRecognition || window.webkitSpeechRecognition).
// Notes:
//  - Chrome/Edge's recognizer may contact the browser vendor's speech service;
//    this is the browser engine, not this app's server (there is no server).
//  - Safari / Firefox support varies; callers must handle 'unsupported' / 'error'.
//  - Only final results carry a confidence value (0..1); some browsers return 0.

export class SttEngine {
  constructor({ onFinal, onInterim, onStatus, getNow } = {}) {
    this.onFinal = onFinal || (() => {});
    this.onInterim = onInterim || (() => {});
    this.onStatus = onStatus || (() => {});
    this.getNow = getNow || (() => 0);
    this.rec = null;
    this.active = false;
    this.status = 'idle';
    this.lastError = null;
    this._interimT0 = null;
    this._restartTimer = 0;
    this._netFails = 0;
  }

  static isSupported() {
    return typeof window !== 'undefined' && !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  _setStatus(st, code) {
    this.status = st;
    this.lastError = code || null;
    this.onStatus(st, code || null);
  }

  start() {
    if (!SttEngine.isSupported()) {
      this._setStatus('unsupported');
      return false;
    }
    this.active = true;
    this._netFails = 0;
    this._interimT0 = null;
    this._spawn();
    return true;
  }

  _spawn() {
    if (!this.active) return;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    let rec;
    try {
      rec = new SR();
    } catch (e) {
      this.active = false;
      this._setStatus('error', 'init');
      return;
    }
    this.rec = rec;
    rec.lang = 'ko-KR';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      this._setStatus('listening');
    };

    rec.onresult = (ev) => {
      this._netFails = 0;
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        const alt = res[0];
        const txt = alt && alt.transcript ? alt.transcript.trim() : '';
        if (!txt) continue;
        if (res.isFinal) {
          const t1 = Math.max(0, this.getNow());
          const est = Math.min(t1, Math.max(0.4, txt.length * 0.13));
          const t0 = this._interimT0 != null ? Math.min(this._interimT0, Math.max(0, t1 - 0.25)) : Math.max(0, t1 - est);
          this._interimT0 = null;
          const conf = typeof alt.confidence === 'number' ? alt.confidence : 0;
          this.onFinal({ t0: Math.max(0, t0), t1, text: txt, confidence: conf, final: true });
        } else {
          if (this._interimT0 == null) {
            this._interimT0 = Math.max(0, this.getNow() - Math.min(3, txt.length * 0.13));
          }
          interim += (interim ? ' ' : '') + txt;
        }
      }
      this.onInterim(interim);
    };

    rec.onerror = (ev) => {
      const code = ev && ev.error ? ev.error : 'unknown';
      if (code === 'no-speech' || code === 'aborted') return; // onend handles restart
      if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture' || code === 'language-not-supported') {
        this.active = false; // fatal — do not loop
        this._setStatus('error', code);
        return;
      }
      if (code === 'network') {
        this._netFails += 1;
        if (this._netFails >= 3) {
          this.active = false;
          this._setStatus('network-off', code);
        } else {
          this._setStatus('network', code);
        }
        return;
      }
      this._setStatus('error', code);
    };

    rec.onend = () => {
      if (this.rec !== rec) return;
      if (!this.active) {
        this._setStatus('stopped');
        return;
      }
      // Chrome ends recognition after a short silence — restart automatically.
      clearTimeout(this._restartTimer);
      const delay = this._netFails > 0 ? 3500 : 250;
      this._restartTimer = setTimeout(() => {
        if (this.active) this._spawn();
      }, delay);
    };

    try {
      rec.start();
      this._setStatus('listening');
    } catch (e) {
      if (!/already started/i.test(String(e && e.message))) {
        clearTimeout(this._restartTimer);
        this._restartTimer = setTimeout(() => { if (this.active) this._spawn(); }, 400);
      }
    }
  }

  stop() {
    this.active = false;
    clearTimeout(this._restartTimer);
    return new Promise((resolve) => {
      const rec = this.rec;
      if (!rec) {
        this._setStatus('stopped');
        resolve();
        return;
      }
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this._setStatus('stopped');
        resolve();
      };
      const prevEnd = rec.onend;
      rec.onend = (ev) => {
        try { if (prevEnd) prevEnd(ev); } catch (e) { /* noop */ }
        finish();
      };
      try { rec.stop(); } catch (e) { finish(); }
      setTimeout(finish, 700);
    });
  }

  abort() {
    this.active = false;
    clearTimeout(this._restartTimer);
    try { if (this.rec) this.rec.abort(); } catch (e) { /* noop */ }
    this.rec = null;
    this._setStatus('stopped');
  }
}
