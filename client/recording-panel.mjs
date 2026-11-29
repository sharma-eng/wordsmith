import { SessionRecorder, recordingClock, recordingFilename } from './session-recorder.mjs';
function getRecordingButtonLabel(state) {
  const labels = {
    starting: 'Opening mic…',
    recording: 'Finish recording',
    stopping: 'Saving…',
  };
  return labels[state] || 'Record session';
}
function getRecordingStatusMessage({ state, error, persistent, muted, hasVoice }) {
  if (error) return error;
  if (state === 'recording') {
    if (!hasVoice) return 'Recording canvas · no audio';
    return muted ? 'Recording canvas · microphone muted' : 'Recording voice + canvas';
  }
  if (state === 'stopping') return 'Finishing your video…';
  if (state === 'ready') {
    return persistent
      ? 'Saved on this device. Ready to download.'
      : 'Ready to download. Keep this tab open.';
  }
  return 'Voice + canvas. Saved only on this device.';
}
export class RecordingPanel {
  constructor({ onAudioStarted = () => {}, onChange = () => {}, onEvent = () => {}, ...options }) {
    this.onAudioStarted = onAudioStarted;
    this.onChange = onChange;
    this.onEvent = onEvent;
    this.sessionRecorder = new SessionRecorder({
      ...options,
      onState: (state) => this.renderRecordingState(state),
    });
    this.recordButton = document.getElementById('record-session');
    this.audioModeSelect = document.getElementById('recording-audio');
    this.recordButton.onclick = async () => {
      if (this.sessionRecorder.active) {
        await this.sessionRecorder.stop();
        return;
      }
      try {
        const recordingDetails = await this.sessionRecorder.start({
          audio: this.audioModeSelect.value !== 'silent',
        });
        if (recordingDetails) {
          this.onEvent('started');
          if (recordingDetails.audio) this.onAudioStarted();
        }
      } catch {}
    };
    document.getElementById('make-timelapse').onclick = () => this.exportTimelapseVideo();
    document.getElementById('cancel-timelapse').onclick = () =>
      this.timelapseAbortController?.abort();
    document.getElementById('play-recording').onclick = () => {
      const previewVideo = document.getElementById('recording-preview');
      previewVideo.hidden = !previewVideo.hidden;
      if (previewVideo.hidden) previewVideo.pause();
    };
    document.getElementById('saved-recordings').addEventListener('toggle', () => {
      if (document.getElementById('saved-recordings').open) this.loadSavedRecordings();
    });
    const isRecordingSupported =
      !!globalThis.MediaRecorder && !!globalThis.HTMLCanvasElement?.prototype.captureStream;
    this.isRecordingSupported = isRecordingSupported;
    if (!isRecordingSupported) {
      this.recordButton.disabled = true;
      document.getElementById('recording-status').textContent =
        'Recording needs current Chrome, Edge or Safari.';
    }
    this.loadSavedRecordings();
  }
  setMicrophoneMuted(value) {
    this.sessionRecorder.setMuted(value);
  }
  renderRecordingState({ state, elapsed, meta: recordingDetails, error, persistent, muted }) {
    const renderStateKey = [
      state,
      Math.floor(elapsed / 1000),
      recordingDetails?.id,
      error,
      persistent,
      muted,
    ].join('|');
    if (renderStateKey === this.lastRenderedState) return;
    this.lastRenderedState = renderStateKey;
    const isBusy = ['starting', 'recording', 'stopping'].includes(state);
    const isCapturing = state === 'recording';
    this.recordButton.textContent = getRecordingButtonLabel(state);
    this.recordButton.disabled =
      ['starting', 'stopping'].includes(state) || !!this.timelapseAbortController;
    this.recordButton.setAttribute('aria-pressed', String(isCapturing));
    this.audioModeSelect.disabled = isBusy;
    document.getElementById('recording-section').dataset.state = state;
    document.getElementById('recording-time').textContent = isBusy ? recordingClock(elapsed) : '';
    document.getElementById('recording-status').textContent = getRecordingStatusMessage({
      state,
      error,
      persistent,
      muted,
      hasVoice: this.sessionRecorder.recordingDetails?.audio,
    });
    document.getElementById('recording-result').hidden = isBusy || !this.selectedRecording;
    if (state === 'ready' && recordingDetails) {
      this.onEvent('finished');
      this.selectRecording(recordingDetails);
      this.loadSavedRecordings();
    }
    this.onChange();
  }
  async loadSavedRecordings() {
    try {
      const savedRecordings = await this.sessionRecorder.recordingStore.listRecordings();
      const recordingHistoryList = document.getElementById('recording-history');
      recordingHistoryList.replaceChildren();
      document.getElementById('saved-recordings').hidden = !savedRecordings.length;
      for (const recordingDetails of savedRecordings) {
        const recordingHistoryRow = document.createElement('div');
        const openRecordingButton = document.createElement('button');
        const deleteRecordingButton = document.createElement('button');
        recordingHistoryRow.className = 'recording-history-row';
        openRecordingButton.textContent = `${new Date(recordingDetails.created).toLocaleString([], {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        })} · ${recordingClock(recordingDetails.duration || 0)}${recordingDetails.state === 'recording' ? ' · recovered' : ''}`;
        openRecordingButton.onclick = () => this.selectRecording(recordingDetails);
        deleteRecordingButton.textContent = 'Delete';
        deleteRecordingButton.setAttribute(
          'aria-label',
          'Delete saved recording from ' + new Date(recordingDetails.created).toLocaleString(),
        );
        deleteRecordingButton.onclick = async () => {
          if (this.sessionRecorder.active || this.timelapseAbortController) return;
          try {
            await this.sessionRecorder.recordingStore.deleteRecording(recordingDetails.id);
            if (this.selectedRecording?.id === recordingDetails.id) {
              this.selectedRecording = null;
              if (this.videoObjectUrl) URL.revokeObjectURL(this.videoObjectUrl);
              document.getElementById('recording-preview').pause();
              document.getElementById('recording-preview').removeAttribute('src');
              document.getElementById('recording-result').hidden = true;
            }
            await this.loadSavedRecordings();
          } catch {
            document.getElementById('recording-status').textContent =
              'Could not remove that recording. Try again.';
          }
        };
        recordingHistoryRow.append(openRecordingButton, deleteRecordingButton);
        recordingHistoryList.append(recordingHistoryRow);
      }
      if (!this.selectedRecording && !this.sessionRecorder.active && savedRecordings[0])
        await this.selectRecording(savedRecordings[0]);
    } catch {
      /* Recording can still run with the bounded in-memory fallback. */
    }
  }
  async selectRecording(recordingDetails) {
    if (this.sessionRecorder.active || this.timelapseAbortController) return;
    const selectionRequestId = (this.selectionRequestId = (this.selectionRequestId || 0) + 1);
    const recordingVideo =
      await this.sessionRecorder.recordingStore.getRecordingVideo(recordingDetails);
    if (selectionRequestId !== this.selectionRequestId) return;
    this.selectedRecording = recordingDetails;
    if (this.videoObjectUrl) URL.revokeObjectURL(this.videoObjectUrl);
    if (this.timelapseObjectUrl) URL.revokeObjectURL(this.timelapseObjectUrl);
    this.videoObjectUrl = URL.createObjectURL(recordingVideo);
    const videoDownloadLink = document.getElementById('download-recording');
    videoDownloadLink.href = this.videoObjectUrl;
    videoDownloadLink.download = recordingFilename(recordingDetails);
    videoDownloadLink.textContent = `Download ${recordingDetails.audio ? 'voice + canvas' : 'canvas video'}`;
    const previewVideo = document.getElementById('recording-preview');
    previewVideo.pause();
    previewVideo.src = this.videoObjectUrl;
    previewVideo.hidden = true;
    document.getElementById('recording-result').hidden = false;
    document.getElementById('download-timelapse').hidden = true;
    document.getElementById('make-timelapse').hidden = !recordingDetails.counts?.frame;
    document.getElementById('recording-status').textContent =
      `${recordingClock(recordingDetails.duration || 0)} · ${recordingDetails.state === 'recording' ? 'Recovered from this device' : 'Saved on this device'}${this.sessionRecorder.recordingError ? ' · ' + this.sessionRecorder.recordingError : ''}`;
  }
  async exportTimelapseVideo() {
    if (!this.selectedRecording || this.timelapseAbortController || this.sessionRecorder.active)
      return;
    this.timelapseAbortController = new AbortController();
    this.recordButton.disabled = true;
    const timelapseButton = document.getElementById('make-timelapse');
    const cancelExportButton = document.getElementById('cancel-timelapse');
    cancelExportButton.hidden = false;
    timelapseButton.disabled = true;
    try {
      const timelapseResult = await this.sessionRecorder.createTimelapseVideo(
        this.selectedRecording,
        {
          signal: this.timelapseAbortController.signal,
          onProgress: (progress) => {
            timelapseButton.textContent = `Creating 8× · ${Math.round(progress * 100)}%`;
          },
        },
      );
      if (this.timelapseObjectUrl) URL.revokeObjectURL(this.timelapseObjectUrl);
      this.timelapseObjectUrl = URL.createObjectURL(timelapseResult.blob);
      const link = document.getElementById('download-timelapse');
      link.href = this.timelapseObjectUrl;
      link.download = recordingFilename(
        {
          ...this.selectedRecording,
          mime: timelapseResult.mime,
        },
        '-8x',
      );
      link.hidden = false;
      timelapseButton.hidden = true;
    } catch (error) {
      if (error.name !== 'AbortError')
        document.getElementById('recording-status').textContent = error.message;
    } finally {
      this.timelapseAbortController = null;
      this.recordButton.disabled = !this.isRecordingSupported;
      timelapseButton.disabled = false;
      timelapseButton.textContent = 'Create silent 8× timelapse';
      cancelExportButton.hidden = true;
    }
  }
}
