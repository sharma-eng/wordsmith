import { memo, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { createCanvasController } from '../canvas-controller.ts';
import { createUiStore, type UiState } from './store.ts';
import type { CanvasActions } from './types.ts';
import { Header, ExamplesPanel, MicrophoneControls, type ControlProps } from './CanvasControls.tsx';
import { SessionPanel } from './SessionPanel.tsx';
import { ModelConnectionDialog, TrafficDialog } from './Dialogs.tsx';
import { Icon } from './components.tsx';
import { Introduction } from './Introduction.tsx';

// React mounts these two empty SVGs once. Their retained contents and animation
// frames belong entirely to Pixi, the SVG fallback and the camera controller.
const DrawingSurface = memo(function DrawingSurface() {
  return (
    <>
      <svg
        id="visual"
        viewBox="0 0 1100 660"
        role="img"
        aria-label="Live generated diagram"
        data-empty="true"
      />
      <svg
        id="cursor-overlay"
        aria-hidden="true"
        ref={(element) => element?.setAttribute('hidden', '')}
      />
    </>
  );
});

function DrawingCanvas({ state, actions }: ControlProps) {
  return (
    <main id="canvas" aria-label="Visual canvas">
      <DrawingSurface />
      <span id="motion-caption" className="motion-caption" hidden={!state.showMotionCaption}>
        {state.motionCaption}
      </span>
      <div id="illustration-controls" className="illustration-controls" hidden={!state.showMotion}>
        <button
          id="pause-motion"
          aria-pressed={state.isMotionPaused}
          onClick={() => actions?.toggleMotion()}
        >
          {state.isMotionPaused ? 'Play motion' : 'Pause motion'}
        </button>
        <button
          id="next-frame"
          hidden={!state.hasAlgorithmSteps}
          onClick={() => actions?.nextAnimationFrame()}
        >
          Next step
        </button>
        <button
          id="replay-motion"
          hidden={!state.hasAlgorithmSteps}
          onClick={() => actions?.replayAnimation()}
        >
          Replay
        </button>
      </div>
      <div id="empty-state" className="empty-state" hidden={state.hasScene}>
        <div className="thought-mark" aria-hidden="true">
          <svg viewBox="0 0 110 56">
            <path d="M8 28h17c10 0 11-18 20-18s10 36 20 36 10-18 20-18h17" />
            <circle cx="8" cy="28" r="2.5" />
            <circle cx="102" cy="28" r="2.5" />
          </svg>
        </div>
        <h1>
          Talk it
          <br />
          <em>into view.</em>
        </h1>
        <p>A canvas for thinking out loud.</p>
        <button
          id="type-instead"
          className="type-instead"
          onClick={() => actions?.openTranscript()}
        >
          Or start with a few words <Icon name="arrow" className="arrow-icon" />
        </button>
      </div>
      <div className="zoom-tools" aria-label="Zoom controls">
        <button
          id="follow"
          aria-pressed={state.isFollowing}
          title="Keep the current idea in view"
          onClick={() => actions?.toggleFollow()}
        >
          Follow
        </button>
        <button id="zoom-out" aria-label="Zoom out" onClick={() => actions?.zoomOut()}>
          −
        </button>
        <button id="fit" title="Fit entire canvas" onClick={() => actions?.fitCanvas()}>
          <span id="zoom-level">{state.zoomLabel}</span>
        </button>
        <button id="zoom-in" aria-label="Zoom in" onClick={() => actions?.zoomIn()}>
          +
        </button>
      </div>
    </main>
  );
}

function applyPageState(state: UiState) {
  document.body.dataset.framework = 'react';
  document.body.dataset.model = state.modelStatus;
  document.body.dataset.scene = state.sceneType;
  document.body.dataset.rich = String(state.isRichScene);
  document.body.dataset.thinking = String(state.isThinking);
  document.documentElement.dataset.onboarding = state.onboardingPhase;
  document.body.classList.toggle('has-scene', state.hasScene);
  document.body.classList.toggle('is-listening', state.isListening);
  document.body.classList.toggle('transcript-open', state.isTranscriptOpen);
  document.body.classList.toggle('transcript-compact', state.isTranscriptCompact);
  document.body.classList.toggle('connection-open', state.isModelDialogOpen);
  document.body.classList.toggle('present', state.isPresentationMode);
}

export function App() {
  const [ui] = useState(createUiStore);
  const state = useSyncExternalStore(ui.subscribe, ui.getSnapshot);
  const [actions, setActions] = useState<CanvasActions>();
  useLayoutEffect(() => {
    const controller = createCanvasController(ui);
    setActions(controller.actions);
    return () => {
      void controller.dispose();
    };
  }, [ui]);
  useLayoutEffect(() => {
    applyPageState(state);
  }, [state]);

  return (
    <>
      <div className="canvas-workspace" inert={state.onboardingPhase !== 'off'}>
        <Header state={state} actions={actions} />
        <div id="app-starting" role="status" hidden={state.isReady}>
          Opening your canvas…
        </div>
        <DrawingCanvas state={state} actions={actions} />
        <ExamplesPanel state={state} actions={actions} />
        <SessionPanel state={state} actions={actions} />
        <MicrophoneControls state={state} actions={actions} />
        <footer className="canvas-footer">
          <span className="folio">
            W <span>01</span>
          </span>
          <span id="count">{state.visualCount}</span>
          <span id="latency" className="sr-only">
            {state.latency}
          </span>
          <span className="session-note">A thought, in progress.</span>
        </footer>
        <button
          id="exit-presentation"
          className="exit-presentation"
          onClick={() => actions?.togglePresentation()}
        >
          Exit focus <Icon name="arrow" className="arrow-icon back-icon" />
        </button>
      </div>
      <Introduction state={state} actions={actions} ui={ui} />
      <ModelConnectionDialog state={state} actions={actions} />
      <TrafficDialog state={state} actions={actions} />
    </>
  );
}
