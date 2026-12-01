import type {
  RecordingDetails,
  RecorderUpdate,
  SessionRecorderOptions,
  CaptureStage,
} from './ui/types.ts';
import { getErrorMessage } from '../shared/errors.ts';
import { RecordingStore } from './recording-store.ts';
export function recordingMime(audio: boolean, MediaRecorderClass = globalThis.MediaRecorder) {
  const candidateMimeTypes = audio
    ? [
        'video/webm;codecs=vp8,opus',
        'video/webm;codecs=vp9,opus',
        'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
        'video/mp4',
        'video/webm',
      ]
    : ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/mp4', 'video/webm'];
  return candidateMimeTypes.find((type) => MediaRecorderClass?.isTypeSupported?.(type)) || '';
}
export function recordingClock(durationMilliseconds: number) {
  const elapsedSeconds = Math.max(0, Math.floor(durationMilliseconds / 1000));
  return `${Math.floor(elapsedSeconds / 60)
    .toString()
    .padStart(2, '0')}:${(elapsedSeconds % 60).toString().padStart(2, '0')}`;
}
export function recordingFilename(
  recordingDetails: Pick<RecordingDetails, 'created' | 'mime'>,
  suffix = '',
) {
  return (
    'wordsmith-' +
    new Date(recordingDetails.created).toISOString().slice(0, 19).replace(/[:T]/g, '-') +
    suffix +
    (recordingDetails.mime.startsWith('video/mp4') ? '.mp4' : '.webm')
  );
}
export class SessionRecorder {
  private acquireMicrophone: SessionRecorderOptions['acquireMicrophone'];
  private microphoneLease: import('./microphone.ts').MicrophoneLease | null = null;
  declare stage: () => CaptureStage | null;
  declare svg: SVGSVGElement;
  declare getTitle: () => string;
  declare getTheme: () => string;
  declare onState: (update: RecorderUpdate) => void;
  declare recordingStore: RecordingStore;
  state;
  muted;
  declare microphoneStream: MediaStream | null;
  declare recordingStartedAt: number;
  declare videoCanvas: HTMLCanvasElement;
  declare videoContext: CanvasRenderingContext2D;
  declare drawingCanvas: HTMLCanvasElement;
  declare drawingContext: CanvasRenderingContext2D;
  declare lastVideoFrameAt: number;
  declare lastTimelapseFrameAt: number;
  declare hasNewDrawingFrame: boolean;
  declare recordingError: string;
  declare savedTimelapseFrameCount: number;
  declare recordingDetails: RecordingDetails;
  declare recordingStream: MediaStream;
  declare mediaRecorder: MediaRecorder;
  declare recordingFinished: Promise<RecordingDetails>;
  declare resolveRecordingFinished: (details: RecordingDetails) => void;
  declare unsubscribeFromDrawingFrames: (() => void) | null | undefined;
  declare drawingObserver: MutationObserver;
  declare svgNeedsCapture: boolean;
  declare isSavingTimelapseFrame: boolean;
  declare animationFrameId: number;
  declare recordingLimitTimeoutId: ReturnType<typeof setTimeout>;
  declare confirmBeforeLeaving: (event: BeforeUnloadEvent) => void;
  declare isCapturingSvg: boolean;
  declare pendingTimelapseFrame: Promise<void> | undefined;
  declare isFinishingRecording: boolean;

  constructor({
    stage,
    svg,
    getTitle,
    getTheme,
    onState = () => {},
    store = new RecordingStore(),
    acquireMicrophone,
  }: SessionRecorderOptions) {
    this.stage = stage;
    this.svg = svg;
    this.getTitle = getTitle;
    this.getTheme = getTheme;
    this.onState = onState;
    this.recordingStore = store;
    this.acquireMicrophone = acquireMicrophone;
    this.state = 'idle';
    this.muted = false;
  }
  get active() {
    return ['starting', 'recording', 'stopping'].includes(this.state);
  }
  get hasAudio() {
    return !!this.microphoneStream
      ?.getAudioTracks()
      .some((mediaTrack) => mediaTrack.readyState === 'live');
  }
  emit(state = this.state, extra: Partial<RecorderUpdate> = {}) {
    this.state = state;
    this.onState({
      state,
      elapsed: this.recordingStartedAt ? performance.now() - this.recordingStartedAt : 0,
      muted: this.muted,
      persistent: this.recordingStore.isPersistent,
      ...extra,
    });
  }
  setMuted(muted: boolean) {
    this.muted = !!muted;
    for (const mediaTrack of this.microphoneStream?.getAudioTracks() || [])
      mediaTrack.enabled = !this.muted;
  }
  async start({ audio = true } = {}) {
    if (this.active) return;
    if (
      !globalThis.MediaRecorder ||
      !HTMLCanvasElement.prototype.captureStream ||
      !recordingMime(audio)
    )
      throw Error('Recording is unavailable in this browser. Try current Chrome, Edge or Safari.');
    this.recordingStartedAt = 0;
    this.emit('starting');
    try {
      // This is called only by the explicit Record button. Permission denial
      // never silently produces a video labelled as having voice audio.
      if (audio && this.acquireMicrophone) {
        this.microphoneLease = await this.acquireMicrophone();
        this.microphoneStream = this.microphoneLease.stream;
      } else if (audio)
        this.microphoneStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
          },
          video: false,
        });
      if (audio && !this.microphoneStream?.getAudioTracks().length)
        throw Error(
          'No microphone audio is available. Choose Canvas only or reconnect your microphone.',
        );
      if (this.state !== 'starting') {
        this.releaseCaptureResources();
        return;
      }
      await this.stage()?.initializing;
      await document.fonts?.ready;
      this.videoCanvas = document.createElement('canvas');
      this.videoCanvas.width = 1920;
      this.videoCanvas.height = 1080;
      this.videoContext = this.videoCanvas.getContext('2d', {
        alpha: false,
      })!;
      this.drawingCanvas = document.createElement('canvas');
      this.drawingCanvas.width = 1920;
      this.drawingCanvas.height = 1080;
      this.drawingContext = this.drawingCanvas.getContext('2d')!;
      this.recordingStartedAt = performance.now();
      this.lastVideoFrameAt = 0;
      this.lastTimelapseFrameAt = -1000;
      this.hasNewDrawingFrame = true;
      this.recordingError = '';
      this.savedTimelapseFrameCount = 0;
      const mimeType = recordingMime(audio);
      this.recordingDetails = await this.recordingStore.beginRecording({
        id: crypto.randomUUID(),
        created: Date.now(),
        title: this.getTitle(),
        mime: mimeType,
        audio,
        state: 'recording',
        duration: 0,
        width: 1920,
        height: 1080,
        counts: {},
      });
      this.recordingStream = this.videoCanvas.captureStream(30);
      for (const mediaTrack of this.microphoneStream?.getAudioTracks() || [])
        this.recordingStream.addTrack(mediaTrack);
      this.mediaRecorder = new MediaRecorder(this.recordingStream, {
        mimeType: mimeType,
        videoBitsPerSecond: 6000000,
        ...(audio
          ? {
              audioBitsPerSecond: 128000,
            }
          : {}),
      });
      this.recordingDetails.mime = this.mediaRecorder.mimeType || mimeType;
      this.mediaRecorder.ondataavailable = (event) => {
        if (event.data.size)
          this.recordingStore
            .appendRecordingPart(
              this.recordingDetails,
              'video',
              event.data,
              performance.now() - this.recordingStartedAt,
            )
            .catch((error) => this.stop(error.message));
      };
      this.mediaRecorder.onerror = (event) =>
        this.stop(
          ('error' in event ? (event.error as Error) : undefined)?.message ||
            'The browser interrupted recording.',
        );
      this.recordingFinished = new Promise<RecordingDetails>((resolve) => {
        this.resolveRecordingFinished = resolve;
      });
      this.mediaRecorder.onstop = () => this.saveFinishedRecording();
      const stage = this.stage();
      this.unsubscribeFromDrawingFrames = stage?.subscribeFrame?.((source) =>
        this.captureRenderedDrawing(source),
      );
      this.drawingObserver = new MutationObserver(() => {
        if (!this.stage()?.ready) this.svgNeedsCapture = true;
      });
      this.drawingObserver.observe(this.svg, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      this.svgNeedsCapture = true;
      this.setMuted(this.muted);
      this.paintVideoFrame();
      this.mediaRecorder.start(1000);
      this.emit('recording');
      stage?.update(0);
      const tick = (frameTime: number) => {
        if (this.state !== 'recording') return;
        try {
          if (frameTime - this.lastVideoFrameAt >= 30) {
            this.lastVideoFrameAt = frameTime;
            if (!this.stage()?.ready && this.svgNeedsCapture) this.captureSvgDrawing();
            this.paintVideoFrame();
            if (
              this.hasNewDrawingFrame &&
              frameTime - this.lastTimelapseFrameAt >= 250 &&
              !this.isSavingTimelapseFrame
            )
              this.saveTimelapseFrame();
            this.emit();
            if (frameTime - this.recordingStartedAt >= 60 * 60 * 1000) {
              this.stop('One-hour recording saved. Start another to continue.');
              return;
            }
          }
          this.animationFrameId = requestAnimationFrame(tick);
        } catch (error) {
          void this.stop(getErrorMessage(error) || 'Drawing capture was interrupted.');
        }
      };
      this.animationFrameId = requestAnimationFrame(tick);
      this.recordingLimitTimeoutId = setTimeout(
        () => this.stop('One-hour recording saved. Start another to continue.'),
        60 * 60 * 1000,
      );
      this.confirmBeforeLeaving = (event) => {
        event.preventDefault();
        event.returnValue = '';
      };
      window.addEventListener('beforeunload', this.confirmBeforeLeaving);
      for (const mediaTrack of this.microphoneStream?.getAudioTracks() || [])
        mediaTrack.addEventListener('ended', () => {
          if (this.state === 'recording')
            this.stop('Microphone disconnected. Your recording is saved.');
        });
      return this.recordingDetails;
    } catch (error) {
      this.releaseCaptureResources();
      this.emit('idle', {
        error:
          error instanceof Error && error.name === 'NotAllowedError'
            ? 'Allow microphone access, or choose Canvas only.'
            : getErrorMessage(error) || 'Could not start recording.',
      });
      throw error;
    }
  }
  captureRenderedDrawing(source: HTMLCanvasElement | HTMLImageElement) {
    if (this.state !== 'recording' || !source?.width || !source?.height) return;
    const canvasContext = this.drawingContext;
    const scale = Math.min(1816 / source.width, 880 / source.height);
    const drawingWidth = source.width * scale;
    const drawingHeight = source.height * scale; // Called synchronously immediately after Pixi renders, before WebGL clears
    // its buffer. Idle frames retain this copy; no preserveDrawingBuffer cost.
    canvasContext.clearRect(0, 0, 1920, 1080);
    canvasContext.drawImage(
      source,
      (1920 - drawingWidth) / 2,
      120 + (880 - drawingHeight) / 2,
      drawingWidth,
      drawingHeight,
    );
    this.hasNewDrawingFrame = true;
  }
  async captureSvgDrawing() {
    if (this.isCapturingSvg) return;
    this.isCapturingSvg = true;
    this.svgNeedsCapture = false;
    let url;
    try {
      const svg = this.svg.cloneNode(true) as SVGSVGElement;
      svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      svg.setAttribute('width', '1816');
      svg.setAttribute('height', '880');
      url = URL.createObjectURL(
        new Blob([new XMLSerializer().serializeToString(svg)], {
          type: 'image/svg+xml',
        }),
      );
      const image = new Image();
      image.src = url;
      await image.decode();
      if (this.state === 'recording' && !this.stage()?.ready) this.captureRenderedDrawing(image);
    } catch {
      this.recordingError = 'Some fallback drawing frames could not be captured.';
    } finally {
      if (url) URL.revokeObjectURL(url);
      this.isCapturingSvg = false;
    }
  }
  paintVideoFrame() {
    const canvasContext = this.videoContext;
    const isDarkTheme = this.getTheme() === 'dark';
    canvasContext.fillStyle = isDarkTheme ? '#151b1e' : '#f7f5f0';
    canvasContext.fillRect(0, 0, 1920, 1080);
    canvasContext.drawImage(this.drawingCanvas, 0, 0);
    canvasContext.fillStyle = isDarkTheme ? '#e1e8e5' : '#302f2a';
    canvasContext.font = '42px "Instrument Serif", Georgia, serif';
    canvasContext.fillText('wordsmith.', 52, 69);
    canvasContext.font = '21px "DM Sans", sans-serif';
    canvasContext.fillText(
      (this.getTitle() || 'A thought, in progress.').slice(0, 100),
      245,
      65,
      1500,
    );
    canvasContext.fillStyle = isDarkTheme ? '#9ba8a8' : '#89867f';
    canvasContext.font = '16px "DM Mono", monospace';
    canvasContext.fillText(
      this.recordingDetails?.audio
        ? this.muted
          ? 'MIC MUTED'
          : 'VOICE + CANVAS'
        : 'CANVAS RECORDING',
      52,
      1040,
    );
    canvasContext.textAlign = 'right';
    canvasContext.fillText(recordingClock(performance.now() - this.recordingStartedAt), 1868, 1040);
    canvasContext.textAlign = 'left';
  }
  saveTimelapseFrame() {
    this.isSavingTimelapseFrame = true;
    this.hasNewDrawingFrame = false;
    this.lastTimelapseFrameAt = performance.now();
    const recordedAtMilliseconds = this.lastTimelapseFrameAt - this.recordingStartedAt;
    this.pendingTimelapseFrame = new Promise<Blob | null>((resolve) =>
      this.videoCanvas.toBlob(resolve, 'image/jpeg', 0.88),
    )
      .then(async (blob) => {
        if (blob) {
          await this.recordingStore.appendRecordingPart(
            this.recordingDetails,
            'frame',
            blob,
            recordedAtMilliseconds,
          );
          this.savedTimelapseFrameCount++;
        }
      })
      .catch((error) => {
        void this.stop(error.message);
      })
      .finally(() => {
        this.isSavingTimelapseFrame = false;
      });
  }
  async stop(reason = '') {
    if (this.state === 'starting') {
      this.state = 'idle';
      this.releaseCaptureResources();
      this.emit('idle');
      return;
    }
    if (this.state !== 'recording') return this.recordingFinished;
    this.recordingError = reason || this.recordingError;
    this.recordingDetails.duration = performance.now() - this.recordingStartedAt;
    this.recordingDetails.title = this.getTitle();
    this.paintVideoFrame();
    this.emit('stopping');
    cancelAnimationFrame(this.animationFrameId);
    if (this.mediaRecorder.state !== 'inactive') this.mediaRecorder.stop();
    else this.saveFinishedRecording();
    for (const mediaTrack of this.microphoneStream?.getTracks() || []) mediaTrack.stop();
    return this.recordingFinished;
  }
  async saveFinishedRecording() {
    if (this.isFinishingRecording) return;
    this.isFinishingRecording = true;
    this.recordingDetails.duration ||= performance.now() - this.recordingStartedAt;
    await this.pendingTimelapseFrame;
    try {
      this.paintVideoFrame();
      const last = await new Promise<Blob | null>((resolve) =>
        this.videoCanvas.toBlob(resolve, 'image/jpeg', 0.88),
      );
      if (last)
        await this.recordingStore.appendRecordingPart(
          this.recordingDetails,
          'frame',
          last,
          this.recordingDetails.duration,
        );
    } catch (error) {
      this.recordingError ||= getErrorMessage(error);
    }
    await this.recordingStore.pendingWrites;
    this.recordingDetails.state = this.recordingError ? 'interrupted' : 'complete';
    this.recordingDetails.ended = Date.now();
    await this.recordingStore.saveRecording(this.recordingDetails);
    const recordingDetails = this.recordingDetails;
    const error = this.recordingError;
    this.releaseCaptureResources();
    this.isFinishingRecording = false;
    this.emit('ready', {
      meta: recordingDetails,
      error,
    });
    this.resolveRecordingFinished?.(recordingDetails);
  }
  releaseCaptureResources() {
    cancelAnimationFrame(this.animationFrameId);
    clearTimeout(this.recordingLimitTimeoutId);
    this.unsubscribeFromDrawingFrames?.();
    this.unsubscribeFromDrawingFrames = null;
    this.drawingObserver?.disconnect();
    for (const mediaTrack of this.recordingStream?.getTracks() || []) mediaTrack.stop();
    for (const mediaTrack of this.microphoneStream?.getTracks() || []) mediaTrack.stop();
    this.microphoneLease?.release();
    this.microphoneLease = null;
    this.microphoneStream = null;
    if (this.confirmBeforeLeaving)
      window.removeEventListener('beforeunload', this.confirmBeforeLeaving);
  }
  async createTimelapseVideo(
    recordingDetails: RecordingDetails,
    {
      speed = 8,
      signal,
      onProgress = () => {},
    }: { speed?: number; signal?: AbortSignal; onProgress?: (progress: number) => void } = {},
  ) {
    const savedFrames = await this.recordingStore.readRecordingParts(recordingDetails.id, 'frame');
    if (!savedFrames.length) throw Error('No timelapse frames were saved.');
    const timelapseCanvas = document.createElement('canvas');
    timelapseCanvas.width = recordingDetails.width;
    timelapseCanvas.height = recordingDetails.height;
    const timelapseContext = timelapseCanvas.getContext('2d', {
      alpha: false,
    });
    const timelapseStream = timelapseCanvas.captureStream(30);
    const mimeType = recordingMime(false);
    const timelapseMediaRecorder = new MediaRecorder(timelapseStream, {
      mimeType: mimeType,
      videoBitsPerSecond: 6000000,
    });
    const encodedVideoParts: Blob[] = [];
    timelapseMediaRecorder.ondataavailable = (event) => {
      if (event.data.size) encodedVideoParts.push(event.data);
    };
    const timelapseFinished = new Promise((resolve, reject) => {
      timelapseMediaRecorder.onstop = resolve;
      timelapseMediaRecorder.onerror = (event) =>
        reject(
          ('error' in event ? (event.error as Error) : undefined) ||
            Error('Timelapse export failed.'),
        );
    });
    let bitmap: ImageBitmap | undefined;
    let currentFrameIndex = -1;
    const drawTimelapseFrame = async (frameIndex: number) => {
      const next = await createImageBitmap(savedFrames[frameIndex].blob);
      bitmap?.close();
      bitmap = next;
      timelapseContext!.drawImage(bitmap, 0, 0, timelapseCanvas.width, timelapseCanvas.height);
      currentFrameIndex = frameIndex;
    };
    try {
      await drawTimelapseFrame(0);
      timelapseMediaRecorder.start(1000);
      const exportStartedAt = performance.now();
      const timelapseDurationMilliseconds =
        Math.max(1000, recordingDetails.duration || savedFrames.at(-1)!.at) / speed;
      while (performance.now() - exportStartedAt < timelapseDurationMilliseconds) {
        if (signal?.aborted) throw new DOMException('Timelapse cancelled.', 'AbortError');
        const elapsed = performance.now() - exportStartedAt;
        const recordedTimeMilliseconds = elapsed * speed;
        let next = Math.max(0, currentFrameIndex);
        while (
          next + 1 < savedFrames.length &&
          savedFrames[next + 1].at <= recordedTimeMilliseconds
        )
          next++;
        if (next !== currentFrameIndex) await drawTimelapseFrame(next);
        onProgress(Math.min(0.99, elapsed / timelapseDurationMilliseconds));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      await drawTimelapseFrame(savedFrames.length - 1);
      await new Promise((resolve) => setTimeout(resolve, 80));
      timelapseMediaRecorder.stop();
      await timelapseFinished;
      onProgress(1);
      return {
        blob: new Blob(encodedVideoParts, {
          type: timelapseMediaRecorder.mimeType || mimeType,
        }),
        mime: timelapseMediaRecorder.mimeType || mimeType,
      };
    } finally {
      if (timelapseMediaRecorder.state !== 'inactive') timelapseMediaRecorder.stop();
      bitmap?.close();
      for (const mediaTrack of timelapseStream.getTracks()) mediaTrack.stop();
    }
  }
}
