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

function DrawingCanvas({ state }: ControlProps) {
  return (
    <main id="canvas" aria-label="Visual canvas">
      <DrawingSurface />
      <div id="empty-state" hidden={state.hasScene} />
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
        <button
          id="reset-introduction"
          className="reset-introduction"
          hidden={state.onboardingPhase !== 'off' || state.isPresentationMode}
          disabled={
            state.recording.isBusy ||
            state.recording.isSaving ||
            state.recording.exportProgress !== null
          }
          aria-label="Reset onboarding"
          title="Replay the DaVinci introduction"
          onClick={() => actions?.resetIntroduction()}
        >
          Reset intro
        </button>
        <div className="sr-only">
          <span id="count">{state.visualCount}</span>
          <span id="latency">{state.latency}</span>
        </div>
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
