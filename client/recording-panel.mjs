import { SessionRecorder, recordingClock, recordingFilename } from './session-recorder.mjs';

export class RecordingPanel {
  constructor({ onAudioStarted = () => {}, onChange = () => {}, onEvent = () => {}, ...options }) {
    this.onAudioStarted = onAudioStarted; this.onChange = onChange; this.onEvent = onEvent;
    this.recorder = new SessionRecorder({ ...options, onState: state => this.render(state) });
    this.button = document.getElementById('record-session'); this.audio = document.getElementById('recording-audio');
    this.button.onclick = async () => {
      if (this.recorder.active) { await this.recorder.stop(); return; }
      try { const meta = await this.recorder.start({ audio: this.audio.value !== 'silent' }); if (meta) { this.onEvent('started'); if (meta.audio) this.onAudioStarted(); } } catch {}
    };
    document.getElementById('make-timelapse').onclick = () => this.exportTimelapse();
    document.getElementById('cancel-timelapse').onclick = () => this.exporting?.abort();
    document.getElementById('play-recording').onclick = () => { const video = document.getElementById('recording-preview'); video.hidden = !video.hidden; if (video.hidden) video.pause(); };
    document.getElementById('saved-recordings').addEventListener('toggle', () => { if (document.getElementById('saved-recordings').open) this.loadSaved(); });
    const supported = !!globalThis.MediaRecorder && !!globalThis.HTMLCanvasElement?.prototype.captureStream;
    this.supported = supported;
    if (!supported) { this.button.disabled = true; document.getElementById('recording-status').textContent = 'Recording needs current Chrome, Edge or Safari.'; }
    this.loadSaved();
  }
  setMuted(value) { this.recorder.setMuted(value); }
  render({ state, elapsed, meta, error, persistent, muted }) {
    const key = [state, Math.floor(elapsed / 1000), meta?.id, error, persistent, muted].join('|'); if (key === this.lastRender) return; this.lastRender = key;
    const busy = ['starting', 'recording', 'stopping'].includes(state), capturing = state === 'recording';
    this.button.textContent = state === 'starting' ? 'Opening mic…' : state === 'stopping' ? 'Saving…' : capturing ? 'Finish recording' : 'Record session';
    this.button.disabled = ['starting', 'stopping'].includes(state) || !!this.exporting;
    this.button.setAttribute('aria-pressed', String(capturing)); this.audio.disabled = busy;
    document.getElementById('recording-section').dataset.state = state;
    document.getElementById('recording-time').textContent = busy ? recordingClock(elapsed) : '';
    document.getElementById('recording-status').textContent = error || (capturing ? this.recorder.meta?.audio ? muted ? 'Recording canvas · microphone muted' : 'Recording voice + canvas' : 'Recording canvas · no audio' : state === 'stopping' ? 'Finishing your video…' : state === 'ready' ? persistent ? 'Saved on this device. Ready to download.' : 'Ready to download. Keep this tab open.' : 'Voice + canvas. Saved only on this device.');
    document.getElementById('recording-result').hidden = busy || !this.selected;
    if (state === 'ready' && meta) { this.onEvent('finished'); this.select(meta); this.loadSaved(); }
    this.onChange();
  }
  async loadSaved() {
    try {
      const sessions = await this.recorder.store.list(), list = document.getElementById('recording-history'); list.replaceChildren();
      document.getElementById('saved-recordings').hidden = !sessions.length;
      for (const meta of sessions) {
        const row = document.createElement('div'), open = document.createElement('button'), remove = document.createElement('button'); row.className = 'recording-history-row';
        open.textContent = `${new Date(meta.created).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} · ${recordingClock(meta.duration || 0)}${meta.state === 'recording' ? ' · recovered' : ''}`;
        open.onclick = () => this.select(meta); remove.textContent = 'Delete'; remove.setAttribute('aria-label', 'Delete saved recording from ' + new Date(meta.created).toLocaleString());
        remove.onclick = async () => { if (this.recorder.active || this.exporting) return; try { await this.recorder.store.remove(meta.id); if (this.selected?.id === meta.id) { this.selected = null; if (this.videoURL) URL.revokeObjectURL(this.videoURL); document.getElementById('recording-preview').pause(); document.getElementById('recording-preview').removeAttribute('src'); document.getElementById('recording-result').hidden = true; } await this.loadSaved(); } catch { document.getElementById('recording-status').textContent = 'Could not remove that recording. Try again.'; } };
        row.append(open, remove); list.append(row);
      }
      if (!this.selected && !this.recorder.active && sessions[0]) await this.select(sessions[0]);
    } catch { /* Recording can still run with the bounded in-memory fallback. */ }
  }
  async select(meta) {
    if (this.recorder.active || this.exporting) return;
    const selection = this.selection = (this.selection || 0) + 1, blob = await this.recorder.store.video(meta); if (selection !== this.selection) return;
    this.selected = meta; if (this.videoURL) URL.revokeObjectURL(this.videoURL); if (this.timelapseURL) URL.revokeObjectURL(this.timelapseURL);
    this.videoURL = URL.createObjectURL(blob);
    const download = document.getElementById('download-recording'); download.href = this.videoURL; download.download = recordingFilename(meta); download.textContent = `Download ${meta.audio ? 'voice + canvas' : 'canvas video'}`;
    const video = document.getElementById('recording-preview'); video.pause(); video.src = this.videoURL; video.hidden = true;
    document.getElementById('recording-result').hidden = false; document.getElementById('download-timelapse').hidden = true; document.getElementById('make-timelapse').hidden = !(meta.counts?.frame);
    document.getElementById('recording-status').textContent = `${recordingClock(meta.duration || 0)} · ${meta.state === 'recording' ? 'Recovered from this device' : 'Saved on this device'}${this.recorder.error ? ' · ' + this.recorder.error : ''}`;
  }
  async exportTimelapse() {
    if (!this.selected || this.exporting || this.recorder.active) return;
    this.exporting = new AbortController(); this.button.disabled = true; const button = document.getElementById('make-timelapse'), cancel = document.getElementById('cancel-timelapse'); cancel.hidden = false; button.disabled = true;
    try {
      const result = await this.recorder.timelapse(this.selected, { signal: this.exporting.signal, onProgress: p => { button.textContent = `Creating 8× · ${Math.round(p * 100)}%`; } });
      if (this.timelapseURL) URL.revokeObjectURL(this.timelapseURL); this.timelapseURL = URL.createObjectURL(result.blob);
      const link = document.getElementById('download-timelapse'); link.href = this.timelapseURL; link.download = recordingFilename({ ...this.selected, mime: result.mime }, '-8x'); link.hidden = false;
      button.hidden = true;
    } catch (error) { if (error.name !== 'AbortError') document.getElementById('recording-status').textContent = error.message; }
    finally { this.exporting = null; this.button.disabled = !this.supported; button.disabled = false; button.textContent = 'Create silent 8× timelapse'; cancel.hidden = true; }
  }
}
