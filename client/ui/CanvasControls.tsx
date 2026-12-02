import { preparedExamples } from '../prepared-examples.ts';
import type { UiState } from './store.ts';
import type { CanvasActions } from './types.ts';
import { Icon } from './components.tsx';

export interface ControlProps {
  state: UiState;
  actions?: CanvasActions;
}

const layouts = [
  ['auto', 'Automatic'],
  ['flow', 'Flowchart'],
  ['architecture', 'Architecture'],
  ['mindmap', 'Mind map'],
  ['cards', 'Cards'],
  ['timeline', 'Timeline'],
  ['comparison', 'Comparison'],
  ['layers', 'Layers'],
  ['journey', 'Journey'],
  ['causal', 'Cause and effect'],
  ['transformation', 'Before and after'],
  ['algorithm', 'Algorithm'],
  ['chart', 'Chart'],
  ['funnel', 'Funnel'],
  ['balance', 'Balance'],
];

export function Header({ state, actions }: ControlProps) {
  const themeLabel = state.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  return (
    <header className="site-header">
      <a className="brand" href="./" aria-label="DaVinci home">
        <span className="brand-wordmark">
          DaVinci<span className="brand-dot">.</span>
        </span>
        <span className="brand-tagline">A canvas for thinking out loud.</span>
      </a>
      <div className="sr-only">
        <span id="canvas-title">{state.title}</span>
        <span id="render-status">{state.renderStatus}</span>
      </div>
      <nav className="header-actions" aria-label="Canvas controls">
        <details
          id="view-menu"
          className="view-menu"
          open={state.isViewMenuOpen}
          onToggle={(event) => {
            if (event.currentTarget.open !== state.isViewMenuOpen)
              actions?.setViewMenuOpen(event.currentTarget.open);
          }}
        >
          <summary className="menu-toggle" aria-label="Open menu" title="Menu">
            <span>Menu</span>
            <Icon name="more" />
          </summary>
          <div className="menu-content">
            <button
              id="toggle-examples"
              className="text-control"
              aria-expanded={state.isExamplesOpen}
              aria-controls="examples-panel"
              onClick={() => actions?.toggleExamples()}
            >
              Examples
            </button>
            <button
              id="toggle-transcript"
              className="menu-item"
              aria-label={
                state.isTranscriptOpen && state.isTranscriptCompact
                  ? 'Expand transcript'
                  : state.isTranscriptOpen
                    ? 'Close transcript'
                    : 'Open transcript'
              }
              aria-expanded={state.isTranscriptOpen}
              aria-controls="transcript-panel"
              title="Transcript · T"
              onClick={() => actions?.toggleTranscript()}
            >
              <span>Transcript &amp; painters</span>
              <Icon name="transcript" />
            </button>
            <button
              id="toggle-theme"
              className="menu-item"
              aria-label={themeLabel}
              aria-pressed={state.theme === 'dark'}
              title={themeLabel}
              onClick={() => actions?.toggleTheme()}
            >
              <span>{state.theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
              <Icon name={state.theme === 'dark' ? 'sun' : 'moon'} iconId="theme-icon" />
            </button>
            <button
              id="settings"
              className="model-control"
              aria-label="Model connection"
              aria-describedby="mode"
              onClick={() => actions?.openModelDialog()}
            >
              <span className="connection-dot" />
              <span>Model</span>
              <span id="mode" className="sr-only">
                {state.modelStatusLabel}
              </span>
            </button>

            <button id="type-instead" onClick={() => actions?.openTranscript()}>
              Write an idea <Icon name="arrow" className="arrow-icon" />
            </button>
            <span className="menu-label">APPEARANCE</span>
            <button
              id="system-theme"
              aria-pressed={state.usesSystemTheme}
              onClick={() => actions?.useSystemTheme()}
            >
              Use device theme
            </button>
            <div className="menu-divider" />
            <span className="menu-label">DRAWING</span>
            <button
              id="freeform-mode"
              aria-pressed={state.isFreeformMode}
              onClick={() => actions?.setFreeformMode(true)}
            >
              Freeform cursors
            </button>
            <button
              id="catalog-mode"
              aria-pressed={!state.isFreeformMode}
              onClick={() => actions?.setFreeformMode(false)}
            >
              Component library
            </button>
            <div className="menu-divider" />
            <div className="menu-section">
              <span className="menu-label">ARRANGEMENT</span>
              <div id="tabs" className="layout-options">
                {layouts.map(([value, label]) => (
                  <button
                    key={value}
                    data-type={value}
                    className={state.selectedLayout === value ? 'active' : ''}
                    onClick={() => actions?.selectLayout(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="menu-divider" />
            </div>
            <button id="undo" disabled={!state.canUndo} onClick={() => actions?.undoVisual()}>
              Undo last visual
            </button>
            <button id="present" onClick={() => actions?.togglePresentation()}>
              {state.isPresentationMode ? 'Exit focus mode' : 'Focus mode'}{' '}
              <Icon name="arrow" className="arrow-icon" />
            </button>
            <button id="export" onClick={() => actions?.exportSvg()}>
              Export SVG
            </button>
            <div className="menu-divider" />
            <span id="motion-caption" className="sr-only" hidden={!state.showMotionCaption}>
              {state.motionCaption}
            </span>
            <div id="illustration-controls" className="menu-playback" hidden={!state.showMotion}>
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

            <div className="menu-zoom" aria-label="Zoom controls">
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
            <span className="menu-label">SESSION</span>
            <button id="open-recording" onClick={() => actions?.openRecording()}>
              Recording &amp; downloads
            </button>
            <button id="my-device" onClick={() => actions?.openTraffic()}>
              {state.traffic.isOwnDevice ? 'My device · marked' : 'Mark this as my device'}
            </button>
            <button
              id="show-traffic"
              hidden={!state.traffic.isOwner}
              onClick={() => actions?.openTraffic()}
            >
              Traffic
            </button>
          </div>
        </details>
      </nav>
    </header>
  );
}

export function ExamplesPanel({ state, actions }: ControlProps) {
  return (
    <section
      id="examples-panel"
      className="examples-panel"
      aria-label="Sample diagrams"
      hidden={!state.isExamplesOpen}
    >
      <div className="panel-heading">
        <span className="micro-label">EXAMPLES</span>
        <button
          id="close-examples"
          className="icon-control"
          aria-label="Close examples"
          onClick={() => actions?.closeExamples()}
        >
          <Icon name="close" />
        </button>
      </div>
      <div id="examples" className="example-list">
        {preparedExamples.map((example, index) => (
          <button key={example.label} onClick={() => actions?.showExample(index)}>
            <span className="example-index">{String(index + 1).padStart(2, '0')}</span>
            <span>{example.label}</span>
            <Icon name="arrow" className="example-arrow arrow-icon" />
          </button>
        ))}
      </div>
      <button id="demo" className="demo-control" onClick={() => actions?.toggleDemo()}>
        {state.demoLabel} <Icon name="arrow" className="arrow-icon" />
      </button>
    </section>
  );
}

export function MicrophoneControls({ state, actions }: ControlProps) {
  let microphoneClass = 'voice-button';
  if (state.isListening) microphoneClass += ' listening';
  if (state.isMicrophoneMuted) microphoneClass += ' muted';
  return (
    <div className="voice-dock">
      <div id="story-controls" className="story-controls" hidden={!state.showStory}>
        <span id="story-chapter">{state.storyChapter}</span>
        <button
          id="story-next"
          className="inline-control"
          hidden={!state.showNextStory}
          onClick={() => actions?.nextStoryChapter()}
        >
          {state.storyNextLabel}
        </button>
      </div>
      <div
        id="model-notice"
        className="model-notice"
        role="status"
        hidden={!state.showModelNotice}
        data-state={state.modelNoticeStatus}
      >
        <span id="model-message">{state.modelMessage}</span>
        <button
          id="retry"
          className="inline-control"
          hidden={!state.showRetry}
          onClick={() => actions?.retryGeneration()}
        >
          Retry
        </button>
        <button
          id="setup-model"
          className="inline-control"
          onClick={() => actions?.openModelDialog()}
        >
          {state.modelSettingsLabel} <Icon name="arrow" className="arrow-icon" />
        </button>
      </div>
      <div className="voice-row">
        <button
          id="mic"
          className={microphoneClass}
          disabled={!state.isSpeechSupported}
          aria-pressed={state.isListening}
          aria-describedby="status"
          onClick={() => actions?.toggleMicrophone()}
        >
          <span className="voice-symbol">
            <Icon name={state.isMicrophoneMuted ? 'mic-off' : 'mic'} iconId="mic-icon" />
          </span>
          <span id="mic-label">{state.microphoneLabel}</span>
          <kbd className="sr-only">space</kbd>
        </button>
        <button
          id="mute"
          className="mute-button"
          disabled={state.isMuteDisabled}
          aria-pressed={state.isMicrophoneMuted}
          aria-describedby="status"
          title={state.muteTitle}
          onClick={() => actions?.toggleMute()}
        >
          <Icon name="mic-off" />
          <span id="mute-label">{state.isMicrophoneMuted ? 'Unmute' : 'Mute'}</span>
        </button>
      </div>
      <p id="status" className="sr-only" role="status">
        {state.microphoneStatus}
      </p>
    </div>
  );
}
