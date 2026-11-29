import { SessionRecorder, recordingClock, recordingFilename } from './session-recorder.mjs';
import type { UiStore } from './ui/store.ts';
import type {
  RecorderUpdate,
  RecordingDetails,
  RecordingView,
  SessionRecorderOptions,
} from './ui/types.ts';

interface RecordingControllerOptions extends Omit<SessionRecorderOptions, 'onState'> {
  onAudioStarted(): void;
  onChange(): void;
  onEvent(event: string): void;
}

function getStatusMessage(update: RecorderUpdate, hasVoice: boolean) {
  if (update.error) return update.error;
  if (update.state === 'recording') {
    if (!hasVoice) return 'Recording canvas · no audio';
    return update.muted ? 'Recording canvas · microphone muted' : 'Recording voice + canvas';
  }
  if (update.state === 'stopping') return 'Finishing your video…';
  if (update.state === 'ready')
    return update.persistent
      ? 'Saved on this device. Ready to download.'
      : 'Ready to download. Keep this tab open.';
  return 'Voice + canvas. Saved only on this device.';
}

export class RecordingController {
  private readonly ui: UiStore;
  private readonly options: RecordingControllerOptions;
  readonly sessionRecorder: SessionRecorder;
  private videoUrl = '';
  private timelapseUrl = '';
  private selectionRequestId = 0;
  private exportController: AbortController | null = null;
  private lastUpdateKey = '';
  private isDisposed = false;

  constructor(ui: UiStore, options: RecordingControllerOptions) {
    this.ui = ui;
    this.options = options;
    this.sessionRecorder = new SessionRecorder({
      ...options,
      onState: (update) => this.receiveState(update),
    });
    const isSupported = !!globalThis.MediaRecorder && !!HTMLCanvasElement.prototype.captureStream;
    this.update({
      isSupported,
      message: isSupported
        ? 'Voice + canvas. Saved only on this device.'
        : 'Recording needs current Chrome, Edge or Safari.',
    });
    void this.loadSavedRecordings();
  }

  private update(changes: Partial<RecordingView>) {
    if (!this.isDisposed)
      this.ui.update({ recording: { ...this.ui.getSnapshot().recording, ...changes } });
  }

  setMicrophoneMuted(isMuted: boolean) {
    this.sessionRecorder.setMuted(isMuted);
  }

  private receiveState(update: RecorderUpdate) {
    const key = [
      update.state,
      Math.floor(update.elapsed / 1000),
      update.meta?.id,
      update.error,
      update.persistent,
      update.muted,
    ].join('|');
    if (key === this.lastUpdateKey) return;
    this.lastUpdateKey = key;
    this.update({
      phase: update.state,
      elapsed: recordingClock(update.elapsed),
      isBusy: ['starting', 'recording', 'stopping'].includes(update.state),
      isSaving: ['starting', 'stopping'].includes(update.state),
      message: getStatusMessage(update, !!this.sessionRecorder.recordingDetails?.audio),
    });
    if (update.state === 'ready' && update.meta) {
      this.options.onEvent('finished');
      void this.selectRecording(update.meta);
      void this.loadSavedRecordings();
    }
    this.options.onChange();
  }

  async toggleRecording() {
    if (this.sessionRecorder.active) {
      await this.sessionRecorder.stop();
      return;
    }
    try {
      const recording = await this.sessionRecorder.start({
        audio: this.ui.getSnapshot().recordingAudioMode !== 'silent',
      });
      if (recording) {
        this.options.onEvent('started');
        if (recording.audio) this.options.onAudioStarted();
      }
    } catch {
      /* The recorder reports permission and capture errors through receiveState. */
    }
  }

  private async loadSavedRecordings() {
    const recordings =
      (await this.sessionRecorder.recordingStore.listRecordings()) as RecordingDetails[];
    this.update({ savedRecordings: recordings });
    if (
      !this.ui.getSnapshot().recording.selectedRecording &&
      !this.sessionRecorder.active &&
      recordings[0]
    ) {
      await this.selectRecording(recordings[0]);
    }
  }

  async selectRecording(recording: RecordingDetails) {
    if (this.sessionRecorder.active || this.exportController) return;
    const requestId = ++this.selectionRequestId;
    const video = await this.sessionRecorder.recordingStore.getRecordingVideo(recording);
    if (this.isDisposed || requestId !== this.selectionRequestId) return;
    if (this.videoUrl) URL.revokeObjectURL(this.videoUrl);
    if (this.timelapseUrl) URL.revokeObjectURL(this.timelapseUrl);
    this.videoUrl = URL.createObjectURL(video);
    this.timelapseUrl = '';
    let location = 'Saved on this device';
    if (recording.state === 'recording') location = 'Recovered from this device';
    if (!this.sessionRecorder.recordingStore.isPersistent)
      location = 'Ready to download. Keep this tab open';
    const notice = this.sessionRecorder.recordingError
      ? ' · ' + this.sessionRecorder.recordingError
      : '';
    this.update({
      selectedRecording: recording,
      videoUrl: this.videoUrl,
      videoFilename: recordingFilename(recording),
      timelapseUrl: '',
      timelapseFilename: '',
      message: `${recordingClock(recording.duration || 0)} · ${location}${notice}`,
    });
  }

  async deleteRecording(recording: RecordingDetails) {
    if (this.sessionRecorder.active || this.exportController) return;
    try {
      await this.sessionRecorder.recordingStore.deleteRecording(recording.id);
      if (this.ui.getSnapshot().recording.selectedRecording?.id === recording.id) {
        if (this.videoUrl) URL.revokeObjectURL(this.videoUrl);
        if (this.timelapseUrl) URL.revokeObjectURL(this.timelapseUrl);
        this.update({ selectedRecording: null, videoUrl: '', timelapseUrl: '' });
      }
      await this.loadSavedRecordings();
    } catch {
      this.update({ message: 'Could not remove that recording. Try again.' });
    }
  }

  async createTimelapse() {
    const recording = this.ui.getSnapshot().recording.selectedRecording;
    if (!recording || this.exportController || this.sessionRecorder.active) return;
    this.exportController = new AbortController();
    this.update({ exportProgress: 0 });
    try {
      const result = await this.sessionRecorder.createTimelapseVideo(recording, {
        signal: this.exportController.signal,
        onProgress: (progress: number) => this.update({ exportProgress: progress }),
      });
      if (this.isDisposed) return;
      if (this.timelapseUrl) URL.revokeObjectURL(this.timelapseUrl);
      this.timelapseUrl = URL.createObjectURL(result.blob);
      this.update({
        timelapseUrl: this.timelapseUrl,
        timelapseFilename: recordingFilename({ ...recording, mime: result.mime }, '-8x'),
      });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError'))
        this.update({
          message: error instanceof Error ? error.message : 'Timelapse export failed.',
        });
    } finally {
      this.exportController = null;
      this.update({ exportProgress: null });
    }
  }

  cancelTimelapse() {
    this.exportController?.abort();
  }

  async dispose() {
    this.isDisposed = true;
    this.cancelTimelapse();
    if (this.sessionRecorder.active) await this.sessionRecorder.stop();
    await this.sessionRecorder.recordingStore.close();
    if (this.videoUrl) URL.revokeObjectURL(this.videoUrl);
    if (this.timelapseUrl) URL.revokeObjectURL(this.timelapseUrl);
  }
}
