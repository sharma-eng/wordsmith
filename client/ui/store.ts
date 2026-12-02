import type { RecordingView, SessionView, TrafficView, OnboardingPhase } from './types.ts';

export function createInitialSessionView(): SessionView {
  return {
    delivery: 'Waiting for words',
    microphone: 'Mic off',
    wordCount: 0,
    lastSentTranscript: '',
    sentCount: 0,
    activity: 'Ready',
    painters: (['main', 'refine-1', 'refine-2'] as const).map((id) => ({
      id,
      stage: 'idle',
      label: 'Ready',
      detail: id === 'main' ? 'Waiting for your next thought' : 'Earlier drawings, when needed',
      elapsedSeconds: 0,
      isBusy: false,
    })),
  };
}

export function createInitialRecordingView(): RecordingView {
  return {
    phase: 'idle',
    elapsed: '',
    message: 'Voice + canvas. Saved only on this device.',
    isSupported: true,
    isBusy: false,
    isSaving: false,
    savedRecordings: [],
    selectedRecording: null,
    videoUrl: '',
    videoFilename: '',
    timelapseUrl: '',
    timelapseFilename: '',
    exportProgress: null,
  };
}

export function createInitialTrafficView(): TrafficView {
  return {
    isOpen: false,
    isOwner: false,
    isOwnDevice: false,
    isLoading: false,
    message: '',
    currentDeviceId: '',
    devices: [],
    summary: {
      other_devices: 0,
      own_devices: 0,
      automated_devices: 0,
      other_visits: 0,
      other_drawings: 0,
    },
  };
}

function createInitialViewState() {
  return {
    theme: globalThis.document?.documentElement?.dataset?.theme || 'light',
    usesSystemTheme: true,
    title: 'Untitled thought',
    renderStatus: 'READY WHEN YOU ARE',
    latency: 'Waiting for an idea',
    transcript: '',
    visualCount: '0 components',
    zoomLabel: '100%',
    selectedLayout: 'auto',
    isReady: false,
    onboardingPhase: 'off' as OnboardingPhase,
    isTranscriptCompact: false,
    hasScene: false,
    sceneType: 'flow',
    isRichScene: false,
    isThinking: false,
    isTranscriptOpen: false,
    isExamplesOpen: false,
    isViewMenuOpen: false,
    isPresentationMode: false,
    isFollowing: true,
    isFreeformMode: true,
    canUndo: false,
    showMotion: false,
    motionCaption: 'Illustrative motion',
    showMotionCaption: false,
    hasAlgorithmSteps: false,
    isMotionPaused: false,
    showRefinements: false,
    refinementStatus: 'DaVinci minions idle',
    refinementButtonLabel: 'Pause minions',
    areRefinementsPaused: false,
    showReview: false,
    reviewSummary: 'Pixel review',
    reviewFindings: [] as string[],
    isListening: false,
    isMicrophoneMuted: false,
    isSpeechSupported: true,
    microphoneLabel: 'Start speaking',
    microphoneStatus: 'Your microphone is off.',
    isMuteDisabled: true,
    muteTitle: 'Start speaking to enable mute',
    speechProvider: 'realtime',
    speechLanguage: 'en',
    speechGlossary: '',
    speechSettingsError: '',
    isSpeechConnecting: false,
    isVisualMemoryEnabled: true,
    componentCount: 0,
    visualMemoryMessage: '',
    modelStatus: 'checking',
    modelStatusLabel: 'Checking model…',
    showModelNotice: false,
    modelNoticeStatus: '',
    modelMessage: 'No API key is saved for this app yet.',
    showRetry: false,
    modelSettingsLabel: 'Save app connection',
    isModelDialogOpen: false,
    canManageModel: true,
    modelKey: '',
    selectedModel: 'gpt-4.1-mini',
    modelRouting: 'Live drawing: gpt-6.2-sol. Pixel repair and review: gpt-6.2-astra.',
    modelIntro: 'One saved connection. All your devices.',
    modelHelp: 'Checking model access…',
    modelNote:
      'Save your key once for this canvas. It is encrypted on the server and works on your other devices. Disconnect app removes that saved connection. API usage is billed to your key’s account.',
    modelFeedback: '',
    modelFeedbackStatus: 'error',
    showModelFeedback: false,
    isModelKeyInvalid: false,
    isCheckingConnection: false,
    areModelInputsDisabled: false,
    modelKeyPlaceholder: 'Your API key',
    connectButtonLabel: 'Save app connection',
    disconnectButtonLabel: 'Clear session key',
    showStory: false,
    storyChapter: '',
    storyNextLabel: '',
    showNextStory: false,
    demoLabel: 'Watch a system come to life',
    recordingAudioMode: 'voice',
    session: createInitialSessionView(),
    recording: createInitialRecordingView(),
    traffic: createInitialTrafficView(),
  };
}

export type UiState = Readonly<ReturnType<typeof createInitialViewState>>;

export function createUiStore() {
  let snapshot: UiState = createInitialViewState();
  const listeners = new Set<() => void>();
  let batchDepth = 0;
  let hasPendingChanges = false;
  function publishChanges() {
    if (batchDepth || !hasPendingChanges) return;
    hasPendingChanges = false;
    for (const listener of listeners) listener();
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(changes: Partial<UiState>) {
      const keys = Object.keys(changes) as (keyof UiState)[];
      if (!keys.some((key) => snapshot[key] !== changes[key])) return;
      snapshot = { ...snapshot, ...changes };
      hasPendingChanges = true;
      publishChanges();
    },
    batch<Result>(update: () => Result): Result {
      batchDepth++;
      try {
        return update();
      } finally {
        batchDepth--;
        publishChanges();
      }
    },
  };
}

export type UiStore = ReturnType<typeof createUiStore>;
