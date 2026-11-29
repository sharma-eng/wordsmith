import { preparedExamples } from './prepared-examples.mjs';
import { validateScene } from './scene.mjs';
import {
  speechChange,
  onlyVocalFillers,
  readVisualDecision,
  partialVisualDecision,
  sameScene,
} from './understanding.mjs';
import { CanvasRenderer } from './canvas.mjs';
import { validateRichScene } from './rich-scene.mjs';
import { CanvasCamera } from './camera.mjs';
import { PixiStage } from './pixi-stage.mjs';
import { validateBehaviorScene } from './behaviors.mjs';
import { pressureStory } from './behavior-demo.mjs';
import { validateExplanationScene } from './explanations.mjs';
import { LiveEngine, consumeResponses } from './live-engine.mjs';
import {
  validateFreeformScene,
  partialFreeformDecision,
  applyRefinementDrawing,
} from './freeform.mjs';
import { rebaseMainDecision, rebaseMainPreview } from './cursor-patches.mjs';
import { RefinementEngine } from './refinement-engine.mjs';
import { CursorOverlay, drawingCursorPoint } from './cursor-overlay.mjs';
import { completeObjects } from './scene.mjs';
import { runVisualRefinement, visualFindingKinds } from './visual-quality.mjs';
import { currentCanvasTheme, installCanvasTheme, themeCanvasSVG, canvasTheme } from './theme.mjs';
import { SessionPanel } from './session-panel.mjs';
import { TrafficPanel } from './traffic-panel.mjs';
import { RecordingPanel } from './recording-panel.mjs';
const getElement = (id) => document.getElementById(id);
const svgNamespace = 'http://www.w3.org/2000/svg';
const createEmptyScene = () => ({
  title: 'Untitled thought',
  type: 'flow',
  nodes: [],
  edges: [],
});
let activeTheme = currentCanvasTheme();
const sessionPanel = new SessionPanel();
const trafficPanel = new TrafficPanel();
let currentScene = createEmptyScene();
let committedScene = createEmptyScene();
let selectedLayout = 'auto';
let sceneHistory = [];
let temporaryApiKey = '';
let isModelConnected = false;
let modelConnectionSource = 'none';
let activeModelName = 'gpt-4.1-mini';
let demoIntervalId = null;
let storyTimeoutId = null;
let currentStoryIndex = 0;
let isListening = false;
let isMicrophoneMuted = false;
let isAcceptingSpeechResults = false;
let speechRecognition;
let transcriptBeforeSpeechTurn = '';
let isSpeechRecognitionActive = false;
let recognitionRestartTimeoutId = null;
let shouldRestartRecognition = false;
let hasModelError = false;
let isCheckingModelConnection = false;
let modelConnectionAttempt = 0;
let modelConnectionAbortController = null;
let elementFocusedBeforeModelDialog = null;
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
let activePanGesture = null;
let lastInterpretedTranscript = '';
let lastInterpretedLayout = 'auto';
let isCameraFollowingSpeech = true;
let manualCameraBounds = null;
let drawingStage = null;
let isFreeformDrawingEnabled = true;
let painterCursorOverlay = null;
let backgroundPainters = null;
let areBackgroundPaintersCancelled = false;
let backgroundPainterError = '';
let drawingsChangedByMainPainter = new Set();
let drawingModels = {
  main: 'gpt-6.2-sol',
  refine: 'gpt-6.2-astra',
  review: 'gpt-6.2-astra',
};
let latestDrawingReview = null;
const backgroundPainterStages = new Map();
const getActiveDrawingModelName = () =>
  isFreeformDrawingEnabled ? drawingModels.main : activeModelName;
function updateModelRoutingLabel() {
  getElement('model-routing').textContent =
    `Live drawing: ${drawingModels.main}. Pixel repair and review: ${drawingModels.refine}${drawingModels.review !== drawingModels.refine ? ' / ' + drawingModels.review : ''}.`;
}
for (const [type, label] of Object.entries({
  journey: 'Journey',
  causal: 'Cause and effect',
  transformation: 'Before and after',
  algorithm: 'Algorithm',
  chart: 'Chart',
  funnel: 'Funnel',
  balance: 'Balance',
})) {
  const button = document.createElement('button');
  button.dataset.type = type;
  button.textContent = label;
  getElement('tabs').append(button);
}
function createSvgElement(tag, attrs = {}, text) {
  const element = document.createElementNS(svgNamespace, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  if (text !== undefined) element.textContent = text;
  return element;
}
const canvasCamera = new CanvasCamera(getElement('visual'), () => {
  drawingStage?.invalidate();
  painterCursorOverlay?.draw();
});
function updateCameraView() {
  getElement('follow').setAttribute('aria-pressed', String(isCameraFollowingSpeech));
  getElement('zoom-level').textContent = Math.round(zoomLevel * 100) + '%';
  const rich = Array.isArray(currentScene.groups);
  const rect = getElement('visual').getBoundingClientRect?.();
  if (
    rich &&
    isCameraFollowingSpeech &&
    currentScene.nodes.length &&
    rect?.width > 0 &&
    rect.height > 0
  ) {
    let records = sceneRenderer.focusIds.map((id) => sceneRenderer.nodes.get(id)).filter(Boolean);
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
const recordingPanel = new RecordingPanel({
  stage: () => drawingStage,
  svg: getElement('visual'),
  getTitle: () => currentScene.title,
  getTheme: () => activeTheme,
  onAudioStarted() {
    isMicrophoneMuted = false;
    if (BrowserSpeechRecognition && !isShowingPreparedExample && !isListening) resumeListening();
    else updateMicrophoneControls();
  },
  onChange() {
    updateMicrophoneControls();
  },
  onEvent: (event) => trafficPanel.recordRecordingEvent(event),
});
getElement('open-recording').onclick = () => {
  getElement('view-menu').open = false;
  setTranscriptOpen(true, {
    focus: false,
  });
  getElement('recording-section').scrollIntoView({
    block: 'nearest',
  });
  getElement('record-session').focus();
};
painterCursorOverlay = new CursorOverlay(
  getElement('cursor-overlay'),
  getElement('canvas'),
  canvasCamera,
);
sceneRenderer.onDraw = () => {
  themeCanvasSVG(sceneRenderer.svg, activeTheme);
  drawingStage.sync();
};
installCanvasTheme({
  onChange(mode) {
    activeTheme = mode;
    themeCanvasSVG(sceneRenderer.svg, mode);
    drawingStage.setTheme(mode);
    painterCursorOverlay.theme = mode;
    painterCursorOverlay.draw();
  },
});
function renderScene(next, { remember = false, focusIds = [], partial = false } = {}) {
  if (remember && !sameScene(next, committedScene)) {
    sceneHistory.push(committedScene);
    sceneHistory = sceneHistory.slice(-30);
    committedScene = next;
  }
  const unchanged = sameScene(next, currentScene);
  currentScene = next;
  document.body.dataset.scene = next.type;
  painterCursorOverlay.setScene(next);
  getElement('refinement-controls').hidden = next.type !== 'freeform' || !next.nodes.length;
  const illustrated = !!next.illustrations?.length;
  const algorithm = next.illustrations?.some((i) => i.kind === 'algorithm' && i.steps.length);
  const freeMotion = next.drawings?.some((d) => d.primitives.some((p) => p.motion !== 'none'));
  getElement('motion-caption').hidden = !next.behaviors?.length && !illustrated && !freeMotion;
  getElement('motion-caption').textContent = next.illustrations?.some((i) => i.kind === 'chart')
    ? 'Values as stated'
    : next.type === 'balance'
      ? 'Qualitative trade-off'
      : next.type === 'funnel'
        ? 'Illustrative shapes · not to scale'
        : algorithm
          ? 'Illustrative trace'
          : 'Illustrative motion';
  getElement('illustration-controls').hidden =
    !illustrated && !next.behaviors?.length && !freeMotion;
  getElement('next-frame').hidden = !algorithm;
  getElement('replay-motion').hidden = !algorithm;
  document.body.dataset.rich = String(Array.isArray(next.groups));
  document.body.classList.toggle('has-scene', next.nodes.length > 0);
  getElement('empty-state').hidden = next.nodes.length > 0;
  getElement('visual').setAttribute('data-empty', String(!next.nodes.length));
  getElement('canvas-title').textContent = next.title;
  getElement('count').textContent =
    next.type === 'freeform'
      ? `${next.drawings.length} drawings · ${next.drawings.reduce((n, d) => n + d.primitives.length, 0)} marks`
      : `${next.nodes.length} components · ${next.edges.length} ${next.edges.length === 1 ? 'connection' : 'connections'}`;
  getElement('undo').disabled = !sceneHistory.length;
  if (!next.nodes.length) {
    horizontalPan = verticalPan = 0;
    sceneRenderer.clear();
    return;
  }
  const effectiveLayout =
    next.type === 'freeform' ? 'freeform' : selectedLayout === 'auto' ? next.type : selectedLayout;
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
  sessionPanel.sync(status, pending);
  const reviewing = [...backgroundPainterStages.values()].some((state) => state === 'reviewing');
  getElement('refinement-status').textContent = backgroundPainterError
    ? 'Visual refinement paused · ' + backgroundPainterError
    : status.paused
      ? 'Visual refinements paused'
      : areBackgroundPaintersCancelled || status.cancelled
        ? 'Visual refinements cancelled'
        : active
          ? `${active} cursor${active === 1 ? '' : 's'} · ${reviewing ? 'inspecting candidate pixels' : 'drawing and inspecting'}`
          : status.mainBusy && pending
            ? 'Main cursor has priority'
            : pending
              ? 'Visual refinements queued'
              : 'No visual refinements running';
  getElement('pause-refinement').textContent =
    status.paused || status.cancelled || areBackgroundPaintersCancelled
      ? 'Resume'
      : 'Pause refinements';
  getElement('pause-refinement').setAttribute('aria-pressed', String(status.paused));
}
function replaceDrawing(value, drawing) {
  if (value.type !== 'freeform' || !value.drawings.some((d) => d.id === drawing.id)) return value;
  return validateFreeformScene({
    ...value,
    drawings: value.drawings.map((d) => (d.id === drawing.id ? drawing : d)),
  });
}
backgroundPainters = new RefinementEngine({
  reviewedOnly: true,
  maxPasses: 3,
  maxMs: 120000,
  deadlineMs: 90000,
  run: generateRefinement,
  apply({ scope_id, response, workerId }) {
    const drawing =
      currentScene.type === 'freeform' && currentScene.drawings.find((d) => d.id === scope_id);
    if (!drawing || isShowingPreparedExample) return false;
    const next = applyRefinementDrawing(drawing, response);
    if (JSON.stringify(next) === JSON.stringify(drawing)) return false;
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
      point: drawingCursorPoint(next, response.primitives.at(-1)),
    });
    if (response.visual_review)
      emitQualityEvent('spoken:refinement-applied', {
        scope_id,
        base_version: response.base_version,
        ...response.visual_review,
        applied: true,
      });
    return next;
  },
  onActivity(activity) {
    if (activity.id) {
      if (['working', 'progress', 'capturing', 'repairing', 'reviewing'].includes(activity.state))
        backgroundPainterStages.set(activity.id, activity.state);
      else backgroundPainterStages.delete(activity.id);
    }
    sessionPanel.background(activity, backgroundPainters.snapshot());
    painterCursorOverlay.activity(activity);
    updateBackgroundPainterStatus();
  },
  onError(error, activity) {
    backgroundPainterError = error.message || 'The model could not refine this drawing.';
    sessionPanel.update(activity?.id, 'error', backgroundPainterError);
    backgroundPainters.setPaused(true);
    updateBackgroundPainterStatus();
  },
});
function commitMainPainterDrawings(next, changedIds, partial) {
  if (latestDrawingReview && changedIds.includes(latestDrawingReview.scope_id)) {
    latestDrawingReview = null;
    getElement('visual-review-details').hidden = true;
  }
  changedIds.forEach((id) => drawingsChangedByMainPainter.add(id));
  backgroundPainters.commitMain(next, {
    transcript: getElement('transcript').value,
    changedIds,
    mainBusy: true,
  });
  if (areBackgroundPaintersCancelled) backgroundPainters.cancel();
  const latest = next.drawings.find((d) => d.id === changedIds.at(-1)) || next.drawings.at(-1);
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
    backgroundPainters.reset();
    sessionPanel.reset();
    painterCursorOverlay.clear();
    drawingsChangedByMainPainter.clear();
    backgroundPainterStages.clear();
    latestDrawingReview = null;
    getElement('visual-review-details').hidden = true;
    backgroundPainterError = '';
    updateBackgroundPainterStatus();
  },
  onState(state, error) {
    sessionPanel.main(state, {
      error: error?.message || '',
    });
    if (state === 'queued')
      getElement('render-status').textContent = liveDrawingEngine.active
        ? 'LISTENING · NEW WORDS QUEUED'
        : 'MODEL UPDATE QUEUED';
    if (state !== 'queued') document.body.dataset.thinking = String(state === 'generating');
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
      getElement('render-status').textContent = isFreeformDrawingEnabled
        ? 'MAIN CURSOR · SKETCHING…'
        : 'MODEL IS THINKING…';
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
      getElement('render-status').textContent = 'LIVE · FOLLOWING ALONG';
      getElement('latency').textContent = 'Keeping the picture steady';
    }
    if (state === 'focused') {
      getElement('render-status').textContent = 'LIVE · FOLLOWING THIS THREAD';
      getElement('latency').textContent = 'Attention, without a redraw';
    }
    if (state === 'ready') {
      getElement('render-status').textContent = 'LIVE · ' + getActiveDrawingModelName();
      getElement('mode').textContent = 'AI connected · ' + getActiveDrawingModelName();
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
      getElement('render-status').textContent = 'MODEL CONNECTION NEEDS ATTENTION';
      getElement('model-notice').hidden = false;
      getElement('model-notice').dataset.state = 'error';
      getElement('model-message').textContent = error.message;
      getElement('retry').hidden = false;
      getElement('mode').textContent = 'Model error';
      document.body.dataset.model = 'error';
    }
  },
  onScene(next, meta) {
    if (meta.partial)
      sessionPanel.main('drawing', {
        label: next.drawings?.find((d) => d.id === meta.changedIds?.at(-1))?.label || next.title,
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
      getElement('latency').textContent =
        ((performance.now() - generationStartedAt) / 1000).toFixed(1) +
        (next.type === 'freeform' ? ' s to first mark' : ' s to first component');
    }
    if (!meta.partial) getElement('latency').textContent += ' · updated';
  },
  onFocus(ids) {
    sceneRenderer.focus(ids);
    updateCameraView();
  },
});
async function generateScene(transcript, signal, onPartial) {
  const prior = committedScene;
  const requestedLayout = selectedLayout;
  const change = speechChange(lastInterpretedTranscript, transcript);
  const layoutChanged = lastInterpretedLayout !== requestedLayout;
  if (!change && !layoutChanged)
    return {
      action: 'hold',
    };
  if (!layoutChanged && change?.type === 'addition' && onlyVocalFillers(change.text)) {
    sessionPanel.filtered(transcript);
    lastInterpretedTranscript = transcript;
    return {
      action: 'hold',
    };
  }
  sessionPanel.sent(transcript);
  const response = await fetch('/api/scene', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      ...trafficPanel.getRequestHeaders(),
    },
    body: JSON.stringify({
      transcript,
      previous: prior,
      layout: requestedLayout,
      sessionKey: temporaryApiKey,
      model: activeModelName,
      appearance: activeTheme,
      visualProtocol: isFreeformDrawingEnabled ? 6 : 4,
      changeStart: change?.start ?? transcript.length,
      changeType: layoutChanged ? 'presentation' : change.type,
    }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw Error(body.error || 'Could not connect to the model. Try again.');
  }
  if (isFreeformDrawingEnabled && response.headers.get('X-Model')) {
    drawingModels.main = response.headers.get('X-Model');
    updateModelRoutingLabel();
  }
  let previousSignature = '';
  const output = await consumeResponses(response.body, (text) => {
    try {
      const preview = isFreeformDrawingEnabled ? partialFreeformDecision(text, prior) : null;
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
  const decision =
    isFreeformDrawingEnabled && Array.isArray(raw.drawings)
      ? rebaseMainDecision(raw, prior, committedScene)
      : readVisualDecision(raw, prior);
  lastInterpretedTranscript = transcript;
  lastInterpretedLayout = requestedLayout;
  return decision;
}
function emitQualityEvent(name, detail) {
  if (typeof CustomEvent === 'function')
    document.dispatchEvent?.(
      new CustomEvent(name, {
        detail,
      }),
    );
}
function displayVisualReview(review, task) {
  const record = backgroundPainters.snapshot().scopes.find((r) => r.id === task.scope_id);
  if (task.signal.aborted || record?.baseVersion !== task.base_version || !record.workerId) return;
  sessionPanel.review(task.workerId, review);
  latestDrawingReview = review;
  getElement('visual-review-details').hidden = false;
  getElement('visual-review-summary').textContent =
    review.verdict === 'accept'
      ? review.changed
        ? 'Pixel review: candidate accepted'
        : 'Pixel review: current drawing retained'
      : review.verdict === 'reject'
        ? 'Pixel review: candidate rejected'
        : 'Pixel review: another repair needed';
  getElement('visual-review-findings').replaceChildren();
  const summary = document.createElement('p');
  summary.textContent = review.summary;
  getElement('visual-review-findings').append(summary);
  for (const kind of visualFindingKinds)
    for (const finding of review.findings[kind]) {
      const p = document.createElement('p');
      p.textContent = `${kind}: ${finding}`;
      getElement('visual-review-findings').append(p);
    }
  emitQualityEvent('spoken:visual-review', {
    ...review,
    models: {
      ...drawingModels,
    },
    applied: false,
  });
}
async function requestVisualQualityUpdate(path, payload, signal) {
  const response = await fetch(path, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      ...payload,
      sessionKey: temporaryApiKey,
      visualProtocol: 6,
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
async function generateRefinement(task) {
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
function handleTranscriptChange() {
  isShowingPreparedExample = false;
  sessionPanel.transcript(getElement('transcript').value, {
    connected: isModelConnected || !!temporaryApiKey,
  });
  if (!getElement('transcript').value.trim()) {
    liveDrawingEngine.reset();
    lastInterpretedTranscript = '';
    committedScene = createEmptyScene();
    document.body.dataset.thinking = 'false';
    renderScene(committedScene);
    return;
  }
  if (hasModelError) return;
  if (!isModelConnected && !temporaryApiKey) {
    getElement('render-status').textContent = 'TRANSCRIPT READY · CONNECT A MODEL';
    getElement('model-notice').hidden = false;
    getElement('model-message').textContent =
      'Connect a model to interpret your words. Sample diagrams are available below.';
    return;
  }
  getElement('model-notice').hidden = true;
  liveDrawingEngine.submit(getElement('transcript').value);
}
function resetCanvas() {
  hasModelError = false;
  document.body.dataset.model = isModelConnected || temporaryApiKey ? 'connected' : 'missing';
  isCameraFollowingSpeech = true;
  manualCameraBounds = null;
  lastInterpretedTranscript = '';
  lastInterpretedLayout = selectedLayout;
  document.body.dataset.thinking = 'false';
  stopPreparedDemo();
  pauseListening();
  liveDrawingEngine.reset();
  isShowingPreparedExample = false;
  transcriptBeforeSpeechTurn = '';
  getElement('transcript').value = '';
  sceneHistory = [];
  committedScene = createEmptyScene();
  zoomLevel = 1;
  renderScene(committedScene);
  getElement('latency').textContent = 'Waiting for an idea';
  getElement('render-status').textContent =
    isModelConnected || temporaryApiKey ? 'MODEL READY' : 'MODEL SETUP REQUIRED';
  getElement('model-notice').hidden = Boolean(isModelConnected || temporaryApiKey);
  getElement('model-notice').dataset.state = '';
  getElement('model-message').textContent = 'No API key is saved for this app yet.';
  getElement('setup-model').textContent =
    isModelConnected || temporaryApiKey ? 'Model settings' : 'Connect model';
}
function stopPreparedDemo() {
  clearInterval(demoIntervalId);
  clearTimeout(storyTimeoutId);
  demoIntervalId = storyTimeoutId = null;
  getElement('story-controls').hidden = true;
  getElement('demo').textContent = 'Watch a system come to life';
}
function showPreparedExample(example, animate = false) {
  if (example.stages) {
    showPressureStory();
    return;
  }
  isCameraFollowingSpeech = window.innerWidth < 600;
  manualCameraBounds = null;
  lastInterpretedTranscript = '';
  document.body.dataset.thinking = 'false';
  setExamplesOpen(false);
  horizontalPan = verticalPan = 0;
  stopPreparedDemo();
  pauseListening();
  liveDrawingEngine.reset();
  isShowingPreparedExample = true;
  zoomLevel = 1;
  getElement('transcript').value = example.text;
  transcriptBeforeSpeechTurn = example.text;
  sessionPanel.transcript(example.text, {
    sample: true,
    connected: isModelConnected || !!temporaryApiKey,
  });
  getElement('render-status').textContent = 'SAMPLE DIAGRAM · NOT LIVE AI';
  getElement('latency').textContent = 'Sample component library';
  getElement('model-notice').hidden = false;
  getElement('model-message').textContent =
    isModelConnected || temporaryApiKey
      ? 'Prepared example. Start speaking to make it your own.'
      : 'Prepared example. Connect a model to explore your own idea.';
  getElement('retry').hidden = true;
  if (!animate) {
    renderScene(
      Array.isArray(example.scene.illustrations)
        ? validateExplanationScene(example.scene)
        : Array.isArray(example.scene.groups)
          ? validateRichScene(example.scene)
          : validateScene(example.scene),
      {
        remember: true,
        focusIds: [
          example.scene.nodes.find((node) => node.emphasis === 'hero')?.id ||
            example.scene.nodes[0]?.id,
        ].filter(Boolean),
      },
    );
    return;
  }
  let count = 1;
  function tick() {
    const nodes = example.scene.nodes.slice(0, count);
    const ids = new Set(nodes.map((n) => n.id));
    renderScene(
      (Array.isArray(example.scene.groups) ? validateRichScene : validateScene)({
        ...example.scene,
        nodes,
        edges: example.scene.edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
      }),
    );
    if (count++ >= example.scene.nodes.length) {
      stopPreparedDemo();
      renderScene(
        Array.isArray(example.scene.groups)
          ? validateRichScene(example.scene)
          : validateScene(example.scene),
        {
          remember: true,
        },
      );
    }
  }
  getElement('demo').textContent = 'Stop sample —';
  tick();
  demoIntervalId = setInterval(tick, 550);
}
getElement('transcript').addEventListener('input', () => {
  stopPreparedDemo();
  if (isSpeechRecognitionActive && isListening) pauseListening();
  transcriptBeforeSpeechTurn = getElement('transcript').value;
  // A manual rewrite invalidates any response for the replaced discussion.
  if (
    liveDrawingEngine.active &&
    !getElement('transcript').value.startsWith(liveDrawingEngine.active.text)
  )
    liveDrawingEngine.reset();
  handleTranscriptChange();
});
getElement('clear').onclick = resetCanvas;
getElement('undo').onclick = () => {
  if (sceneHistory.length) {
    liveDrawingEngine.reset();
    committedScene = sceneHistory.pop();
    renderScene(committedScene);
    getElement('render-status').textContent = 'PREVIOUS VISUAL · AWAITING NEW WORDS';
  }
};
function setDrawingMode(freeform) {
  isFreeformDrawingEnabled = freeform;
  liveDrawingEngine.reset();
  lastInterpretedTranscript = '';
  selectedLayout = 'auto';
  getElement('freeform-mode').setAttribute('aria-pressed', String(freeform));
  getElement('catalog-mode').setAttribute('aria-pressed', String(!freeform));
  getElement('view-menu').open = false;
  if (!isShowingPreparedExample && getElement('transcript').value.trim()) handleTranscriptChange();
}
getElement('freeform-mode').onclick = () => setDrawingMode(true);
getElement('catalog-mode').onclick = () => setDrawingMode(false);
getElement('pause-refinement').onclick = () => {
  backgroundPainterError = '';
  const resume =
    backgroundPainters.paused || backgroundPainters.cancelled || areBackgroundPaintersCancelled;
  areBackgroundPaintersCancelled = false;
  backgroundPainters.setPaused(!resume);
  updateBackgroundPainterStatus();
};
getElement('cancel-refinement').onclick = () => {
  areBackgroundPaintersCancelled = true;
  backgroundPainters.cancel();
  updateBackgroundPainterStatus();
};
getElement('tabs').onclick = (event) => {
  const button = event.target.closest('[data-type]');
  if (!button) return;
  horizontalPan = verticalPan = 0;
  zoomLevel = 1;
  manualCameraBounds = null;
  isCameraFollowingSpeech = false;
  selectedLayout = button.dataset.type;
  if (selectedLayout !== 'auto') {
    isFreeformDrawingEnabled = false;
    getElement('freeform-mode').setAttribute('aria-pressed', 'false');
    getElement('catalog-mode').setAttribute('aria-pressed', 'true');
  }
  document
    .querySelectorAll('[data-type]')
    .forEach((item) => item.classList.toggle('active', item === button));
  renderScene(currentScene);
  if (
    !isShowingPreparedExample &&
    (isModelConnected || temporaryApiKey) &&
    getElement('transcript').value.trim()
  ) {
    liveDrawingEngine.reset();
    liveDrawingEngine.submit(getElement('transcript').value);
  }
};
function showModelConnectionFeedback(message, state = 'error') {
  getElement('connection-feedback').hidden = false;
  getElement('connection-feedback').textContent = message;
  getElement('connection-feedback').dataset.state = state;
}
function setModelConnectionBusy(busy) {
  isCheckingModelConnection = busy;
  getElement('connect').disabled = busy;
  getElement('connect').textContent = busy
    ? 'Checking connection…'
    : isModelConnected
      ? 'Test saved connection'
      : 'Save app connection';
  getElement('disconnect').disabled = busy;
  getElement('key').disabled = busy || isModelConnected;
  getElement('model').disabled = busy || isModelConnected;
  getElement('connection-form').setAttribute('aria-busy', busy ? 'true' : 'false');
}
function openModelConnectionDialog() {
  elementFocusedBeforeModelDialog = document.activeElement;
  setExamplesOpen(false);
  getElement('view-menu').open = false;
  getElement('config').hidden = false;
  document.body.classList.add('connection-open');
  getElement('connection-feedback').hidden = true;
  if (temporaryApiKey && !isModelConnected) getElement('key').value = temporaryApiKey;
  getElement('disconnect').textContent =
    modelConnectionSource === 'app'
      ? 'Disconnect app'
      : modelConnectionSource === 'browser'
        ? 'Forget this browser'
        : 'Clear session key';
  getElement('key').placeholder = isModelConnected ? 'Saved connection' : 'Your API key';
  getElement('connect').textContent = isModelConnected
    ? 'Test saved connection'
    : 'Save app connection';
  updateConnectionPermissions();
  (canManageModel
    ? isModelConnected
      ? getElement('connect')
      : getElement('key')
    : getElement('close-connection')
  ).focus();
}
function closeModelConnectionDialog() {
  modelConnectionAttempt++;
  modelConnectionAbortController?.abort();
  setModelConnectionBusy(false);
  getElement('config').hidden = true;
  document.body.classList.remove('connection-open');
  elementFocusedBeforeModelDialog?.focus?.();
}
async function connectModel(event) {
  event?.preventDefault();
  if (!canManageModel) return;
  if (isCheckingModelConnection) return;
  const key = getElement('key').value.trim();
  const selectedModel = getElement('model').value.trim() || 'gpt-4.1-mini';
  if (!key && !isModelConnected) {
    showModelConnectionFeedback('Paste your OpenAI API key above, then press Connect model.');
    getElement('key').setAttribute('aria-invalid', 'true');
    getElement('key').focus();
    return;
  }
  getElement('key').setAttribute('aria-invalid', 'false');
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
    getElement('key').value = '';
    activeModelName = result.model || selectedModel;
    getElement('mode').textContent = 'AI connected · ' + getActiveDrawingModelName();
    document.body.dataset.model = 'connected';
    setModelConnectionBusy(false);
    closeModelConnectionDialog();
    getElement('model-notice').hidden = false;
    getElement('model-notice').dataset.state = 'success';
    getElement('model-message').textContent =
      result.connectionSource === 'app'
        ? 'Connected. Saved for this canvas on all your devices.'
        : result.remembered
          ? 'Connected. This browser will remember your model.'
          : 'Connected to ' +
            activeModelName +
            '. Start listening or type an idea to generate a diagram.';
    getElement('setup-model').textContent = 'Model settings';
    getElement('retry').hidden = true;
    getElement('render-status').textContent = isShowingPreparedExample
      ? 'MODEL CONNECTED · SAMPLE DIAGRAM DISPLAYED'
      : 'MODEL CONNECTED · READY TO LISTEN';
    if (!isShowingPreparedExample && getElement('transcript').value.trim())
      handleTranscriptChange();
    else if (!currentScene.nodes.length) renderScene(createEmptyScene());
  } catch (error) {
    if (attempt !== modelConnectionAttempt) return;
    showModelConnectionFeedback(
      connectionVerified
        ? 'The model accepted the connection, but the page could not finish updating. Reload the app and try again.'
        : error.name === 'AbortError'
          ? 'The connection check timed out. Check your network and try again.'
          : error instanceof TypeError
            ? 'Could not reach the connection service. Check your network and try again.'
            : error.message,
    );
    getElement('connect').textContent = 'Try connection again';
  } finally {
    clearTimeout(timeout);
    if (attempt === modelConnectionAttempt) {
      setModelConnectionBusy(false);
    }
  }
}
getElement('settings').onclick = openModelConnectionDialog;
getElement('setup-model').onclick = openModelConnectionDialog;
getElement('close-connection').onclick = closeModelConnectionDialog;
getElement('config').addEventListener('click', (event) => {
  if (event.target === getElement('config')) closeModelConnectionDialog();
});
getElement('config').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    closeModelConnectionDialog();
  }
  if (event.key === 'Tab') {
    const available = ['close-connection', 'key', 'model', 'disconnect', 'connect', 'owner-signin']
      .map(getElement)
      .filter(
        (element) =>
          element && !element.disabled && !element.hidden && !element.closest?.('[hidden]'),
      );
    const first = available[0];
    const last = available.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
});
getElement('connect').onclick = connectModel;
getElement('connection-form').addEventListener('submit', connectModel);
getElement('disconnect').onclick = async () => {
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
  getElement('key').value = '';
  closeModelConnectionDialog();
  getElement('mode').textContent = isModelConnected
    ? 'Model remembered · ' + getActiveDrawingModelName()
    : 'Model setup required';
  getElement('model-notice').hidden = isModelConnected;
  getElement('model-notice').dataset.state = '';
  getElement('model-message').textContent = 'No API key is saved for this app yet.';
  getElement('setup-model').textContent = 'Connect model';
  document.body.dataset.model = isModelConnected ? 'connected' : 'missing';
};
getElement('retry').onclick = () => {
  hasModelError = false;
  liveDrawingEngine.reset();
  lastInterpretedTranscript = '';
  handleTranscriptChange();
};
function setTranscriptOpen(open, { focus = true } = {}) {
  getElement('transcript-panel').hidden = !open;
  document.body.classList.toggle('transcript-open', open);
  getElement('toggle-transcript').setAttribute('aria-expanded', String(open));
  getElement('toggle-transcript').setAttribute(
    'aria-label',
    open ? 'Close transcript' : 'Open transcript',
  );
  if (open) {
    setExamplesOpen(false);
    getElement('view-menu').open = false;
    if (focus) getElement('transcript').focus();
  }
  updateCameraView();
}
function setExamplesOpen(open) {
  getElement('examples-panel').hidden = !open;
  getElement('toggle-examples').setAttribute('aria-expanded', String(open));
  if (open) {
    setTranscriptOpen(false);
    getElement('view-menu').open = false;
  }
}
getElement('toggle-transcript').onclick = () =>
  setTranscriptOpen(getElement('transcript-panel').hidden);
getElement('close-transcript').onclick = () => {
  setTranscriptOpen(false);
  getElement('toggle-transcript').focus();
};
getElement('type-instead').onclick = () => setTranscriptOpen(true);
getElement('toggle-examples').onclick = () => setExamplesOpen(getElement('examples-panel').hidden);
getElement('close-examples').onclick = () => setExamplesOpen(false);
getElement('present').onclick = () => {
  document.body.classList.toggle('present');
  getElement('present').textContent = document.body.classList.contains('present')
    ? 'Exit focus mode'
    : 'Focus mode';
  setTranscriptOpen(false);
  setExamplesOpen(false);
  getElement('view-menu').open = false;
  updateCameraView();
};
getElement('exit-presentation').onclick = () => getElement('present').click();
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    document.body.classList.remove('present');
    getElement('present').textContent = 'Focus mode';
    setTranscriptOpen(false);
    setExamplesOpen(false);
    getElement('view-menu').open = false;
  }
  const editing =
    ['INPUT', 'TEXTAREA', 'BUTTON', 'SUMMARY'].includes(event.target.tagName) ||
    event.target.isContentEditable;
  if (
    editing ||
    !getElement('config').hidden ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.repeat
  )
    return;
  if (event.code === 'Space') {
    event.preventDefault();
    if (!getElement('mic').disabled) getElement('mic').click();
  }
  if (event.key.toLowerCase() === 't') {
    event.preventDefault();
    setTranscriptOpen(getElement('transcript-panel').hidden);
  }
});
getElement('zoom-in').onclick = () => {
  stopFollowing();
  zoomLevel = Math.min(3, zoomLevel * 1.2);
  updateCameraView();
};
getElement('zoom-out').onclick = () => {
  stopFollowing();
  zoomLevel = Math.max(0.45, zoomLevel / 1.2);
  updateCameraView();
};
getElement('fit').onclick = () => {
  isCameraFollowingSpeech = false;
  manualCameraBounds = null;
  zoomLevel = 1;
  horizontalPan = verticalPan = 0;
  updateCameraView();
};
getElement('follow').onclick = () => {
  if (isCameraFollowingSpeech) stopFollowing();
  else {
    isCameraFollowingSpeech = true;
    manualCameraBounds = null;
    zoomLevel = 1;
    horizontalPan = verticalPan = 0;
  }
  updateCameraView();
};
getElement('visual').addEventListener('pointerdown', (event) => {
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
getElement('visual').addEventListener('pointermove', (event) => {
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
getElement('visual').addEventListener('pointerup', stopPanning);
getElement('visual').addEventListener('pointercancel', stopPanning);
getElement('export').onclick = () => {
  sceneRenderer.finish();
  const svg = getElement('visual').cloneNode(true);
  svg.setAttribute('xmlns', svgNamespace);
  svg.setAttribute('viewBox', `0 0 ${sceneBounds.width} ${sceneBounds.height}`);
  svg.setAttribute('width', sceneBounds.width);
  svg.setAttribute('height', sceneBounds.height);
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
  anchor.download = 'spoken-canvas.svg';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
preparedExamples.forEach((example, index) => {
  const button = document.createElement('button');
  const number = document.createElement('span');
  number.className = 'example-index';
  number.textContent = String(index + 1).padStart(2, '0');
  const label = document.createElement('span');
  label.textContent = example.label;
  const arrow = createSvgElement('svg', {
    class: 'example-arrow arrow-icon',
    'aria-hidden': 'true',
  });
  arrow.append(
    createSvgElement('use', {
      href: '#i-arrow',
    }),
  );
  button.append(number, label, arrow);
  button.onclick = () => showPreparedExample(example);
  getElement('examples').append(button);
});
function showStoryChapter(index) {
  clearTimeout(storyTimeoutId);
  storyTimeoutId = null;
  currentStoryIndex = index;
  const step = pressureStory.stages[index];
  getElement('transcript').value = step.text;
  transcriptBeforeSpeechTurn = step.text;
  getElement('story-controls').hidden = false;
  getElement('story-chapter').textContent =
    String(index + 1).padStart(2, '0') + ' / ' + step.chapter;
  getElement('story-next').textContent = step.next;
  getElement('story-next').hidden = !step.next;
  renderScene(step.scene, {
    remember: true,
    focusIds: [index === 0 ? 'api' : index === 1 ? 'queue' : 'workers'],
  });
  if (index < pressureStory.stages.length - 1)
    storyTimeoutId = setTimeout(() => showStoryChapter(index + 1), 6500);
}
function showPressureStory() {
  stopPreparedDemo();
  pauseListening();
  liveDrawingEngine.reset();
  isShowingPreparedExample = true;
  lastInterpretedTranscript = '';
  setExamplesOpen(false);
  isCameraFollowingSpeech = window.innerWidth < 600;
  manualCameraBounds = null;
  zoomLevel = 1;
  horizontalPan = verticalPan = 0;
  getElement('render-status').textContent = 'PREPARED ANIMATION · NOT LIVE AI';
  getElement('latency').textContent = 'Illustrative motion';
  getElement('model-notice').hidden = false;
  getElement('model-message').textContent =
    'Prepared example. Speak your own changes to build a live scene.';
  getElement('retry').hidden = true;
  getElement('demo').textContent = 'Pause the story';
  showStoryChapter(0);
}
getElement('story-next').onclick = () => {
  if (currentStoryIndex < pressureStory.stages.length - 1) showStoryChapter(currentStoryIndex + 1);
};
getElement('demo').onclick = () => {
  if (demoIntervalId || storyTimeoutId) stopPreparedDemo();
  else showPressureStory();
};
getElement('pause-motion').onclick = () => {
  drawingStage.setMotionPaused(!drawingStage.motionPaused);
  getElement('pause-motion').textContent = drawingStage.motionPaused
    ? 'Play motion'
    : 'Pause motion';
  getElement('pause-motion').setAttribute('aria-pressed', String(drawingStage.motionPaused));
};
getElement('next-frame').onclick = () => {
  drawingStage.nextExplanationStep();
  getElement('pause-motion').textContent = 'Play motion';
  getElement('pause-motion').setAttribute('aria-pressed', 'true');
};
getElement('replay-motion').onclick = () => {
  drawingStage.replayExplanation();
  getElement('pause-motion').textContent = 'Pause motion';
  getElement('pause-motion').setAttribute('aria-pressed', 'false');
};
function updateMicrophoneControls() {
  recordingPanel.setMicrophoneMuted(isMicrophoneMuted);
  sessionPanel.microphone(isListening, isMicrophoneMuted, recordingPanel.sessionRecorder.hasAudio);
  document.body.classList.toggle('is-listening', isListening);
  getElement('mic').classList.toggle('listening', isListening);
  getElement('mic').classList.toggle('muted', isMicrophoneMuted);
  getElement('mic-label').textContent = !BrowserSpeechRecognition
    ? 'Type your thought'
    : isListening
      ? 'Pause listening'
      : isMicrophoneMuted
        ? 'Resume speaking'
        : 'Start speaking';
  getElement('mic').setAttribute('aria-pressed', String(isListening));
  getElement('mic-icon').setAttribute('href', isMicrophoneMuted ? '#i-mic-off' : '#i-mic');
  getElement('mute').disabled =
    !isListening && !isMicrophoneMuted && !recordingPanel.sessionRecorder.hasAudio;
  getElement('mute').setAttribute('aria-pressed', String(isMicrophoneMuted));
  getElement('mute').title = isMicrophoneMuted
    ? 'Unmute microphone'
    : isListening || recordingPanel.sessionRecorder.hasAudio
      ? 'Mute microphone'
      : 'Start speaking to enable mute';
  getElement('mute-label').textContent = isMicrophoneMuted ? 'Unmute' : 'Mute';
}
function startSpeechRecognition() {
  if (!isListening || isSpeechRecognitionActive) return;
  try {
    speechRecognition.start();
    isSpeechRecognitionActive = true;
  } catch {
    isListening = false;
    isAcceptingSpeechResults = false;
    isSpeechRecognitionActive = false;
    updateMicrophoneControls();
    getElement('status').textContent = 'Recognition stopped. Press Start to resume.';
  }
}
function pauseListening(mute = false) {
  shouldResumeListeningAfterUnmute = isListening;
  isListening = false;
  isMicrophoneMuted = mute || recordingPanel.sessionRecorder.hasAudio;
  isAcceptingSpeechResults = false;
  shouldRestartRecognition = false;
  clearTimeout(recognitionRestartTimeoutId);
  updateMicrophoneControls();
  if (isSpeechRecognitionActive) {
    try {
      speechRecognition.stop();
    } catch {
      isSpeechRecognitionActive = false;
    }
  }
  getElement('status').textContent = isMicrophoneMuted
    ? 'Microphone muted. Your canvas stays here.'
    : 'Paused. Pick up where you left off.';
}
function resumeListening() {
  stopPreparedDemo();
  if (isShowingPreparedExample) {
    isCameraFollowingSpeech = true;
    manualCameraBounds = null;
    liveDrawingEngine.reset();
    lastInterpretedTranscript = '';
    isShowingPreparedExample = false;
    getElement('transcript').value = '';
    committedScene = createEmptyScene();
    renderScene(committedScene);
  }
  if (!isSpeechRecognitionActive) transcriptBeforeSpeechTurn = getElement('transcript').value;
  isMicrophoneMuted = false;
  shouldResumeListeningAfterUnmute = false;
  isListening = true;
  updateMicrophoneControls();
  if (isSpeechRecognitionActive) {
    shouldRestartRecognition = true;
    getElement('status').textContent = 'Resuming microphone…';
  } else startSpeechRecognition();
}
const BrowserSpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (BrowserSpeechRecognition) {
  speechRecognition = new BrowserSpeechRecognition();
  speechRecognition.continuous = true;
  speechRecognition.interimResults = true;
  speechRecognition.lang = 'en-US';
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
    getElement('status').textContent = 'Listening. Keep thinking out loud.';
  };
  speechRecognition.onresult = (event) => {
    if (!isListening || !isAcceptingSpeechResults) return;
    let complete = '';
    let interim = '';
    for (let i = 0; i < event.results.length; i++) {
      if (event.results[i].isFinal) complete += event.results[i][0].transcript + ' ';
      else interim += event.results[i][0].transcript;
    }
    getElement('transcript').value = (
      transcriptBeforeSpeechTurn +
      ' ' +
      complete +
      ' ' +
      interim
    ).trim();
    handleTranscriptChange();
  };
  speechRecognition.onerror = (event) => {
    if (isMicrophoneMuted || (!isListening && event.error === 'aborted')) return;
    if (['not-allowed', 'service-not-allowed', 'audio-capture', 'network'].includes(event.error)) {
      isListening = false;
      isAcceptingSpeechResults = false;
      shouldRestartRecognition = false;
      updateMicrophoneControls();
    }
    getElement('status').textContent =
      event.error === 'not-allowed'
        ? 'Microphone access was denied. Allow it in browser settings, or type below.'
        : 'Speech recognition: ' + event.error + '. You can type below.';
  };
  speechRecognition.onend = () => {
    isSpeechRecognitionActive = false;
    isAcceptingSpeechResults = false;
    transcriptBeforeSpeechTurn = getElement('transcript').value.trim();
    if (isListening || shouldRestartRecognition) {
      shouldRestartRecognition = false;
      recognitionRestartTimeoutId = setTimeout(startSpeechRecognition, 300);
    }
  };
  getElement('mic').onclick = () => {
    if (isListening) {
      pauseListening();
      return;
    }
    resumeListening();
  };
} else {
  getElement('mic').disabled = true;
  getElement('mic-label').textContent = 'Type your thought';
  getElement('status').textContent = 'Try Chrome or Edge for microphone input, or type below.';
}
getElement('mute').onclick = () => {
  if (isMicrophoneMuted) {
    if (BrowserSpeechRecognition && shouldResumeListeningAfterUnmute) resumeListening();
    else {
      isMicrophoneMuted = false;
      updateMicrophoneControls();
    }
  } else if (isListening) pauseListening(true);
  else if (recordingPanel.sessionRecorder.hasAudio) {
    shouldResumeListeningAfterUnmute = false;
    isMicrophoneMuted = true;
    updateMicrophoneControls();
  }
};
renderScene(currentScene);
setTranscriptOpen(window.innerWidth >= 1000, {
  focus: false,
});
function updateConnectionPermissions() {
  getElement('connection-key-field').hidden = !canManageModel;
  getElement('connection-model-field').hidden = !canManageModel;
  getElement('connect').hidden = !canManageModel;
  getElement('disconnect').hidden = !canManageModel;
  getElement('owner-signin').hidden = canManageModel;
  if (!canManageModel) {
    getElement('connection-intro').textContent = 'Connected for this shared canvas.';
    getElement('connection-help').textContent = isModelConnected
      ? 'You can draw with the connected model. No API key is needed.'
      : 'The owner needs to connect a model for this canvas.';
    getElement('connection-note').textContent =
      'This canvas shares the owner’s model connection and API quota. Connection settings are managed by the owner.';
  }
}
fetch('/api/config', {
  credentials: 'same-origin',
})
  .then((response) => {
    if (!response.ok) throw Error();
    return response.json();
  })
  .then((config) => {
    trafficPanel.configureTrafficControls(config);
    canManageModel = config.canManageModel !== false;
    isModelConnected = config.configured;
    modelConnectionSource = config.connectionSource || (isModelConnected ? 'server' : 'none');
    document.body.dataset.model = temporaryApiKey || isModelConnected ? 'connected' : 'missing';
    activeModelName = config.model;
    getElement('model').value = activeModelName;
    if (config.visual_models)
      drawingModels = {
        ...drawingModels,
        ...config.visual_models,
      };
    updateModelRoutingLabel();
    getElement('setup-model').textContent =
      isModelConnected || temporaryApiKey ? 'Model settings' : 'Save app connection';
    getElement('model').disabled = isModelConnected || isCheckingModelConnection;
    getElement('key').disabled = isModelConnected || isCheckingModelConnection;
    if (!temporaryApiKey)
      getElement('mode').textContent = isModelConnected
        ? 'Model remembered · ' +
          getActiveDrawingModelName() +
          (isFreeformDrawingEnabled ? ' · visual review ' + drawingModels.review : '')
        : 'Model setup required';
    if (!isShowingPreparedExample && !temporaryApiKey) {
      getElement('render-status').textContent = isModelConnected
        ? 'MODEL READY'
        : 'MODEL SETUP REQUIRED';
      getElement('model-notice').hidden = isModelConnected;
    }
    getElement('connection-help').textContent = isModelConnected
      ? modelConnectionSource === 'app'
        ? 'Your model is saved for this canvas on all your devices.'
        : modelConnectionSource === 'browser'
          ? 'Your model is remembered on this browser. No key entry needed.'
          : 'A server model is configured. No key entry needed.'
      : 'No API key is saved for this app yet. Save it once below to enable all your devices.';
    updateConnectionPermissions();
    sessionPanel.transcript(getElement('transcript').value, {
      sample: isShowingPreparedExample,
      connected: isModelConnected || !!temporaryApiKey,
    });
    if (!currentScene.nodes.length) renderScene(currentScene);
    if (!isShowingPreparedExample && getElement('transcript').value.trim())
      handleTranscriptChange();
  })
  .catch(() => {
    getElement('mode').textContent = 'Model service unavailable';
    document.body.dataset.model = 'error';
    getElement('model-notice').hidden = false;
    getElement('model-message').textContent =
      'The model service could not be reached. Reload or try again shortly.';
  });
let isCompactViewport = window.innerWidth < 600;
let isDesktopSidebarVisible = window.innerWidth >= 1000;
window.addEventListener?.('resize', () => {
  const nextDesktop = window.innerWidth >= 1000;
  if (nextDesktop !== isDesktopSidebarVisible) {
    isDesktopSidebarVisible = nextDesktop;
    setTranscriptOpen(nextDesktop, {
      focus: false,
    });
  }
  const compact = window.innerWidth < 600;
  if (compact === isCompactViewport) {
    updateCameraView();
    return;
  }
  isCompactViewport = compact;
  manualCameraBounds = null;
  if (compact && isShowingPreparedExample) isCameraFollowingSpeech = true;
  zoomLevel = 1;
  horizontalPan = verticalPan = 0;
  renderScene(currentScene);
});
getElement('app-starting').hidden = true;
