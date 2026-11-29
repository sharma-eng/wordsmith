import { RecordingStore } from './recording-store.mjs';

export function recordingMime(audio, Recorder = globalThis.MediaRecorder) {
  const types = audio ? ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm'] : ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/mp4', 'video/webm'];
  return types.find(type => Recorder?.isTypeSupported?.(type)) || '';
}
export function recordingClock(ms) { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`; }
export function recordingFilename(meta, suffix = '') { return 'spoken-' + new Date(meta.created).toISOString().slice(0, 19).replace(/[:T]/g, '-') + suffix + (meta.mime.startsWith('video/mp4') ? '.mp4' : '.webm'); }

export class SessionRecorder {
  constructor({ stage, svg, getTitle, getTheme, onState = () => {}, store = new RecordingStore() }) {
    Object.assign(this, { stage, svg, getTitle, getTheme, onState, store }); this.state = 'idle'; this.muted = false;
  }
  get active() { return ['starting', 'recording', 'stopping'].includes(this.state); }
  get hasAudio() { return !!this.microphone?.getAudioTracks().some(t => t.readyState === 'live'); }
  emit(state = this.state, extra = {}) { this.state = state; this.onState({ state, elapsed: this.started ? performance.now() - this.started : 0, muted: this.muted, persistent: this.store.persistent, ...extra }); }
  setMuted(muted) { this.muted = !!muted; for (const t of this.microphone?.getAudioTracks() || []) t.enabled = !this.muted; }
  async start({ audio = true } = {}) {
    if (this.active) return;
    if (!globalThis.MediaRecorder || !HTMLCanvasElement.prototype.captureStream || !recordingMime(audio)) throw Error('Recording is unavailable in this browser. Try current Chrome, Edge or Safari.');
    this.started = 0; this.emit('starting');
    try {
      // This is called only by the explicit Record button. Permission denial
      // never silently produces a video labelled as having voice audio.
      if (audio) this.microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false });
      if (audio && !this.microphone.getAudioTracks().length) throw Error('No microphone audio is available. Choose Canvas only or reconnect your microphone.');
      if (this.state !== 'starting') { this.cleanup(); return; }
      await this.stage()?.initializing; await document.fonts?.ready;
      this.output = document.createElement('canvas'); this.output.width = 1920; this.output.height = 1080; this.context = this.output.getContext('2d', { alpha: false });
      this.drawing = document.createElement('canvas'); this.drawing.width = 1920; this.drawing.height = 1080; this.drawingContext = this.drawing.getContext('2d');
      this.started = performance.now(); this.lastTick = 0; this.lastFrame = -1000; this.changed = true; this.error = ''; this.frames = 0;
      const mime = recordingMime(audio);
      this.meta = await this.store.begin({ id: crypto.randomUUID(), created: Date.now(), title: this.getTitle(), mime, audio, state: 'recording', duration: 0, width: 1920, height: 1080 });
      this.stream = this.output.captureStream(30); for (const t of this.microphone?.getAudioTracks() || []) this.stream.addTrack(t);
      this.recorder = new MediaRecorder(this.stream, { mimeType: mime, videoBitsPerSecond: 6000000, ...(audio ? { audioBitsPerSecond: 128000 } : {}) });
      this.meta.mime = this.recorder.mimeType || mime;
      this.recorder.ondataavailable = event => { if (event.data.size) this.store.append(this.meta, 'video', event.data, performance.now() - this.started).catch(error => this.stop(error.message)); };
      this.recorder.onerror = event => this.stop(event.error?.message || 'The browser interrupted recording.');
      this.done = new Promise(resolve => { this.resolveDone = resolve; });
      this.recorder.onstop = () => this.finish();
      const stage = this.stage();
      this.unsubscribe = stage?.subscribeFrame?.(source => this.copyNative(source));
      this.observer = new MutationObserver(() => { if (!this.stage()?.ready) this.fallbackDirty = true; }); this.observer.observe(this.svg, { subtree: true, childList: true, attributes: true, characterData: true });
      this.fallbackDirty = true; this.setMuted(this.muted); this.compose(); this.recorder.start(1000); this.emit('recording');
      stage?.update(0);
      const tick = now => {
        if (this.state !== 'recording') return;
        try {
        if (now - this.lastTick >= 30) {
          this.lastTick = now;
          if (!this.stage()?.ready && this.fallbackDirty) this.copySVG();
          this.compose();
          if (this.changed && now - this.lastFrame >= 250 && !this.capturingFrame) this.captureFrame();
          this.emit();
          if (now - this.started >= 60 * 60 * 1000) { this.stop('One-hour recording saved. Start another to continue.'); return; }
        }
        this.animation = requestAnimationFrame(tick);
        } catch (error) { void this.stop(error.message || 'Drawing capture was interrupted.'); }
      };
      this.animation = requestAnimationFrame(tick);
      this.budgetTimer = setTimeout(() => this.stop('One-hour recording saved. Start another to continue.'), 60 * 60 * 1000);
      this.beforeUnload = event => { event.preventDefault(); event.returnValue = ''; }; window.addEventListener('beforeunload', this.beforeUnload);
      for (const t of this.microphone?.getAudioTracks() || []) t.addEventListener('ended', () => { if (this.state === 'recording') this.stop('Microphone disconnected. Your recording is saved.'); });
      return this.meta;
    } catch (error) {
      this.cleanup(); this.emit('idle', { error: error.name === 'NotAllowedError' ? 'Allow microphone access, or choose Canvas only.' : error.message || 'Could not start recording.' }); throw error;
    }
  }
  copyNative(source) {
    if (this.state !== 'recording' || !source?.width || !source?.height) return;
    const c = this.drawingContext, scale = Math.min(1816 / source.width, 880 / source.height), w = source.width * scale, h = source.height * scale;
    // Called synchronously immediately after Pixi renders, before WebGL clears
    // its buffer. Idle frames retain this copy; no preserveDrawingBuffer cost.
    c.clearRect(0, 0, 1920, 1080); c.drawImage(source, (1920 - w) / 2, 120 + (880 - h) / 2, w, h); this.changed = true;
  }
  async copySVG() {
    if (this.fallbackBusy) return; this.fallbackBusy = true; this.fallbackDirty = false;
    let url;
    try {
      const svg = this.svg.cloneNode(true); svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); svg.setAttribute('width', '1816'); svg.setAttribute('height', '880');
      url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
      const image = new Image(); image.src = url; await image.decode();
      if (this.state === 'recording' && !this.stage()?.ready) this.copyNative(image);
    } catch { this.error = 'Some fallback drawing frames could not be captured.'; }
    finally { if (url) URL.revokeObjectURL(url); this.fallbackBusy = false; }
  }
  compose() {
    const c = this.context, dark = this.getTheme() === 'dark';
    c.fillStyle = dark ? '#151b1e' : '#f7f5f0'; c.fillRect(0, 0, 1920, 1080); c.drawImage(this.drawing, 0, 0);
    c.fillStyle = dark ? '#e1e8e5' : '#302f2a'; c.font = '42px "Instrument Serif", Georgia, serif'; c.fillText('spoken.', 52, 69);
    c.font = '21px "DM Sans", sans-serif'; c.fillText((this.getTitle() || 'A thought, in progress.').slice(0, 100), 245, 65, 1500);
    c.fillStyle = dark ? '#9ba8a8' : '#89867f'; c.font = '16px "DM Mono", monospace'; c.fillText(this.meta?.audio ? this.muted ? 'MIC MUTED' : 'VOICE + CANVAS' : 'CANVAS RECORDING', 52, 1040); c.textAlign = 'right'; c.fillText(recordingClock(performance.now() - this.started), 1868, 1040); c.textAlign = 'left';
  }
  captureFrame() {
    this.capturingFrame = true; this.changed = false; this.lastFrame = performance.now(); const at = this.lastFrame - this.started;
    this.framePending = new Promise(resolve => this.output.toBlob(resolve, 'image/jpeg', .88)).then(async blob => { if (blob) { await this.store.append(this.meta, 'frame', blob, at); this.frames++; } }).catch(error => { void this.stop(error.message); }).finally(() => { this.capturingFrame = false; });
  }
  async stop(reason = '') {
    if (this.state === 'starting') { this.state = 'idle'; this.cleanup(); this.emit('idle'); return; }
    if (this.state !== 'recording') return this.done;
    this.error = reason || this.error; this.meta.duration = performance.now() - this.started; this.meta.title = this.getTitle();
    this.compose(); this.emit('stopping'); cancelAnimationFrame(this.animation);
    if (this.recorder.state !== 'inactive') this.recorder.stop(); else this.finish();
    for (const t of this.microphone?.getTracks() || []) t.stop();
    return this.done;
  }
  async finish() {
    if (this.finishing) return; this.finishing = true;
    this.meta.duration ||= performance.now() - this.started;
    await this.framePending;
    try { this.compose(); const last = await new Promise(resolve => this.output.toBlob(resolve, 'image/jpeg', .88)); if (last) await this.store.append(this.meta, 'frame', last, this.meta.duration); } catch (error) { this.error ||= error.message; }
    await this.store.pending;
    this.meta.state = this.error ? 'interrupted' : 'complete'; this.meta.ended = Date.now(); await this.store.save(this.meta);
    const meta = this.meta, error = this.error; this.cleanup(); this.finishing = false; this.emit('ready', { meta, error }); this.resolveDone?.(meta);
  }
  cleanup() {
    cancelAnimationFrame(this.animation); clearTimeout(this.budgetTimer); this.unsubscribe?.(); this.unsubscribe = null; this.observer?.disconnect();
    for (const t of this.stream?.getTracks() || []) t.stop(); for (const t of this.microphone?.getTracks() || []) t.stop(); this.microphone = null;
    if (this.beforeUnload) window.removeEventListener('beforeunload', this.beforeUnload);
  }
  async timelapse(meta, { speed = 8, signal, onProgress = () => {} } = {}) {
    const frames = await this.store.parts(meta.id, 'frame'); if (!frames.length) throw Error('No timelapse frames were saved.');
    const output = document.createElement('canvas'); output.width = meta.width; output.height = meta.height; const context = output.getContext('2d', { alpha: false });
    const stream = output.captureStream(30), mime = recordingMime(false), recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6000000 }), chunks = [];
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    const ended = new Promise((resolve, reject) => { recorder.onstop = resolve; recorder.onerror = e => reject(e.error || Error('Timelapse export failed.')); });
    let bitmap, index = -1;
    const draw = async i => { const next = await createImageBitmap(frames[i].blob); bitmap?.close(); bitmap = next; context.drawImage(bitmap, 0, 0, output.width, output.height); index = i; };
    try {
      await draw(0); recorder.start(1000); const start = performance.now(), duration = Math.max(1000, meta.duration || frames.at(-1).at) / speed;
      while (performance.now() - start < duration) {
        if (signal?.aborted) throw new DOMException('Timelapse cancelled.', 'AbortError');
        const elapsed = performance.now() - start, sourceTime = elapsed * speed; let next = Math.max(0, index);
        while (next + 1 < frames.length && frames[next + 1].at <= sourceTime) next++;
        if (next !== index) await draw(next);
        onProgress(Math.min(.99, elapsed / duration)); await new Promise(resolve => requestAnimationFrame(resolve));
      }
      await draw(frames.length - 1); await new Promise(resolve => setTimeout(resolve, 80)); recorder.stop(); await ended; onProgress(1);
      return { blob: new Blob(chunks, { type: recorder.mimeType || mime }), mime: recorder.mimeType || mime };
    } finally { if (recorder.state !== 'inactive') recorder.stop(); bitmap?.close(); for (const t of stream.getTracks()) t.stop(); }
  }
}
