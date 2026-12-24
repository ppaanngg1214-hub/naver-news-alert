// Thin MediaRecorder wrapper: records the live camera+mic stream locally into
// a WebM / MP4 blob so the report can replay the session and download the file.

export class Recorder {
  static isSupported() {
    return typeof window !== 'undefined' && typeof window.MediaRecorder !== 'undefined';
  }

  static pickMime() {
    if (!Recorder.isSupported()) return '';
    const cands = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4',
    ];
    for (const m of cands) {
      try {
        if (MediaRecorder.isTypeSupported(m)) return m;
      } catch (e) { /* keep trying */ }
    }
    return '';
  }

  constructor() {
    this.rec = null;
    this.chunks = [];
    this.mime = '';
    this.active = false;
  }

  start(stream) {
    if (!Recorder.isSupported()) return false;
    this._discardInternal();
    this.chunks = [];
    this.mime = Recorder.pickMime();
    try {
      this.rec = this.mime
        ? new MediaRecorder(stream, { mimeType: this.mime, videoBitsPerSecond: 2200000 })
        : new MediaRecorder(stream);
    } catch (e) {
      try {
        this.rec = new MediaRecorder(stream);
        this.mime = this.rec.mimeType || 'video/webm';
      } catch (e2) {
        this.rec = null;
        return false;
      }
    }
    this.rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
    };
    try {
      this.rec.start(1000);
    } catch (e) {
      this.rec = null;
      return false;
    }
    this.active = true;
    return true;
  }

  restart(stream) {
    this._discardInternal();
    return this.start(stream);
  }

  _discardInternal() {
    try {
      if (this.rec && this.rec.state !== 'inactive') {
        this.rec.onstop = null;
        this.rec.ondataavailable = null;
        this.rec.stop();
      }
    } catch (e) { /* noop */ }
    this.rec = null;
    this.chunks = [];
    this.active = false;
  }

  discard() {
    this._discardInternal();
  }

  stop() {
    return new Promise((resolve) => {
      const rec = this.rec;
      if (!rec || rec.state === 'inactive') {
        this.active = false;
        resolve(null);
        return;
      }
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.active = false;
        const mimeFull = rec.mimeType || this.mime || 'video/webm';
        const blob = this.chunks.length ? new Blob(this.chunks, { type: mimeFull.split(';')[0] }) : null;
        this.chunks = [];
        this.rec = null;
        resolve(blob && blob.size > 0 ? { blob, mime: blob.type } : null);
      };
      rec.onstop = finish;
      rec.onerror = finish;
      try { rec.stop(); } catch (e) { finish(); }
      setTimeout(finish, 1800);
    });
  }
}
