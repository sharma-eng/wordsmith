export type PainterId = 'main' | 'refine-1' | 'refine-2';
export type OnboardingPhase = 'off' | 'permission' | 'intro' | 'listening' | 'words' | 'moving';

export interface PainterView {
  id: PainterId;
  stage: string;
  label: string;
  detail: string;
  elapsedSeconds: number;
  isBusy: boolean;
}

export interface SessionView {
  delivery: string;
  microphone: string;
  wordCount: number;
  lastSentTranscript: string;
  sentCount: number;
  activity: string;
  painters: PainterView[];
}

export interface RecordingDetails {
  id: string;
  created: number;
  ended?: number;
  title: string;
  mime: string;
  audio: boolean;
  state: string;
  duration: number;
  width: number;
  height: number;
  counts: Record<string, number>;
}

export interface RecordingView {
  phase: string;
  elapsed: string;
  message: string;
  isSupported: boolean;
  isBusy: boolean;
  isSaving: boolean;
  savedRecordings: RecordingDetails[];
  selectedRecording: RecordingDetails | null;
  videoUrl: string;
  videoFilename: string;
  timelapseUrl: string;
  timelapseFilename: string;
  exportProgress: number | null;
}

export interface TrafficDevice {
  id: string;
  is_owner: number;
  is_automated: number;
  browser: string;
  system: string;
  device: string;
  country: string;
  first_seen: number;
  last_seen: number;
  visits: number;
  drawings: number;
  recordings: number;
}

export interface TrafficView {
  isOpen: boolean;
  isOwner: boolean;
  isOwnDevice: boolean;
  isLoading: boolean;
  message: string;
  currentDeviceId: string;
  devices: TrafficDevice[];
  summary: {
    other_devices: number;
    own_devices: number;
    automated_devices: number;
    other_visits: number;
    other_drawings: number;
  };
}

export interface CanvasActions {
  acquireMicrophone(): Promise<import('../microphone.ts').MicrophoneLease>;
  startFirstThought(): void;
  finishIntroduction(): void;
  resetIntroduction(): void;
  toggleTheme(): void;
  useSystemTheme(): void;
  updateTranscript(transcript: string): void;
  clearCanvas(): void;
  undoVisual(): void;
  toggleTranscript(): void;
  closeTranscript(): void;
  openTranscript(): void;
  minimizeTranscript(): void;
  toggleExamples(): void;
  closeExamples(): void;
  showExample(index: number): void;
  toggleDemo(): void;
  nextStoryChapter(): void;
  selectLayout(layout: string): void;
  setFreeformMode(enabled: boolean): void;
  setViewMenuOpen(isOpen: boolean): void;
  togglePresentation(): void;
  zoomIn(): void;
  zoomOut(): void;
  fitCanvas(): void;
  toggleFollow(): void;
  exportSvg(): void;
  toggleMotion(): void;
  nextAnimationFrame(): void;
  replayAnimation(): void;
  toggleRefinements(): void;
  cancelRefinements(): void;
  toggleMicrophone(): void;
  toggleMute(): void;
  toggleVisualMemory(): void;
  clearVisualMemory(): Promise<void>;
  setSpeechProvider(provider: string): void;
  setSpeechLanguage(language: string): void;
  setSpeechGlossary(glossary: string): void;
  openModelDialog(): void;
  closeModelDialog(): void;
  setModelKey(key: string): void;
  setModelName(name: string): void;
  connectModel(): Promise<void>;
  disconnectModel(): Promise<void>;
  retryGeneration(): void;
  openRecording(): void;
  setRecordingAudio(mode: string): void;
  toggleRecording(): Promise<void>;
  selectRecording(recording: RecordingDetails): Promise<void>;
  deleteRecording(recording: RecordingDetails): Promise<void>;
  createTimelapse(): Promise<void>;
  cancelTimelapse(): void;
  openTraffic(): void;
  closeTraffic(): void;
  refreshTraffic(): Promise<void>;
  markOwnDevice(device: TrafficDevice): Promise<void>;
}

export interface CanvasController {
  actions: CanvasActions;
  dispose(): void | Promise<void>;
}

export interface RecorderUpdate {
  state: string;
  elapsed: number;
  muted: boolean;
  persistent: boolean;
  error?: string;
  meta?: RecordingDetails;
}

export interface CaptureStage {
  initializing?: Promise<unknown>;
  ready: boolean;
  update(elapsedSeconds: number): void;
  subscribeFrame(listener: (canvas: HTMLCanvasElement) => void): () => void;
}

export interface SessionRecorderOptions {
  stage: () => CaptureStage | null;
  svg: SVGSVGElement;
  getTitle: () => string;
  getTheme: () => string;
  onState?: (update: RecorderUpdate) => void;
  store?: import('../recording-store.ts').RecordingStore;
  acquireMicrophone?: () => Promise<import('../microphone.ts').MicrophoneLease>;
}
