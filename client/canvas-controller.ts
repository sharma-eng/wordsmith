import { createSvgElement } from './svg.ts';
import type { Drawing, SceneDecision } from '../shared/scene.ts';
import type { RefinementTask } from '../shared/painters.ts';
import type { PreparedExample } from './prepared-examples.ts';
import { getErrorMessage, isAbortError } from '../shared/errors.ts';
import type { Scene, Bounds, DrawingReview, RenderOptions } from '../shared/scene.ts';
import type { PainterId } from '../shared/painters.ts';
import type { UiStore } from './ui/store.ts';
import type { CanvasController } from './ui/types.ts';
import type { SpeechRecognition } from './browser.d.ts';
interface CanvasElements {
  visual: SVGSVGElement;
  'cursor-overlay': SVGSVGElement;
  canvas: HTMLElement;
  key: HTMLInputElement;
  transcript: HTMLTextAreaElement;
  'recording-section': HTMLElement;
  'record-session': HTMLButtonElement;
  'toggle-transcript': HTMLButtonElement;
}
import { preparedExamples } from './prepared-examples.ts';
import { validateScene } from './scene.ts';
import {
  speechChange,
  onlyVocalFillers,
  readVisualDecision,
  partialVisualDecision,
  sameScene,
} from './understanding.ts';
import { CanvasRenderer } from './canvas.ts';
import { validateRichScene } from './rich-scene.ts';
import { CanvasCamera } from './camera.ts';
import { PixiStage } from './pixi-stage.ts';

import { pressureStory } from './behavior-demo.ts';
import { validateExplanationScene } from './explanations.ts';
import { LiveEngine, consumeResponses } from './live-engine.ts';
import {
  validateFreeformScene,
  partialFreeformDecision,
  applyRefinementDrawing,
} from './freeform.ts';
import { rebaseMainDecision, rebaseMainPreview } from './cursor-patches.ts';
import { RefinementEngine } from './refinement-engine.ts';
import { CursorOverlay, drawingCursorPoint } from './cursor-overlay.ts';

import { runVisualRefinement, visualFindingKinds } from './visual-quality.ts';
import { currentCanvasTheme, installCanvasTheme, themeCanvasSVG, canvasTheme } from './theme.ts';
import { SessionStatus } from './session-status.ts';
import { TrafficController } from './traffic-controller.ts';
import { RecordingController } from './recording-controller.ts';
import { ComponentMemory } from './component-memory.ts';
import { resolveDrawingComponents } from './component-reuse.ts';
import { MicrophoneBroker } from './microphone.ts';
import { RealtimeTranscription } from './realtime-transcription.ts';
import { normalizeTranscriptionConfig } from '../shared/transcription.ts';
// The renderer owns canvas frames. React receives only semantic interface updates.
export function createCanvasController(ui: UiStore): CanvasController {
  const pendingLayoutFrames = new Set<number>();
  function afterLayout(update: () => void) {
    if (typeof requestAnimationFrame !== 'function') {
      if (!isDisposed) update();
      return;
    }
    const frameId = requestAnimationFrame(() => {
      pendingLayoutFrames.delete(frameId);
      if (!isDisposed) update();
    });
    pendingLayoutFrames.add(frameId);
  }
  const cleanups: (() => void)[] = [];
  let isDisposed = false;
  const configurationRequest = new AbortController();
  const getElement = <Id extends keyof CanvasElements>(id: Id) =>
    document.getElementById(id) as unknown as CanvasElements[Id];
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const createEmptyScene = (): Scene => ({
    title: 'Untitled thought',
    type: 'flow',
    nodes: [],
    edges: [],
  });
  let activeTheme = currentCanvasTheme();
  const sessionStatus = new SessionStatus({
    onChange: (session) =>
      ui.update({
        session,
      }),
  });
  const trafficController = new TrafficController(ui);
  let currentScene = createEmptyScene();
  let committedScene = createEmptyScene();
  let selectedLayout = 'auto';
  let sceneHistory: Scene[] = [];
  let temporaryApiKey = '';
  let isModelConnected = false;
  let modelConnectionSource = 'none';
  let activeModelName = 'gpt-4.1-mini';
  let demoIntervalId: ReturnType<typeof setInterval> | null = null;
  let storyTimeoutId: ReturnType<typeof setTimeout> | null = null;
  let currentStoryIndex = 0;
  let isListening = false;
  let isMicrophoneMuted = false;
  let isAcceptingSpeechResults = false;
  let speechRecognition!: SpeechRecognition;
  let transcriptBeforeSpeechTurn = '';
  let isSpeechRecognitionActive = false;
  let recognitionRestartTimeoutId: ReturnType<typeof setTimeout> | null = null;
  let shouldRestartRecognition = false;
  let realtimeSpeech: RealtimeTranscription | null = null;
  let speechEpoch = 0;
  let isStreamingSpeechAvailable = false;
  let preferredSpeechTransport: 'webrtc' | 'websocket' =
    readLocalSetting('wordsmith-speech-transport', 'webrtc') === 'websocket'
      ? 'websocket'
      : 'webrtc';
  let browserCommittedTranscript = '';
  const microphoneBroker = new MicrophoneBroker();
  let hasModelError = false;
  let isCheckingModelConnection = false;
  let modelConnectionAttempt = 0;
  let modelConnectionAbortController: AbortController | null = null;
  let canManageModel = true;
  let shouldResumeListeningAfterUnmute = false;
  let isShowingPreparedExample = false;
  let generationStartedAt = 0;
  let hasRenderedFirstComponent = false;
  let sceneBounds = {
    width: 1100,
    height: 660,
  };
  let zoomLevel = 1;
  let horizontalPan = 0;
  let verticalPan = 0;
  let activePanGesture: { x: number; y: number; panX: number; panY: number; scale: number } | null =
    null;
  let lastInterpretedTranscript = '';
  let lastInterpretedLayout = 'auto';
  let isCameraFollowingSpeech = true;
  let manualCameraBounds: Bounds | null = null;
  let drawingStage!: PixiStage;
  let isFreeformDrawingEnabled = true;
  let painterCursorOverlay!: CursorOverlay;
  let backgroundPainters!: RefinementEngine;
  let areBackgroundPaintersCancelled = false;
  let backgroundPainterError = '';
  let drawingsChangedByMainPainter = new Set<string>();
  let drawingModels = {
    main: 'gpt-6.2-sol',
    refine: 'gpt-6.2-astra',
    review: 'gpt-6.2-astra',
  };
  let latestDrawingReview: DrawingReview | null = null;
  let isVisualMemoryEnabled = readLocalSetting('wordsmith-visual-memory', 'on') !== 'off';
  let visualMemoryEpoch = 0;
  const reviewMemoryEpochs = new Map<string, { sourceVersion: number; epoch: number }>();
  const submittedMemoryEpochs = new Map<string, number>();
  let activeMemoryEpoch = 0;
  let hasLoadedVisualMemory = false;
  let observedMemoryClearEpoch = 0;
  let isClearingVisualMemory = false;
  const componentMemory = new ComponentMemory(() => {
    if (isDisposed) return;
    if (hasLoadedVisualMemory && observedMemoryClearEpoch !== componentMemory.clearEpoch) {
      observedMemoryClearEpoch = componentMemory.clearEpoch;
      if (!isClearingVisualMemory) visualMemoryEpoch++;
    }
    ui.update({ componentCount: componentMemory.count });
  });
  void componentMemory.ready.then(() => {
    observedMemoryClearEpoch = componentMemory.clearEpoch;
    hasLoadedVisualMemory = true;
  });
  ui.update({ isVisualMemoryEnabled });
  ui.update({
    speechProvider: readLocalSetting('wordsmith-speech-provider', 'realtime'),
    speechLanguage: readLocalSetting('wordsmith-speech-language', 'en'),
    speechGlossary: readLocalSetting('wordsmith-speech-glossary', ''),
  });
  function readLocalSetting(name: string, fallback: string) {
    try {
      return localStorage.getItem(name) ?? fallback;
    } catch {
      return fallback;
    }
  }
  function saveLocalSetting(name: string, value: string) {
    try {
      localStorage.setItem(name, value);
    } catch {
      /* Private browsing can disable device storage. */
    }
  }
  const backgroundPainterStages = new Map<PainterId, string>();
  const getActiveDrawingModelName = () =>
    isFreeformDrawingEnabled ? drawingModels.main : activeModelName;
  function updateModelRoutingLabel() {
    ui.update({
      modelRouting: `Live drawing: ${drawingModels.main}. Pixel repair and review: ${drawingModels.refine}${drawingModels.review !== drawingModels.refine ? ' / ' + drawingModels.review : ''}.`,
    });
  }

  const canvasCamera = new CanvasCamera(getElement('visual'), () => {
    drawingStage?.invalidate();
    painterCursorOverlay?.draw();
  });
  function updateCameraView() {
    if (isDisposed) return;
    ui.update({
      isFollowing: isCameraFollowingSpeech,
      zoomLabel: Math.round(zoomLevel * 100) + '%',
    });
    const rich = Array.isArray(currentScene.groups);
    const rect = getElement('visual').getBoundingClientRect?.();
    if (
      rich &&
      isCameraFollowingSpeech &&
      currentScene.nodes.length &&
      rect?.width > 0 &&
      rect.height > 0
    ) {
      let records = sceneRenderer.focusIds
        .map((id) => sceneRenderer.nodes.get(id))
        .filter((value): value is NonNullable<typeof value> => !!value);
      if (!records.length) records = [...sceneRenderer.nodes.values()];
      if (records.length) {
        const left = Math.min(...records.map((r) => r.point.x - (r.size?.width || 270) / 2));
        const right = Math.max(...records.map((r) => r.point.x + (r.size?.width || 270) / 2));
        const top = Math.min(...records.map((r) => r.point.y - (r.size?.height || 132) / 2));
        const bottom = Math.max(...records.map((r) => r.point.y + (r.size?.height || 132) / 2));
        const aspect = rect.height / rect.width;
        const baseWidth =
          window.innerWidth < 600
            ? Math.min(440, sceneBounds.width)
            : Math.min(sceneBounds.width, 1500, Math.max(1000, rect.width * 1.1));
        const width = Math.max(baseWidth, right - left + 110, (bottom - top + 180) / aspect);
        const height = width * aspect;
        const cx =
          width >= sceneBounds.width
            ? sceneBounds.width / 2
            : Math.max(width / 2, Math.min(sceneBounds.width - width / 2, (left + right) / 2));
        const cy =
          height >= sceneBounds.height
            ? sceneBounds.height / 2
            : Math.max(height / 2, Math.min(sceneBounds.height - height / 2, (top + bottom) / 2));
        canvasCamera.setBounds(
          {
            x: cx - width / 2,
            y: cy - height / 2,
            width,
            height,
          },
          sceneRenderer.moving,
        );
        return;
      }
    }
    const base = manualCameraBounds || {
      x: 0,
      y: 0,
      width: sceneBounds.width,
      height: sceneBounds.height,
    };
    const width = base.width / zoomLevel;
    const height = base.height / zoomLevel;
    canvasCamera.setBounds({
      x: base.x + (base.width - width) / 2 + horizontalPan,
      y: base.y + (base.height - height) / 2 + verticalPan,
      width,
      height,
    });
  }
  function stopFollowing() {
    if (!isCameraFollowingSpeech) return;
    manualCameraBounds = {
      ...canvasCamera.current,
    };
    isCameraFollowingSpeech = false;
    zoomLevel = 1;
    horizontalPan = verticalPan = 0;
  }
  const sceneRenderer = new CanvasRenderer(getElement('visual'), (size) => {
    sceneBounds = size;
    updateCameraView();
  });
  drawingStage = new PixiStage(getElement('visual'), getElement('canvas'), sceneRenderer);
  const recordingController = new RecordingController(ui, {
    stage: () => drawingStage,
    svg: getElement('visual'),
    getTitle: () => currentScene.title,
    getTheme: () => activeTheme,
    acquireMicrophone: () => microphoneBroker.acquire(),
    onAudioStarted() {
      isMicrophoneMuted = false;
      if (canUseSpeech() && !isShowingPreparedExample && !isListening) resumeListening();
      else updateMicrophoneControls();
    },
    onChange() {
      updateMicrophoneControls();
    },
    onEvent: (event) => trafficController.recordRecordingEvent(event),
  });
  painterCursorOverlay = new CursorOverlay(
    getElement('cursor-overlay'),
    getElement('canvas'),
    canvasCamera,
  );
  sceneRenderer.onDraw = () => {
    themeCanvasSVG(sceneRenderer.svg, activeTheme);
    drawingStage.sync();
  };
  const themeController = installCanvasTheme({
    onChange(mode, preference) {
      ui.update({
        theme: mode,
        usesSystemTheme: preference.usesSystemTheme,
      });
      activeTheme = mode;
      themeCanvasSVG(sceneRenderer.svg, mode);
      drawingStage.setTheme(mode);
      painterCursorOverlay.theme = mode;
      painterCursorOverlay.draw();
    },
  });
  function renderScene(
    next: Scene,
    { remember = false, focusIds = [], partial = false }: RenderOptions = {},
  ) {
    if (remember && !sameScene(next, committedScene)) {
      sceneHistory.push(committedScene);
      sceneHistory = sceneHistory.slice(-30);
      committedScene = next;
    }
    const unchanged = sameScene(next, currentScene);
    currentScene = next;
    ui.update({
      sceneType: next.type,
    });
    painterCursorOverlay.setScene(next);
    ui.update({
      showRefinements: !(next.type !== 'freeform' || !next.nodes.length),
    });
    const illustrated = !!next.illustrations?.length;
    const algorithm = next.illustrations?.some((i) => i.kind === 'algorithm' && i.steps.length);
    const freeMotion = next.drawings?.some((d) => d.primitives.some((p) => p.motion !== 'none'));
    ui.update({
      showMotionCaption: !(!next.behaviors?.length && !illustrated && !freeMotion),
      motionCaption: next.illustrations?.some((i) => i.kind === 'chart')
        ? 'Values as stated'
        : next.type === 'balance'
          ? 'Qualitative trade-off'
          : next.type === 'funnel'
            ? 'Illustrative shapes · not to scale'
            : algorithm
              ? 'Illustrative trace'
              : 'Illustrative motion',
      showMotion: !(!illustrated && !next.behaviors?.length && !freeMotion),
      hasAlgorithmSteps: !!algorithm,
      isRichScene: Array.isArray(next.groups),
      hasScene: next.nodes.length > 0,
    });
    getElement('visual').setAttribute('data-empty', String(!next.nodes.length));
    ui.update({
      title: next.title,
      visualCount:
        next.type === 'freeform'
          ? `${next.drawings!.length} drawings · ${next.drawings!.reduce((n, d) => n + d.primitives.length, 0)} marks`
          : `${next.nodes.length} components · ${next.edges.length} ${next.edges.length === 1 ? 'connection' : 'connections'}`,
      canUndo: !!sceneHistory.length,
    });
    if (!next.nodes.length) {
      horizontalPan = verticalPan = 0;
      sceneRenderer.clear();
      return;
    }
    const effectiveLayout =
      next.type === 'freeform'
        ? 'freeform'
        : selectedLayout === 'auto'
          ? next.type
          : selectedLayout;
    const compact = typeof window.innerWidth === 'number' && window.innerWidth < 600;
    if (
      unchanged &&
      sceneRenderer.scene &&
      sceneRenderer.layout === effectiveLayout &&
      sceneRenderer.compact === compact
    ) {
      if (focusIds.length) {
        sceneRenderer.focus(focusIds);
        updateCameraView();
      }
      return;
    }
    sceneRenderer.layout = effectiveLayout;
    sceneRenderer.paint(next, {
      layout: effectiveLayout,
      compact,
      focusIds,
      partial,
    });
  }
  function updateBackgroundPainterStatus() {
    if (!backgroundPainters) return;
    const status = backgroundPainters.snapshot();
    const active = status.active;
    const pending = backgroundPainters.pendingCount;
    sessionStatus.sync(status, pending);
    const reviewing = [...backgroundPainterStages.values()].some((state) => state === 'reviewing');
    ui.update({
      refinementStatus: backgroundPainterError
        ? 'DaVinci minions paused · ' + backgroundPainterError
        : status.paused
          ? 'DaVinci minions paused'
          : areBackgroundPaintersCancelled || status.cancelled
            ? 'DaVinci minions cancelled'
            : active
              ? `${active} DaVinci minion${active === 1 ? '' : 's'} · ${reviewing ? 'inspecting candidate pixels' : 'drawing and inspecting'}`
              : status.mainBusy && pending
                ? 'DaVinci has priority'
                : pending
                  ? 'DaVinci minions queued'
                  : 'DaVinci minions idle',
      refinementButtonLabel:
        status.paused || status.cancelled || areBackgroundPaintersCancelled
          ? 'Resume minions'
          : 'Pause minions',
      areRefinementsPaused: status.paused,
    });
  }
  function replaceDrawing(value: Scene, drawing: Drawing) {
    if (value.type !== 'freeform' || !value.drawings!.some((d) => d.id === drawing.id))
      return value;
    return validateFreeformScene({
      ...value,
      drawings: value.drawings!.map((d) => (d.id === drawing.id ? drawing : d)),
    });
  }
  backgroundPainters = new RefinementEngine({
    reviewedOnly: true,
    maxPasses: 3,
    maxMs: 120000,
    deadlineMs: 90000,
    run: generateRefinement,
    onAccepted(drawing, sourceVersion) {
      if (
        !isVisualMemoryEnabled ||
        reviewMemoryEpochs.get(drawing.id)?.sourceVersion !== sourceVersion ||
        reviewMemoryEpochs.get(drawing.id)?.epoch !== visualMemoryEpoch
      )
        return;
      void componentMemory.rememberReviewed(drawing, sourceVersion).catch(() => {});
    },
    apply({ scope_id, response, workerId }) {
      return ui.batch(() => {
        const drawing =
          currentScene.type === 'freeform' && currentScene.drawings!.find((d) => d.id === scope_id);
        if (!drawing || isShowingPreparedExample) return false;
        const next = applyRefinementDrawing(drawing, response);
        if (JSON.stringify(next) === JSON.stringify(drawing)) return false;
        painterCursorOverlay.forgetCompletions([scope_id]);
        // Preserve the main cursor's latest focus and all independent draft scopes.
        const focusIds = [...sceneRenderer.focusIds];
        const visible = replaceDrawing(currentScene, next);
        committedScene = replaceDrawing(committedScene, next);
        renderScene(visible, {
          focusIds,
          partial: true,
        });
        painterCursorOverlay.activity({
          id: workerId,
          state: 'progress',
          scopeId: scope_id,
          label: next.label,
          point: drawingCursorPoint(next, response.primitives?.at(-1)),
        });
        if (response.visual_review)
          emitQualityEvent('spoken:refinement-applied', {
            scope_id,
            base_version: response.base_version,
            ...response.visual_review,
            applied: true,
          });
        return next;
      });
    },
    onActivity(activity) {
      return ui.batch(() => {
        if (activity.id) {
          if (
            ['working', 'progress', 'capturing', 'repairing', 'reviewing'].includes(activity.state)
          )
            backgroundPainterStages.set(activity.id, activity.state);
          else backgroundPainterStages.delete(activity.id);
        }
        sessionStatus.background(activity, backgroundPainters.snapshot());
        painterCursorOverlay.activity(activity);
        const scope = backgroundPainters
          .snapshot()
          .scopes.find((scope) => scope.id === activity.scopeId);
        if (
          activity.id &&
          activity.state === 'done' &&
          !activity.retry &&
          scope?.finished &&
          scope.baseVersion === activity.baseVersion
        ) {
          painterCursorOverlay.complete([scope.id], activity.id);
        }
        updateBackgroundPainterStatus();
      });
    },
    onError(error, activity) {
      return ui.batch(() => {
        backgroundPainterError =
          getErrorMessage(error) || 'The model could not refine this drawing.';
        sessionStatus.update(activity?.id, 'error', backgroundPainterError);
        backgroundPainters.setPaused(true);
        updateBackgroundPainterStatus();
      });
    },
  });
  function commitMainPainterDrawings(
    next: Scene,
    changedIds: string[],
    partial: boolean | undefined,
  ) {
    painterCursorOverlay.forgetCompletions(changedIds);
    for (const id of changedIds) componentMemory.invalidateScope(id);
    const present = new Set(next.drawings?.map((drawing) => drawing.id));
    for (const drawing of committedScene.drawings || []) {
      if (!present.has(drawing.id)) componentMemory.invalidateScope(drawing.id);
    }
    if (latestDrawingReview && changedIds.includes(latestDrawingReview.scope_id)) {
      latestDrawingReview = null;
      ui.update({
        showReview: false,
      });
    }
    changedIds.forEach((id) => drawingsChangedByMainPainter.add(id));
    backgroundPainters.commitMain(next, {
      transcript: ui.getSnapshot().transcript,
      changedIds,
      mainBusy: true,
    });
    for (const scope of backgroundPainters.snapshot().scopes) {
      const previous = reviewMemoryEpochs.get(scope.id);
      if (previous?.sourceVersion !== scope.baseVersion)
        reviewMemoryEpochs.set(scope.id, {
          sourceVersion: scope.baseVersion,
          epoch: activeMemoryEpoch,
        });
    }
    for (const id of reviewMemoryEpochs.keys()) if (!present.has(id)) reviewMemoryEpochs.delete(id);
    if (areBackgroundPaintersCancelled) backgroundPainters.cancel();
    const latest = next.drawings!.find((d) => d.id === changedIds.at(-1)) || next.drawings!.at(-1);
    if (latest)
      painterCursorOverlay.activity({
        id: 'main',
        state: 'drawing',
        scopeId: latest.id,
        point: drawingCursorPoint(latest),
      });
    updateBackgroundPainterStatus();
  }
  const liveDrawingEngine = new LiveEngine({
    generate: generateScene,
    onReset() {
      return ui.batch(() => {
        backgroundPainters.reset();
        reviewMemoryEpochs.clear();
        submittedMemoryEpochs.clear();
        sessionStatus.reset();
        painterCursorOverlay.clear();
        drawingsChangedByMainPainter.clear();
        backgroundPainterStages.clear();
        latestDrawingReview = null;
        ui.update({
          showReview: false,
        });
        backgroundPainterError = '';
        updateBackgroundPainterStatus();
      });
    },
    onState(state, error) {
      return ui.batch(() => {
        sessionStatus.main(state, {
          error: error?.message || '',
        });
        if (state === 'queued')
          ui.update({
            renderStatus: liveDrawingEngine.active
              ? 'LISTENING · NEW WORDS QUEUED'
              : 'MODEL UPDATE QUEUED',
          });
        if (state !== 'queued')
          ui.update({
            isThinking: state === 'generating',
          });
        if (state === 'generating') {
          generationStartedAt = performance.now();
          hasRenderedFirstComponent = false;
          drawingsChangedByMainPainter.clear();
          areBackgroundPaintersCancelled = false;
          backgroundPainters.setMainBusy(true);
          updateBackgroundPainterStatus();
          if (isFreeformDrawingEnabled)
            painterCursorOverlay.activity({
              id: 'main',
              state: 'composing',
              scopeId: sceneRenderer.focusIds[0] || '',
              point: undefined,
            });
          ui.update({
            renderStatus: isFreeformDrawingEnabled ? 'DaVinci · sketching…' : 'MODEL IS THINKING…',
          });
        }
        if (['ready', 'held', 'focused', 'idle'].includes(state)) {
          painterCursorOverlay.activity({
            id: 'main',
            state: 'done',
          });
          backgroundPainters.setMainBusy(false);
          updateBackgroundPainterStatus();
        }
        if (state === 'held') {
          ui.update({
            renderStatus: 'LIVE · FOLLOWING ALONG',
            latency: 'Keeping the picture steady',
          });
        }
        if (state === 'focused') {
          ui.update({
            renderStatus: 'LIVE · FOLLOWING THIS THREAD',
            latency: 'Attention, without a redraw',
          });
        }
        if (state === 'ready') {
          if (isFreeformDrawingEnabled)
            painterCursorOverlay.complete([...drawingsChangedByMainPainter], 'main');
          ui.update({
            renderStatus: 'LIVE · ' + getActiveDrawingModelName(),
            modelStatusLabel: 'AI connected · ' + getActiveDrawingModelName(),
          });
        }
        if (state === 'error') {
          if (drawingsChangedByMainPainter.size)
            backgroundPainters.commitMain(committedScene, {
              changedIds: [...drawingsChangedByMainPainter],
              mainBusy: true,
            });
          backgroundPainters.cancel();
          painterCursorOverlay.activity({
            id: 'main',
            state: 'error',
          });
          backgroundPainters.setMainBusy(false);
          updateBackgroundPainterStatus();
          hasModelError = true;
          renderScene(committedScene);
          ui.update({
            renderStatus: 'MODEL CONNECTION NEEDS ATTENTION',
            showModelNotice: true,
            modelNoticeStatus: 'error',
            modelMessage: error?.message || 'The model could not complete this drawing.',
            showRetry: true,
            modelStatusLabel: 'Model error',
            modelStatus: 'error',
          });
        }
      });
    },
    onScene(next, meta) {
      return ui.batch(() => {
        if (meta.partial)
          sessionStatus.main('drawing', {
            label:
              next.drawings?.find((d) => d.id === meta.changedIds?.at(-1))?.label || next.title,
          });
        if (next.type === 'freeform')
          commitMainPainterDrawings(next, meta.changedIds || [], meta.partial);
        renderScene(next, {
          remember: !meta.partial,
          focusIds: meta.focusIds,
          partial: meta.partial,
        });
        if (!hasRenderedFirstComponent && next.nodes.length) {
          hasRenderedFirstComponent = true;
          ui.update({
            latency:
              ((performance.now() - generationStartedAt) / 1000).toFixed(1) +
              (next.type === 'freeform' ? ' s to first mark' : ' s to first component'),
          });
        }
        if (!meta.partial)
          ui.update({
            latency: ui.getSnapshot().latency + ' · updated',
          });
      });
    },
    onFocus(ids) {
      return ui.batch(() => {
        sceneRenderer.focus(ids);
        updateCameraView();
      });
    },
  });
  async function generateScene(
    transcript: string,
    signal: AbortSignal,
    onPartial: (decision: SceneDecision) => void,
    drawingRepair?: { attempt: number; reason: string; rejectedPatch: string },
  ): Promise<SceneDecision> {
    activeMemoryEpoch = submittedMemoryEpochs.get(transcript) ?? visualMemoryEpoch;
    const prior = committedScene;
    const requestedLayout = selectedLayout;
    const change = speechChange(lastInterpretedTranscript, transcript);
    const layoutChanged = lastInterpretedLayout !== requestedLayout;
    if (!change && !layoutChanged)
      return {
        action: 'hold',
      };
    if (!layoutChanged && change?.type === 'addition' && onlyVocalFillers(change.text)) {
      sessionStatus.filtered(transcript);
      lastInterpretedTranscript = transcript;
      return {
        action: 'hold',
      };
    }
    // Pin a tiny shortlist for the whole response. A background repair, clear
    // or eviction cannot change what an in-flight reference expands to.
    const offeredComponents =
      isVisualMemoryEnabled && isFreeformDrawingEnabled
        ? componentMemory.candidates(transcript, 5)
        : [];
    const templates = componentMemory.snapshot(offeredComponents.map((component) => component.id));
    const resolveDrawing = (drawing: Drawing) => resolveDrawingComponents(drawing, templates);
    sessionStatus.sent(transcript);
    const response = await fetch('/api/scene', {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        ...trafficController.getRequestHeaders(),
      },
      body: JSON.stringify({
        transcript,
        previous: prior,
        layout: requestedLayout,
        sessionKey: temporaryApiKey,
        model: activeModelName,
        appearance: activeTheme,
        visualProtocol: isFreeformDrawingEnabled ? 7 : 4,
        components: offeredComponents,
        changeStart: change?.start ?? transcript.length,
        changeType: layoutChanged ? 'presentation' : change!.type,
        ...(drawingRepair ? { drawingRepair } : {}),
      }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw Error(body.error || 'Could not connect to the model. Try again.');
    }
    if (isFreeformDrawingEnabled && response.headers.get('X-Model')) {
      drawingModels.main = response.headers.get('X-Model')!;
      updateModelRoutingLabel();
    }
    let previousSignature = '';
    const output = await consumeResponses(response.body, (text) => {
      try {
        const preview = isFreeformDrawingEnabled
          ? partialFreeformDecision(text, prior, resolveDrawing)
          : null;
        const next = preview
          ? rebaseMainPreview(preview, currentScene)
          : !isFreeformDrawingEnabled || /"scene"\s*:/.test(text)
            ? partialVisualDecision(text, prior, 4)
            : null;
        const signature = next && JSON.stringify(next);
        if (signature && signature !== previousSignature) {
          previousSignature = signature;
          onPartial(next);
        }
      } catch {
        /* Wait for the next complete, valid component. */
      }
    });
    if (signal.aborted) throw new DOMException('The discussion changed.', 'AbortError');
    const raw = JSON.parse(output);
    let decision: SceneDecision;
    try {
      if (isFreeformDrawingEnabled && Array.isArray(raw.drawings)) {
        raw.drawings = raw.drawings.map(resolveDrawing);
      }
      decision =
        isFreeformDrawingEnabled && Array.isArray(raw.drawings)
          ? rebaseMainDecision(raw, prior, committedScene)
          : readVisualDecision(raw, prior);
    } catch (error) {
      const attempt = (drawingRepair?.attempt ?? 0) + 1;
      if (!isFreeformDrawingEnabled || attempt > 2 || signal.aborted) throw error;
      const reason = getErrorMessage(error);
      emitQualityEvent('wordsmith:drawing-repair', { attempt, reason });
      return generateScene(transcript, signal, onPartial, {
        attempt,
        reason,
        rejectedPatch: output.slice(0, 24000),
      });
    }
    lastInterpretedTranscript = transcript;
    lastInterpretedLayout = requestedLayout;
    return decision;
  }
  function emitQualityEvent(name: string, detail: unknown) {
    if (typeof CustomEvent === 'function')
      document.dispatchEvent?.(
        new CustomEvent(name, {
          detail,
        }),
      );
  }
  function displayVisualReview(review: DrawingReview, task: RefinementTask) {
    const record = backgroundPainters.snapshot().scopes.find((r) => r.id === task.scope_id);
    if (task.signal.aborted || record?.baseVersion !== task.base_version || !record?.workerId)
      return;
    sessionStatus.review(task.workerId, review);
    latestDrawingReview = review;
    ui.update({
      showReview: true,
      reviewSummary:
        review.verdict === 'accept'
          ? review.changed
            ? 'Pixel review: candidate accepted'
            : 'Pixel review: current drawing retained'
          : review.verdict === 'reject'
            ? 'Pixel review: candidate rejected'
            : 'Pixel review: another repair needed',
      reviewFindings: [
        review.summary,
        ...visualFindingKinds.flatMap((kind) =>
          review.findings[kind].map((finding) => `${kind}: ${finding}`),
        ),
      ],
    });
    emitQualityEvent('spoken:visual-review', {
      ...review,
      models: {
        ...drawingModels,
      },
      applied: false,
    });
  }
  async function requestVisualQualityUpdate<Result>(
    path: string,
    payload: object,
    signal: AbortSignal,
  ): Promise<Result> {
    const response = await fetch(path, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ...payload,
        sessionKey: temporaryApiKey,
        visualProtocol: 7,
      }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw Error(body.error || 'The visual review model could not complete the request.');
    }
    const identity = response.headers.get('X-Model');
    if (identity) {
      drawingModels[path === '/api/review' ? 'review' : 'refine'] = identity;
      updateModelRoutingLabel();
    }
    const output = await consumeResponses(response.body, () => {});
    if (signal.aborted) throw new DOMException('Visual review cancelled.', 'AbortError');
    return JSON.parse(output);
  }
  async function generateRefinement(task: RefinementTask) {
    const { scope, scope_id, base_version, transcript, context, signal, pass, feedback } = task;
    // Freeze the appearance of both reviewer images even if the user toggles
    // while a model request is in flight. This never cancels paid model work.
    const appearance = activeTheme;
    const common = {
      scope,
      scope_id,
      base_version,
      transcript: transcript || scope.description || scope.label,
      context,
      pass,
      feedback,
      appearance,
    };
    return runVisualRefinement(task, {
      capture: (drawing, options) =>
        drawingStage.captureDrawing(drawing, {
          ...options,
          theme: appearance,
        }),
      repair: ({ current_image }) =>
        requestVisualQualityUpdate(
          '/api/refine',
          {
            ...common,
            current_image,
            model: drawingModels.refine,
          },
          signal,
        ),
      review: ({ candidate_scope, current_image, candidate_image, changed }) =>
        requestVisualQualityUpdate(
          '/api/review',
          {
            ...common,
            candidate_scope,
            current_image,
            candidate_image,
            changed,
            model: drawingModels.review,
          },
          signal,
        ),
      onReview: (review) => displayVisualReview(review, task),
    });
  }
  function handleTranscriptChange(stableTranscript = ui.getSnapshot().transcript) {
    isShowingPreparedExample = false;
    sessionStatus.transcript(ui.getSnapshot().transcript, {
      connected: isModelConnected || !!temporaryApiKey,
    });
    if (!ui.getSnapshot().transcript.trim()) {
      liveDrawingEngine.reset();
      lastInterpretedTranscript = '';
      committedScene = createEmptyScene();
      ui.update({
        isThinking: false,
      });
      renderScene(committedScene);
      return;
    }
    if (hasModelError) return;
    if (!stableTranscript.trim()) return;
    if (!isModelConnected && !temporaryApiKey) {
      ui.update({
        renderStatus: 'TRANSCRIPT READY · CONNECT A MODEL',
        showModelNotice: true,
        modelMessage:
          'Connect a model to interpret your words. Sample diagrams are available below.',
      });
      return;
    }
    ui.update({
      showModelNotice: false,
    });
    submitTranscript(stableTranscript);
  }
  function submitTranscript(transcript: string) {
    transcript = transcript.trim();
    if (!submittedMemoryEpochs.has(transcript))
      submittedMemoryEpochs.set(transcript, visualMemoryEpoch);
    while (submittedMemoryEpochs.size > 16)
      submittedMemoryEpochs.delete(submittedMemoryEpochs.keys().next().value!);
    liveDrawingEngine.submit(transcript);
    if (
      !currentScene.nodes.length &&
      !liveDrawingEngine.active &&
      ['listening', 'words'].includes(ui.getSnapshot().onboardingPhase) &&
      !onlyVocalFillers(transcript)
    )
      liveDrawingEngine.arm(0);
  }
  function resetCanvas() {
    hasModelError = false;
    ui.update({
      modelStatus: isModelConnected || temporaryApiKey ? 'connected' : 'missing',
    });
    isCameraFollowingSpeech = true;
    manualCameraBounds = null;
    lastInterpretedTranscript = '';
    lastInterpretedLayout = selectedLayout;
    ui.update({
      isThinking: false,
    });
    stopPreparedDemo();
    pauseListening(false, false);
    liveDrawingEngine.reset();
    isShowingPreparedExample = false;
    transcriptBeforeSpeechTurn = '';
    ui.update({
      transcript: '',
    });
    sceneHistory = [];
    committedScene = createEmptyScene();
    zoomLevel = 1;
    renderScene(committedScene);
    ui.update({
      latency: 'Waiting for an idea',
      renderStatus: isModelConnected || temporaryApiKey ? 'MODEL READY' : 'MODEL SETUP REQUIRED',
      showModelNotice: !Boolean(isModelConnected || temporaryApiKey),
      modelNoticeStatus: '',
      modelMessage: 'No API key is saved for this app yet.',
      modelSettingsLabel: isModelConnected || temporaryApiKey ? 'Model settings' : 'Connect model',
    });
  }
  function stopPreparedDemo() {
    clearInterval(demoIntervalId ?? undefined);
    clearTimeout(storyTimeoutId ?? undefined);
    demoIntervalId = storyTimeoutId = null;
    ui.update({
      showStory: false,
      demoLabel: 'Watch a system come to life',
    });
  }
  function showPreparedExample(example: PreparedExample, animate = false) {
    if (example.stages) {
      showPressureStory();
      return;
    }
    const exampleScene = example.scene;
    isCameraFollowingSpeech = window.innerWidth < 600;
    manualCameraBounds = null;
    lastInterpretedTranscript = '';
    ui.update({
      isThinking: false,
    });
    setExamplesOpen(false);
    horizontalPan = verticalPan = 0;
    stopPreparedDemo();
    pauseListening(false, false);
    liveDrawingEngine.reset();
    isShowingPreparedExample = true;
    zoomLevel = 1;
    ui.update({
      transcript: example.text,
    });
    transcriptBeforeSpeechTurn = example.text;
    sessionStatus.transcript(example.text, {
      sample: true,
      connected: isModelConnected || !!temporaryApiKey,
    });
    ui.update({
      renderStatus: 'SAMPLE DIAGRAM · NOT LIVE AI',
      latency: 'Sample component library',
      showModelNotice: true,
      modelMessage:
        isModelConnected || temporaryApiKey
          ? 'Prepared example. Start speaking to make it your own.'
          : 'Prepared example. Connect a model to explore your own idea.',
      showRetry: false,
    });
    if (!animate) {
      renderScene(
        Array.isArray(exampleScene.illustrations)
          ? validateExplanationScene(exampleScene)
          : Array.isArray(exampleScene.groups)
            ? validateRichScene(exampleScene)
            : validateScene(exampleScene),
        {
          remember: true,
          focusIds: [
            exampleScene.nodes.find((node) => node.emphasis === 'hero')?.id ||
              exampleScene.nodes[0]?.id,
          ].filter((value): value is NonNullable<typeof value> => !!value),
        },
      );
      return;
    }
    let count = 1;
    function tick() {
      const nodes = exampleScene.nodes.slice(0, count);
      const ids = new Set(nodes.map((n) => n.id));
      renderScene(
        (Array.isArray(exampleScene.groups) ? validateRichScene : validateScene)({
          ...exampleScene,
          nodes,
          edges: exampleScene.edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
        }),
      );
      if (count++ >= exampleScene.nodes.length) {
        stopPreparedDemo();
        renderScene(
          Array.isArray(exampleScene.groups)
            ? validateRichScene(exampleScene)
            : validateScene(exampleScene),
          {
            remember: true,
          },
        );
      }
    }
    ui.update({
      demoLabel: 'Stop sample —',
    });
    tick();
    demoIntervalId = setInterval(tick, 550);
  }
  function setDrawingMode(freeform: boolean) {
    ui.update({
      selectedLayout: 'auto',
    });
    isFreeformDrawingEnabled = freeform;
    liveDrawingEngine.reset();
    lastInterpretedTranscript = '';
    selectedLayout = 'auto';
    ui.update({
      isFreeformMode: !!freeform,
      isViewMenuOpen: false,
    });
    if (!isShowingPreparedExample && ui.getSnapshot().transcript.trim()) handleTranscriptChange();
  }
  function showModelConnectionFeedback(message: string, state = 'error') {
    ui.update({
      showModelFeedback: true,
      modelFeedback: message,
      modelFeedbackStatus: state,
    });
  }
  function setModelConnectionBusy(busy: boolean) {
    isCheckingModelConnection = busy;
    ui.update({
      isCheckingConnection: busy,
      connectButtonLabel: busy
        ? 'Checking connection…'
        : isModelConnected
          ? 'Test saved connection'
          : 'Save app connection',
      areModelInputsDisabled: busy || isModelConnected,
    });
  }
  function openModelConnectionDialog() {
    setExamplesOpen(false);
    ui.update({
      isViewMenuOpen: false,
      isModelDialogOpen: true,
      showModelFeedback: false,
    });
    if (temporaryApiKey && !isModelConnected)
      ui.update({
        modelKey: temporaryApiKey,
      });
    ui.update({
      disconnectButtonLabel:
        modelConnectionSource === 'app'
          ? 'Disconnect app'
          : modelConnectionSource === 'browser'
            ? 'Forget this browser'
            : 'Clear session key',
      modelKeyPlaceholder: isModelConnected ? 'Saved connection' : 'Your API key',
      connectButtonLabel: isModelConnected ? 'Test saved connection' : 'Save app connection',
    });
    updateConnectionPermissions();
  }
  function closeModelConnectionDialog() {
    modelConnectionAttempt++;
    modelConnectionAbortController?.abort();
    setModelConnectionBusy(false);
    ui.update({
      isModelDialogOpen: false,
    });
  }
  async function connectModel(event?: Event) {
    event?.preventDefault();
    if (!canManageModel) return;
    if (isCheckingModelConnection) return;
    const key = ui.getSnapshot().modelKey.trim();
    const selectedModel = ui.getSnapshot().selectedModel.trim() || 'gpt-4.1-mini';
    if (!key && !isModelConnected) {
      showModelConnectionFeedback('Paste your OpenAI API key above, then press Connect model.');
      ui.update({
        isModelKeyInvalid: true,
      });
      getElement('key').focus();
      return;
    }
    ui.update({
      isModelKeyInvalid: false,
    });
    const attempt = ++modelConnectionAttempt;
    const checkController = new AbortController();
    modelConnectionAbortController = checkController;
    const timeout = setTimeout(() => checkController.abort(), 40000);
    setModelConnectionBusy(true);
    showModelConnectionFeedback(
      'Checking your API key, model access, and available credit…',
      'checking',
    );
    let connectionVerified = false;
    try {
      const response = await fetch('/api/connection', {
        method: 'POST',
        credentials: 'same-origin',
        signal: checkController.signal,
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionKey: key,
          model: selectedModel,
        }),
      });
      const result = await response.json().catch(() => {
        throw Error(
          'The connection service returned an unreadable response. Reload the page and try again.',
        );
      });
      if (attempt !== modelConnectionAttempt) return;
      if (!response.ok || result.connected !== true)
        throw Error(result.error || 'The model connection could not be verified. Try again.');
      connectionVerified = true;
      modelConnectionAbortController = null;
      liveDrawingEngine.reset();
      lastInterpretedTranscript = '';
      hasModelError = false;
      isModelConnected = result.remembered === true || isModelConnected;
      modelConnectionSource = result.connectionSource || modelConnectionSource;
      temporaryApiKey = result.remembered ? '' : key;
      ui.update({
        modelKey: '',
      });
      activeModelName = result.model || selectedModel;
      ui.update({
        modelStatusLabel: 'AI connected · ' + getActiveDrawingModelName(),
        modelStatus: 'connected',
      });
      setModelConnectionBusy(false);
      closeModelConnectionDialog();
      ui.update({
        showModelNotice: true,
        modelNoticeStatus: 'success',
        modelMessage:
          result.connectionSource === 'app'
            ? 'Connected. Saved for this canvas on all your devices.'
            : result.remembered
              ? 'Connected. This browser will remember your model.'
              : 'Connected to ' +
                activeModelName +
                '. Start listening or type an idea to generate a diagram.',
        modelSettingsLabel: 'Model settings',
        showRetry: false,
        renderStatus: isShowingPreparedExample
          ? 'MODEL CONNECTED · SAMPLE DIAGRAM DISPLAYED'
          : 'MODEL CONNECTED · READY TO LISTEN',
      });
      if (!isShowingPreparedExample && ui.getSnapshot().transcript.trim()) handleTranscriptChange();
      else if (!currentScene.nodes.length) renderScene(createEmptyScene());
    } catch (error) {
      if (attempt !== modelConnectionAttempt) return;
      showModelConnectionFeedback(
        connectionVerified
          ? 'The model accepted the connection, but the page could not finish updating. Reload the app and try again.'
          : isAbortError(error)
            ? 'The connection check timed out. Check your network and try again.'
            : error instanceof TypeError
              ? 'Could not reach the connection service. Check your network and try again.'
              : getErrorMessage(error),
      );
      ui.update({
        connectButtonLabel: 'Try connection again',
      });
    } finally {
      clearTimeout(timeout);
      if (attempt === modelConnectionAttempt) {
        setModelConnectionBusy(false);
      }
    }
  }
  function setTranscriptOpen(open: boolean, { focus = true } = {}) {
    ui.update({
      isTranscriptOpen: open,
    });
    if (open) {
      setExamplesOpen(false);
      ui.update({
        isViewMenuOpen: false,
      });
      if (focus) afterLayout(() => getElement('transcript')?.focus());
    }
    afterLayout(updateCameraView);
  }
  function setExamplesOpen(open: boolean) {
    ui.update({
      isExamplesOpen: !!open,
    });
    if (open) {
      setTranscriptOpen(false);
      ui.update({
        isViewMenuOpen: false,
      });
    }
  }
  listen(document, 'keydown', (event) => {
    if (ui.getSnapshot().onboardingPhase !== 'off') return;
    if (event.key === 'Escape') {
      ui.update({
        isPresentationMode: false,
      });
      setTranscriptOpen(false);
      setExamplesOpen(false);
      ui.update({
        isViewMenuOpen: false,
      });
    }
    const editing =
      ['INPUT', 'TEXTAREA', 'BUTTON', 'SUMMARY'].includes((event.target as HTMLElement).tagName) ||
      (event.target as HTMLElement).isContentEditable;
    if (
      editing ||
      ui.getSnapshot().isModelDialogOpen ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.repeat
    )
      return;
    if (event.code === 'Space') {
      event.preventDefault();
      if (ui.getSnapshot().isSpeechSupported) toggleMicrophone();
    }
    if (event.key.toLowerCase() === 't') {
      event.preventDefault();
      toggleTranscript();
    }
  });
  listen(getElement('visual'), 'pointerdown', (event) => {
    if (event.button !== 0) return;
    stopFollowing();
    updateCameraView();
    const rect = getElement('visual').getBoundingClientRect();
    activePanGesture = {
      x: event.clientX,
      y: event.clientY,
      panX: horizontalPan,
      panY: verticalPan,
      scale: Math.min(
        rect.width / canvasCamera.current.width,
        rect.height / canvasCamera.current.height,
      ),
    };
    getElement('visual').setPointerCapture(event.pointerId);
    getElement('visual').dataset.dragging = 'true';
  });
  listen(getElement('visual'), 'pointermove', (event) => {
    if (!activePanGesture) return;
    horizontalPan =
      activePanGesture.panX - (event.clientX - activePanGesture.x) / activePanGesture.scale;
    verticalPan =
      activePanGesture.panY - (event.clientY - activePanGesture.y) / activePanGesture.scale;
    updateCameraView();
  });
  function stopPanning() {
    activePanGesture = null;
    getElement('visual').dataset.dragging = 'false';
  }
  listen(getElement('visual'), 'pointerup', stopPanning);
  listen(getElement('visual'), 'pointercancel', stopPanning);
  function showStoryChapter(index: number) {
    clearTimeout(storyTimeoutId ?? undefined);
    storyTimeoutId = null;
    currentStoryIndex = index;
    const step = pressureStory.stages[index];
    ui.update({
      transcript: step.text,
    });
    transcriptBeforeSpeechTurn = step.text;
    ui.update({
      showStory: true,
      storyChapter: String(index + 1).padStart(2, '0') + ' / ' + step.chapter,
      storyNextLabel: step.next,
      showNextStory: !!step.next,
    });
    renderScene(step.scene, {
      remember: true,
      focusIds: [index === 0 ? 'api' : index === 1 ? 'queue' : 'workers'],
    });
    if (index < pressureStory.stages.length - 1)
      storyTimeoutId = setTimeout(() => showStoryChapter(index + 1), 6500);
  }
  function showPressureStory() {
    stopPreparedDemo();
    pauseListening(false, false);
    liveDrawingEngine.reset();
    isShowingPreparedExample = true;
    lastInterpretedTranscript = '';
    setExamplesOpen(false);
    isCameraFollowingSpeech = window.innerWidth < 600;
    manualCameraBounds = null;
    zoomLevel = 1;
    horizontalPan = verticalPan = 0;
    ui.update({
      renderStatus: 'PREPARED ANIMATION · NOT LIVE AI',
      latency: 'Illustrative motion',
      showModelNotice: true,
      modelMessage: 'Prepared example. Speak your own changes to build a live scene.',
      showRetry: false,
      demoLabel: 'Pause the story',
    });
    showStoryChapter(0);
  }
  function updateMicrophoneControls() {
    microphoneBroker.setMuted(isMicrophoneMuted);
    recordingController.setMicrophoneMuted(isMicrophoneMuted);
    sessionStatus.microphone(
      isListening,
      isMicrophoneMuted,
      recordingController.sessionRecorder.hasAudio,
    );
    ui.update({
      isListening: isListening,
      isSpeechSupported: canUseSpeech(),
      microphoneLabel: !canUseSpeech()
        ? 'Type your thought'
        : ui.getSnapshot().isSpeechConnecting
          ? 'Connecting speech…'
          : isListening
            ? 'Pause listening'
            : isMicrophoneMuted
              ? 'Resume speaking'
              : 'Start speaking',
      isMuteDisabled:
        !isListening && !isMicrophoneMuted && !recordingController.sessionRecorder.hasAudio,
      isMicrophoneMuted: isMicrophoneMuted,
      muteTitle: isMicrophoneMuted
        ? 'Unmute microphone'
        : isListening || recordingController.sessionRecorder.hasAudio
          ? 'Mute microphone'
          : 'Start speaking to enable mute',
    });
  }
  function canUseSpeech() {
    return ui.getSnapshot().speechProvider === 'realtime'
      ? isStreamingSpeechAvailable &&
          (typeof RTCPeerConnection !== 'undefined' || typeof WebSocket !== 'undefined') &&
          !!navigator.mediaDevices?.getUserMedia
      : !!BrowserSpeechRecognition;
  }
  function stopRealtimeSpeech(shouldDrain: boolean) {
    const current = realtimeSpeech;
    if (!current) return;
    if (!shouldDrain) {
      speechEpoch++;
      realtimeSpeech = null;
      current.dispose();
      ui.update({ isSpeechConnecting: false });
      return;
    }
    void current
      .stop({ drain: true })
      .catch(() => {})
      .finally(() => {
        if (realtimeSpeech !== current || isDisposed) return;
        realtimeSpeech = null;
        ui.update({ isSpeechConnecting: false });
      });
  }
  async function startRealtimeSpeech() {
    stopRealtimeSpeech(false);
    const epoch = ++speechEpoch;
    const prefix = ui.getSnapshot().transcript.trim();
    const append = (text: string) => [prefix, text.trim()].filter(Boolean).join(' ');
    try {
      const settings = ui.getSnapshot();
      const config = normalizeTranscriptionConfig({
        language: settings.speechLanguage,
        glossary: settings.speechGlossary,
        context: prefix,
      });
      ui.update({ speechSettingsError: '', isSpeechConnecting: true });
      let lastSpeechStatus = '';
      const speech = new RealtimeTranscription({
        preferredTransport: preferredSpeechTransport,
        acquireMicrophone: () => microphoneBroker.acquire(),
        async fetchSession({ signal, ...sessionConfig }) {
          const response = await fetch('/api/transcription/session', {
            method: 'POST',
            signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(sessionConfig),
          });
          const body = await response.json();
          if (!response.ok) throw Error(body.error || 'AI transcription could not connect.');
          if (typeof body.value !== 'string' || typeof body.expiresAt !== 'number')
            throw Error('The transcription service returned an invalid session.');
          return { value: body.value, expiresAt: body.expiresAt };
        },
        onTranscript({ committed, interim, stable }) {
          if (isDisposed || epoch !== speechEpoch) return;
          ui.update({ transcript: append([committed, interim].filter(Boolean).join(' ')) });
          handleTranscriptChange(
            ['listening', 'words'].includes(ui.getSnapshot().onboardingPhase)
              ? append([committed, interim].filter(Boolean).join(' '))
              : append(stable),
          );
        },
        onState(state) {
          if (isDisposed || epoch !== speechEpoch) return;
          if (state.status === lastSpeechStatus && !state.gap && !state.error) return;
          lastSpeechStatus = state.status;
          if (state.status === 'error') {
            realtimeSpeech?.dispose();
            realtimeSpeech = null;
            isListening = false;
            ui.update({
              isSpeechConnecting: false,
              microphoneStatus:
                state.error ||
                'AI speech stopped. Start again or select Browser speech in session settings.',
            });
            updateMicrophoneControls();
          } else if (state.status === 'connecting') {
            ui.update({
              isSpeechConnecting: true,
              microphoneStatus:
                state.error ||
                (state.gap
                  ? 'Speech connection interrupted. Reconnecting; repeat words spoken during the gap.'
                  : 'Connecting AI speech…'),
            });
            updateMicrophoneControls();
          } else if (state.status === 'listening') {
            if (realtimeSpeech) {
              preferredSpeechTransport = realtimeSpeech.transport;
              saveLocalSetting('wordsmith-speech-transport', preferredSpeechTransport);
            }
            ui.update({
              isSpeechConnecting: false,
              microphoneStatus:
                state.error || 'AI speech is listening. Technical terms use your glossary.',
            });
            updateMicrophoneControls();
          } else if (state.status === 'idle') {
            ui.update({ isSpeechConnecting: false });
          } else if (state.status === 'muted') {
            ui.update({ isSpeechConnecting: false });
            updateMicrophoneControls();
          }
        },
      });
      realtimeSpeech = speech;
      await speech.start(config);
    } catch (error) {
      if (isDisposed || epoch !== speechEpoch) return;
      isListening = false;
      ui.update({
        isSpeechConnecting: false,
        microphoneStatus: getErrorMessage(error),
        speechSettingsError: getErrorMessage(error),
      });
      updateMicrophoneControls();
    }
  }
  function startSpeechRecognition() {
    if (!isListening || isSpeechRecognitionActive) return;
    try {
      speechRecognition.lang = ui.getSnapshot().speechLanguage || 'en';
      speechRecognition.start();
      isSpeechRecognitionActive = true;
    } catch {
      isListening = false;
      isAcceptingSpeechResults = false;
      isSpeechRecognitionActive = false;
      updateMicrophoneControls();
      ui.update({
        microphoneStatus: 'Recognition stopped. Press Start to resume.',
      });
    }
  }
  function pauseListening(mute = false, shouldDrain = true) {
    shouldResumeListeningAfterUnmute = isListening;
    isListening = false;
    isMicrophoneMuted = mute || recordingController.sessionRecorder.hasAudio;
    isAcceptingSpeechResults = false;
    shouldRestartRecognition = false;
    clearTimeout(recognitionRestartTimeoutId ?? undefined);
    if (realtimeSpeech) {
      if (mute) realtimeSpeech.setMuted(true);
      else stopRealtimeSpeech(shouldDrain);
    }
    updateMicrophoneControls();
    if (isSpeechRecognitionActive) {
      try {
        speechRecognition.stop();
      } catch {
        isSpeechRecognitionActive = false;
      }
    }
    ui.update({
      microphoneStatus: isMicrophoneMuted
        ? 'Microphone muted. Your canvas stays here.'
        : 'Paused. Pick up where you left off.',
    });
  }
  function resumeListening() {
    const shouldResumeRealtimeSpeech =
      !!realtimeSpeech && isMicrophoneMuted && shouldResumeListeningAfterUnmute;
    stopPreparedDemo();
    if (isShowingPreparedExample) {
      isCameraFollowingSpeech = true;
      manualCameraBounds = null;
      liveDrawingEngine.reset();
      lastInterpretedTranscript = '';
      isShowingPreparedExample = false;
      ui.update({
        transcript: '',
      });
      committedScene = createEmptyScene();
      renderScene(committedScene);
    }
    if (!isSpeechRecognitionActive) {
      transcriptBeforeSpeechTurn = ui.getSnapshot().transcript;
      browserCommittedTranscript = transcriptBeforeSpeechTurn;
    }
    isMicrophoneMuted = false;
    shouldResumeListeningAfterUnmute = false;
    isListening = true;
    updateMicrophoneControls();
    if (ui.getSnapshot().speechProvider === 'realtime') {
      if (realtimeSpeech && shouldResumeRealtimeSpeech) realtimeSpeech.setMuted(false);
      else void startRealtimeSpeech();
      return;
    }
    if (isSpeechRecognitionActive) {
      shouldRestartRecognition = true;
      ui.update({
        microphoneStatus: 'Resuming microphone…',
      });
    } else startSpeechRecognition();
  }
  const BrowserSpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (BrowserSpeechRecognition) {
    speechRecognition = new BrowserSpeechRecognition();
    speechRecognition.continuous = true;
    speechRecognition.interimResults = true;
    speechRecognition.lang = ui.getSnapshot().speechLanguage || 'en';
    speechRecognition.onstart = () => {
      isSpeechRecognitionActive = true;
      if (!isListening) {
        isAcceptingSpeechResults = false;
        try {
          speechRecognition.stop();
        } catch {
          isSpeechRecognitionActive = false;
        }
        return;
      }
      isAcceptingSpeechResults = true;
      ui.update({
        microphoneStatus: 'Browser speech is listening. Keep thinking out loud.',
      });
    };
    speechRecognition.onresult = (event) => {
      if (!isListening || !isAcceptingSpeechResults) return;
      let complete = '';
      let interim = '';
      for (let i = 0; i < event.results.length; i++) {
        if (event.results[i].isFinal) complete += event.results[i][0].transcript + ' ';
        else interim += event.results[i][0].transcript;
      }
      ui.update({
        transcript: (transcriptBeforeSpeechTurn + ' ' + complete + ' ' + interim).trim(),
      });
      browserCommittedTranscript = (transcriptBeforeSpeechTurn + ' ' + complete).trim();
      handleTranscriptChange();
    };
    speechRecognition.onerror = (event) => {
      if (isMicrophoneMuted || (!isListening && event.error === 'aborted')) return;
      if (
        ['not-allowed', 'service-not-allowed', 'audio-capture', 'network'].includes(event.error)
      ) {
        isListening = false;
        isAcceptingSpeechResults = false;
        shouldRestartRecognition = false;
        updateMicrophoneControls();
      }
      ui.update({
        microphoneStatus:
          event.error === 'not-allowed'
            ? 'Microphone access was denied. Allow it in browser settings, or type below.'
            : 'Speech recognition: ' + event.error + '. You can type below.',
      });
    };
    speechRecognition.onend = () => {
      isSpeechRecognitionActive = false;
      isAcceptingSpeechResults = false;
      transcriptBeforeSpeechTurn = browserCommittedTranscript;
      if (isListening || shouldRestartRecognition) {
        shouldRestartRecognition = false;
        recognitionRestartTimeoutId = setTimeout(startSpeechRecognition, 300);
      }
    };
  } else {
    ui.update({
      isSpeechSupported: false,
      microphoneLabel: 'Type your thought',
      microphoneStatus: 'Try Chrome or Edge for microphone input, or type below.',
    });
  }
  renderScene(currentScene);
  setTranscriptOpen(window.innerWidth >= 1000, {
    focus: false,
  });
  function updateConnectionPermissions() {
    ui.update({
      canManageModel,
    });
    if (!canManageModel) {
      ui.update({
        modelIntro: 'Connected for this shared canvas.',
        modelHelp: isModelConnected
          ? 'You can draw with the connected model. No API key is needed.'
          : 'The owner needs to connect a model for this canvas.',
        modelNote:
          'This canvas shares the owner’s model connection and API quota. Connection settings are managed by the owner.',
      });
    }
  }
  fetch('/api/config', {
    credentials: 'same-origin',
    signal: configurationRequest.signal,
  })
    .then((response) => {
      if (!response.ok) throw Error();
      return response.json();
    })
    .then((config) => {
      if (isDisposed) return;
      trafficController.configureTrafficControls(config);
      canManageModel = config.canManageModel !== false;
      isModelConnected = config.configured;
      isStreamingSpeechAvailable = config.transcription === 'realtime';
      if (!isStreamingSpeechAvailable && ui.getSnapshot().speechProvider === 'realtime')
        ui.update({ speechProvider: 'browser' });
      updateMicrophoneControls();
      modelConnectionSource = config.connectionSource || (isModelConnected ? 'server' : 'none');
      ui.update({
        modelStatus: temporaryApiKey || isModelConnected ? 'connected' : 'missing',
      });
      activeModelName = config.model;
      ui.update({
        selectedModel: activeModelName,
      });
      if (config.visual_models)
        drawingModels = {
          ...drawingModels,
          ...config.visual_models,
        };
      updateModelRoutingLabel();
      ui.update({
        modelSettingsLabel:
          isModelConnected || temporaryApiKey ? 'Model settings' : 'Save app connection',
        areModelInputsDisabled: isModelConnected || isCheckingModelConnection,
      });
      if (!temporaryApiKey)
        ui.update({
          modelStatusLabel: isModelConnected
            ? 'Model remembered · ' +
              getActiveDrawingModelName() +
              (isFreeformDrawingEnabled ? ' · visual review ' + drawingModels.review : '')
            : 'Model setup required',
        });
      if (!isShowingPreparedExample && !temporaryApiKey) {
        ui.update({
          renderStatus: isModelConnected ? 'MODEL READY' : 'MODEL SETUP REQUIRED',
          showModelNotice: !isModelConnected,
        });
      }
      ui.update({
        modelHelp: isModelConnected
          ? modelConnectionSource === 'app'
            ? 'Your model is saved for this canvas on all your devices.'
            : modelConnectionSource === 'browser'
              ? 'Your model is remembered on this browser. No key entry needed.'
              : 'A server model is configured. No key entry needed.'
          : 'No API key is saved for this app yet. Save it once below to enable all your devices.',
      });
      updateConnectionPermissions();
      sessionStatus.transcript(ui.getSnapshot().transcript, {
        sample: isShowingPreparedExample,
        connected: isModelConnected || !!temporaryApiKey,
      });
      if (!currentScene.nodes.length) renderScene(currentScene);
      if (!isShowingPreparedExample && ui.getSnapshot().transcript.trim()) handleTranscriptChange();
    })
    .catch(() => {
      if (isDisposed) return;
      ui.update({
        modelStatusLabel: 'Model service unavailable',
        modelStatus: 'error',
        showModelNotice: true,
        modelMessage: 'The model service could not be reached. Reload or try again shortly.',
      });
    });
  let wasCompactViewport = window.innerWidth < 600;
  let wasDesktopViewport = window.innerWidth >= 1000;
  listen(window, 'resize', () => {
    const isDesktopViewport = window.innerWidth >= 1000;
    if (isDesktopViewport !== wasDesktopViewport) {
      wasDesktopViewport = isDesktopViewport;
      const state = ui.getSnapshot();
      if (state.onboardingPhase === 'off' && !state.isTranscriptCompact)
        setTranscriptOpen(isDesktopViewport, { focus: false });
    }
    const isCompactViewport = window.innerWidth < 600;
    if (isCompactViewport === wasCompactViewport) {
      updateCameraView();
      return;
    }
    wasCompactViewport = isCompactViewport;
    manualCameraBounds = null;
    if (isCompactViewport && isShowingPreparedExample) isCameraFollowingSpeech = true;
    zoomLevel = 1;
    horizontalPan = verticalPan = 0;
    renderScene(currentScene);
  });
  ui.update({
    isReady: true,
  });
  const openRecording = () => {
    ui.update({
      isViewMenuOpen: false,
      isTranscriptCompact: false,
    });
    setTranscriptOpen(true, {
      focus: false,
    });
    afterLayout(() => {
      getElement('recording-section')?.scrollIntoView({
        block: 'nearest',
      });
      getElement('record-session')?.focus();
    });
  };
  const clearCanvas = resetCanvas;
  const undoVisual = () => {
    if (sceneHistory.length) {
      liveDrawingEngine.reset();
      committedScene = sceneHistory.pop()!;
      renderScene(committedScene);
      ui.update({
        renderStatus: 'PREVIOUS VISUAL · AWAITING NEW WORDS',
      });
    }
  };
  const toggleRefinements = () => {
    backgroundPainterError = '';
    const resume =
      backgroundPainters.paused || backgroundPainters.cancelled || areBackgroundPaintersCancelled;
    areBackgroundPaintersCancelled = false;
    backgroundPainters.setPaused(!resume);
    updateBackgroundPainterStatus();
  };
  const cancelRefinements = () => {
    areBackgroundPaintersCancelled = true;
    backgroundPainters.cancel();
    updateBackgroundPainterStatus();
  };
  const openModelDialog = openModelConnectionDialog;
  const closeModelDialog = closeModelConnectionDialog;
  const disconnectModel = async () => {
    if (!canManageModel) return;
    liveDrawingEngine.reset();
    try {
      const response = await fetch('/api/connection', {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!response.ok) throw Error();
      const result = await response.json();
      isModelConnected = result.configured;
      modelConnectionSource = result.connectionSource || 'none';
      activeModelName = result.model || 'gpt-4.1-mini';
    } catch {
      showModelConnectionFeedback('The saved connection could not be removed. Try again.');
      return;
    }
    hasModelError = false;
    temporaryApiKey = '';
    ui.update({
      modelKey: '',
    });
    closeModelConnectionDialog();
    ui.update({
      modelStatusLabel: isModelConnected
        ? 'Model remembered · ' + getActiveDrawingModelName()
        : 'Model setup required',
      showModelNotice: !isModelConnected,
      modelNoticeStatus: '',
      modelMessage: 'No API key is saved for this app yet.',
      modelSettingsLabel: 'Connect model',
      modelStatus: isModelConnected ? 'connected' : 'missing',
    });
  };
  const retryGeneration = () => {
    hasModelError = false;
    liveDrawingEngine.reset();
    lastInterpretedTranscript = '';
    handleTranscriptChange();
  };
  const toggleTranscript = () => {
    if (ui.getSnapshot().isTranscriptCompact && ui.getSnapshot().isTranscriptOpen) {
      ui.update({ isTranscriptCompact: false });
      saveLocalSetting('davinci:compact-transcript', 'off');
      setTranscriptOpen(true, { focus: false });
      return;
    }
    setTranscriptOpen(!ui.getSnapshot().isTranscriptOpen);
  };
  const closeTranscript = () => {
    setTranscriptOpen(false);
    document.querySelector<HTMLElement>('#view-menu > summary')?.focus();
  };
  const openTranscript = () => {
    ui.update({ isTranscriptCompact: false });
    saveLocalSetting('davinci:compact-transcript', 'off');
    setTranscriptOpen(true);
  };
  const minimizeTranscript = () => {
    saveLocalSetting('davinci:compact-transcript', 'on');
    ui.update({ isTranscriptCompact: true });
    setTranscriptOpen(true, { focus: false });
    document.querySelector<HTMLElement>('#view-menu > summary')?.focus();
  };
  const toggleExamples = () => setExamplesOpen(!ui.getSnapshot().isExamplesOpen);
  const closeExamples = () => setExamplesOpen(false);
  const togglePresentation = () => {
    ui.update({
      isPresentationMode: !ui.getSnapshot().isPresentationMode,
    });
    setTranscriptOpen(false);
    setExamplesOpen(false);
    ui.update({
      isViewMenuOpen: false,
    });
    updateCameraView();
  };
  const zoomIn = () => {
    stopFollowing();
    zoomLevel = Math.min(3, zoomLevel * 1.2);
    updateCameraView();
  };
  const zoomOut = () => {
    stopFollowing();
    zoomLevel = Math.max(0.45, zoomLevel / 1.2);
    updateCameraView();
  };
  const fitCanvas = () => {
    isCameraFollowingSpeech = false;
    manualCameraBounds = null;
    zoomLevel = 1;
    horizontalPan = verticalPan = 0;
    updateCameraView();
  };
  const toggleFollow = () => {
    if (isCameraFollowingSpeech) stopFollowing();
    else {
      isCameraFollowingSpeech = true;
      manualCameraBounds = null;
      zoomLevel = 1;
      horizontalPan = verticalPan = 0;
    }
    updateCameraView();
  };
  const exportSvg = () => {
    sceneRenderer.finish();
    const svg = getElement('visual').cloneNode(true) as SVGSVGElement;
    svg.setAttribute('xmlns', String(svgNamespace));
    svg.setAttribute('viewBox', `0 0 ${sceneBounds.width} ${sceneBounds.height}`);
    svg.setAttribute('width', String(sceneBounds.width));
    svg.setAttribute('height', String(sceneBounds.height));
    if (currentScene.behaviors?.length) drawingStage.exportOverlay(svg);
    themeCanvasSVG(svg, activeTheme);
    const background = createSvgElement('rect', {
      x: 0,
      y: 0,
      width: sceneBounds.width,
      height: sceneBounds.height,
      fill: canvasTheme(activeTheme).background,
    });
    svg.insertBefore(background, svg.firstChild);
    const data = new Blob([new XMLSerializer().serializeToString(svg)], {
      type: 'image/svg+xml',
    });
    const url = URL.createObjectURL(data);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'davinci.svg';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const nextStoryChapter = () => {
    if (currentStoryIndex < pressureStory.stages.length - 1)
      showStoryChapter(currentStoryIndex + 1);
  };
  const toggleDemo = () => {
    if (demoIntervalId || storyTimeoutId) stopPreparedDemo();
    else showPressureStory();
  };
  const toggleMotion = () => {
    drawingStage.setMotionPaused(!drawingStage.motionPaused);
    ui.update({
      isMotionPaused: drawingStage.motionPaused,
    });
  };
  const nextAnimationFrame = () => {
    drawingStage.nextExplanationStep();
    ui.update({
      isMotionPaused: true,
    });
  };
  const replayAnimation = () => {
    drawingStage.replayExplanation();
    ui.update({
      isMotionPaused: false,
    });
  };
  const toggleMute = () => {
    if (isMicrophoneMuted) {
      if (canUseSpeech() && shouldResumeListeningAfterUnmute) resumeListening();
      else {
        isMicrophoneMuted = false;
        updateMicrophoneControls();
      }
    } else if (isListening) pauseListening(true);
    else if (recordingController.sessionRecorder.hasAudio) {
      shouldResumeListeningAfterUnmute = false;
      isMicrophoneMuted = true;
      updateMicrophoneControls();
    }
  };
  const updateTranscript = (transcript: string) => {
    ui.update({
      transcript,
    });
    stopPreparedDemo();
    if (realtimeSpeech || (isSpeechRecognitionActive && isListening)) pauseListening(false, false);
    transcriptBeforeSpeechTurn = ui.getSnapshot().transcript;
    // A manual rewrite invalidates any response for the replaced discussion.
    if (
      liveDrawingEngine.active &&
      !ui.getSnapshot().transcript.startsWith(liveDrawingEngine.active.text)
    )
      liveDrawingEngine.reset();
    handleTranscriptChange();
  };
  function toggleMicrophone() {
    if (!canUseSpeech()) return;
    if (isListening) pauseListening();
    else resumeListening();
  }
  function selectLayout(layout: string) {
    horizontalPan = verticalPan = 0;
    zoomLevel = 1;
    manualCameraBounds = null;
    isCameraFollowingSpeech = false;
    selectedLayout = layout;
    if (layout !== 'auto') {
      isFreeformDrawingEnabled = false;
      ui.update({
        isFreeformMode: false,
      });
    }
    ui.update({
      selectedLayout: layout,
    });
    renderScene(currentScene);
    if (
      !isShowingPreparedExample &&
      (isModelConnected || temporaryApiKey) &&
      ui.getSnapshot().transcript.trim()
    ) {
      liveDrawingEngine.reset();
      submitTranscript(ui.getSnapshot().transcript);
    }
  }
  function listen<EventName extends keyof WindowEventMap>(
    target: EventTarget,
    event: EventName,
    handler: (event: WindowEventMap[EventName]) => void,
  ) {
    target?.addEventListener?.(event, handler as EventListener);
    cleanups.push(() => target?.removeEventListener?.(event, handler as EventListener));
  }
  async function dispose() {
    if (isDisposed) return;
    isDisposed = true;
    configurationRequest.abort();
    stopPreparedDemo();
    clearTimeout(recognitionRestartTimeoutId ?? undefined);
    modelConnectionAttempt++;
    modelConnectionAbortController?.abort();
    isListening = false;
    isAcceptingSpeechResults = false;
    shouldRestartRecognition = false;
    stopRealtimeSpeech(false);
    if (speechRecognition) {
      speechRecognition.onend = null;
      speechRecognition.onresult = null;
      speechRecognition.onstart = null;
      speechRecognition.onerror = null;
      try {
        speechRecognition.stop();
      } catch {}
    }
    liveDrawingEngine.reset();
    backgroundPainters.reset();
    componentMemory.dispose();
    reviewMemoryEpochs.clear();
    submittedMemoryEpochs.clear();
    sessionStatus.dispose();
    trafficController.dispose();
    for (const cleanup of cleanups) cleanup();
    if (typeof cancelAnimationFrame === 'function') {
      for (const frameId of pendingLayoutFrames) cancelAnimationFrame(frameId);
    }
    pendingLayoutFrames.clear();
    await recordingController.dispose();
    microphoneBroker.dispose();
    painterCursorOverlay.dispose();
    sceneRenderer.clear();
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(canvasCamera.frame ?? 0);
    drawingStage.dispose?.();
    themeController.dispose?.();
  }
  return {
    actions: {
      acquireMicrophone: () => microphoneBroker.acquire(),
      startFirstThought() {
        if (canUseSpeech() && !isListening) resumeListening();
      },
      finishIntroduction() {
        saveLocalSetting('davinci:onboarding-complete', 'yes');
        ui.update({ onboardingPhase: 'off' });
        minimizeTranscript();
      },
      resetIntroduction() {
        saveLocalSetting('davinci:onboarding-complete', 'no');
        window.location.reload();
      },
      showExample(index: number) {
        const example = preparedExamples[index];
        if (example) showPreparedExample(example);
      },
      openRecording,
      clearCanvas,
      undoVisual,
      toggleRefinements,
      cancelRefinements,
      openModelDialog,
      closeModelDialog,
      disconnectModel,
      retryGeneration,
      toggleTranscript,
      closeTranscript,
      openTranscript,
      minimizeTranscript,
      toggleExamples,
      closeExamples,
      togglePresentation,
      zoomIn,
      zoomOut,
      fitCanvas,
      toggleFollow,
      exportSvg,
      nextStoryChapter,
      toggleDemo,
      toggleMotion,
      nextAnimationFrame,
      replayAnimation,
      toggleMute,
      updateTranscript,
      setSpeechProvider(provider) {
        if (!['realtime', 'browser'].includes(provider)) return;
        pauseListening(false, false);
        ui.update({ speechProvider: provider, speechSettingsError: '' });
        saveLocalSetting('wordsmith-speech-provider', provider);
        updateMicrophoneControls();
      },
      setSpeechLanguage(language) {
        try {
          const config = normalizeTranscriptionConfig({
            language,
            glossary: ui.getSnapshot().speechGlossary,
          });
          ui.update({ speechLanguage: config.language, speechSettingsError: '' });
          saveLocalSetting('wordsmith-speech-language', language);
        } catch (error) {
          ui.update({ speechSettingsError: getErrorMessage(error) });
        }
      },
      setSpeechGlossary(glossary) {
        ui.update({ speechGlossary: glossary });
        try {
          normalizeTranscriptionConfig({ language: ui.getSnapshot().speechLanguage, glossary });
          ui.update({ speechSettingsError: '' });
          saveLocalSetting('wordsmith-speech-glossary', glossary);
        } catch (error) {
          ui.update({ speechSettingsError: getErrorMessage(error) });
        }
      },
      toggleVisualMemory() {
        isVisualMemoryEnabled = !isVisualMemoryEnabled;
        saveLocalSetting('wordsmith-visual-memory', isVisualMemoryEnabled ? 'on' : 'off');
        ui.update({ isVisualMemoryEnabled });
      },
      async clearVisualMemory() {
        if (isClearingVisualMemory) return;
        isClearingVisualMemory = true;
        visualMemoryEpoch++;
        try {
          await componentMemory.clear();
          ui.update({ visualMemoryMessage: 'Saved parts forgotten.' });
        } catch {
          ui.update({
            visualMemoryMessage:
              'Device storage could not be cleared. Close other DaVinci tabs and try again.',
          });
        } finally {
          observedMemoryClearEpoch = componentMemory.clearEpoch;
          isClearingVisualMemory = false;
        }
      },
      toggleMicrophone,
      selectLayout,
      setFreeformMode: setDrawingMode,
      setViewMenuOpen: (isOpen) =>
        ui.update({
          isViewMenuOpen: isOpen,
        }),
      setModelKey: (key) =>
        ui.update({
          modelKey: key,
        }),
      setModelName: (name: string) =>
        ui.update({
          selectedModel: name,
        }),
      connectModel,
      openTraffic: () => trafficController.openTrafficDialog(),
      closeTraffic: () => trafficController.closeTrafficDialog(),
      refreshTraffic: () => trafficController.refreshTrafficCounts(),
      markOwnDevice: (device) => trafficController.markOwnDevice(device),
      setRecordingAudio: (mode) =>
        ui.update({
          recordingAudioMode: mode,
        }),
      toggleRecording: () => recordingController.toggleRecording(),
      selectRecording: (recording) => recordingController.selectRecording(recording),
      deleteRecording: (recording) => recordingController.deleteRecording(recording),
      createTimelapse: () => recordingController.createTimelapse(),
      cancelTimelapse: () => recordingController.cancelTimelapse(),
      toggleTheme: () => themeController.set(activeTheme === 'dark' ? 'light' : 'dark'),
      useSystemTheme: () => themeController.set(null),
    },
    dispose,
  };
}
