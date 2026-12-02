import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { UiState, UiStore } from './store.ts';
import type { CanvasActions } from './types.ts';
import { showSpeechWaveform } from '../speech-waveform.ts';
import { Icon } from './components.tsx';

function savedPreference(name: string) {
  try {
    return localStorage.getItem(name);
  } catch {
    return null;
  }
}

export function Introduction({
  state,
  actions,
  ui,
}: {
  state: UiState;
  actions?: CanvasActions;
  ui: UiStore;
}) {
  const initialized = useRef(false);
  const alive = useRef(true);
  const logo = useRef<HTMLHeadingElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const waveform = useRef<HTMLCanvasElement>(null);
  const [permissionError, setPermissionError] = useState('');
  const [isRequestingPermission, setRequestingPermission] = useState(false);
  const [hasReadTimeElapsed, setReadTimeElapsed] = useState(false);
  const phase = state.onboardingPhase;

  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  useEffect(() => {
    if (phase === 'off' || !actions) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') actions.finishIntroduction();
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [phase, actions]);

  const prepareMicrophone = useCallback(async () => {
    if (!actions) return;
    setPermissionError('');
    setRequestingPermission(true);
    try {
      const microphone = await actions.acquireMicrophone();
      microphone.release();
      if (alive.current && ui.getSnapshot().onboardingPhase === 'permission')
        ui.update({ onboardingPhase: 'intro' });
    } catch (error) {
      if (!alive.current || ui.getSnapshot().onboardingPhase !== 'permission') return;
      const denied = error instanceof DOMException && error.name === 'NotAllowedError';
      setPermissionError(
        denied
          ? 'Microphone access wasn’t granted. You can try again or start with text.'
          : 'Your microphone couldn’t open. You can try again or start with text.',
      );
    } finally {
      if (alive.current) setRequestingPermission(false);
    }
  }, [actions, ui]);

  useLayoutEffect(() => {
    if (!actions || initialized.current) return;
    initialized.current = true;
    if (savedPreference('davinci:onboarding-complete') === 'yes') {
      if (savedPreference('davinci:compact-transcript') === 'on') actions.finishIntroduction();
      return;
    }
    ui.update({ onboardingPhase: 'permission', isTranscriptOpen: false });
    void prepareMicrophone();
  }, [actions, prepareMicrophone, ui]);

  useEffect(() => {
    if (phase === 'listening' && state.transcript.trim()) ui.update({ onboardingPhase: 'words' });
    if (words.current && phase === 'words') words.current.scrollTop = words.current.scrollHeight;
  }, [phase, state.transcript, ui]);

  useEffect(() => {
    if (phase !== 'words') return;
    const timer = setTimeout(() => setReadTimeElapsed(true), 4000);
    return () => clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    // A slow model may take longer than the reading beat. Keep the words in
    // view until a real streamed drawing exists; never reveal a fake sketch.
    if (phase === 'words' && hasReadTimeElapsed && state.hasScene)
      ui.update({ onboardingPhase: 'moving', isTranscriptOpen: true, isTranscriptCompact: true });
  }, [phase, hasReadTimeElapsed, state.hasScene, ui]);

  useEffect(() => {
    if (!waveform.current || !actions || !state.isListening || state.isMicrophoneMuted) return;
    return showSpeechWaveform(waveform.current, actions.acquireMicrophone);
  }, [actions, state.isListening, state.isMicrophoneMuted]);

  useEffect(() => {
    if (phase !== 'moving' || !actions) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      actions.finishIntroduction();
      return;
    }
    const animations: Animation[] = [];
    const move = (element: HTMLElement | null, destination: Element | null) => {
      if (!element || !destination) return;
      const from = element.getBoundingClientRect();
      const to = destination.getBoundingClientRect();
      const scale =
        element === logo.current ? to.width / from.width : Math.min(to.width / from.width, 0.3);
      animations.push(
        element.animate(
          [
            { transform: 'translate(0, 0) scale(1)', opacity: 1, filter: 'blur(0px)' },
            {
              transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${scale})`,
              opacity: 0,
              filter: 'blur(0px)',
            },
          ],
          { duration: 950, easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'forwards' },
        ),
      );
    };
    move(logo.current, document.querySelector('.brand-wordmark'));
    move(words.current, document.getElementById('transcript'));
    let cancelled = false;
    void Promise.all(animations.map((animation) => animation.finished))
      .then(() => {
        if (!cancelled) actions.finishIntroduction();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      for (const animation of animations) animation.cancel();
    };
  }, [phase, actions]);

  function startSpeaking() {
    ui.update({ onboardingPhase: 'listening' });
    actions?.startFirstThought();
  }
  function useText() {
    actions?.finishIntroduction();
    actions?.openTranscript();
  }

  const isSpeakingStage = ['listening', 'words', 'moving'].includes(phase);
  const showConnectionHelp =
    isSpeakingStage && !['connected', 'checking'].includes(state.modelStatus);
  let listeningMessage = 'Go on. Say it as it comes.';
  if (showConnectionHelp) listeningMessage = state.modelMessage;
  else if (state.isSpeechConnecting) listeningMessage = 'Connecting your voice…';
  else if (!state.isListening) listeningMessage = state.microphoneStatus;
  else if (state.session.painters[0].isBusy) listeningMessage = 'DaVinci is shaping your idea…';
  return (
    <>
      <canvas
        id="speech-waveform"
        ref={waveform}
        className={`speech-waveform ${phase !== 'off' ? 'speech-waveform-intro' : ''}`}
        aria-hidden="true"
        hidden={!state.isListening || state.isMicrophoneMuted}
      />
      {phase !== 'off' && (
        <section className={`introduction introduction-${phase}`} aria-label="Welcome to DaVinci">
          <div className="introduction-veil" />
          <button className="skip-introduction" onClick={() => actions?.finishIntroduction()}>
            Skip intro
          </button>
          {phase === 'permission' ? (
            <div className="microphone-welcome">
              <span className="permission-mark">
                <Icon name="mic" />
              </span>
              <h1>
                A little room
                <br />
                <em>for your voice.</em>
              </h1>
              <p>Allow your microphone. Your ideas come next.</p>
              <p className="permission-status" role="status">
                {permissionError ||
                  (isRequestingPermission
                    ? 'Waiting for microphone permission…'
                    : 'Your microphone stays off until you start.')}
              </p>
              {!!permissionError && (
                <button className="introduction-start" onClick={() => void prepareMicrophone()}>
                  Enable microphone
                </button>
              )}
              <button className="introduction-text" onClick={useText}>
                Start with text
              </button>
            </div>
          ) : (
            <>
              <div className="introduction-brand">
                <h1 ref={logo} className="introduction-logo">
                  DaVinci<span>.</span>
                </h1>
                <div className="introduction-tagline" aria-label="A canvas for thinking out loud.">
                  <span aria-hidden="true">A canvas for thinking out loud.</span>
                  <svg aria-hidden="true" viewBox="0 0 360 16" preserveAspectRatio="none">
                    <path d="M 3 10 C 70 2 190 14 357 5" />
                  </svg>
                </div>
              </div>
              {phase === 'intro' && (
                <div className="introduction-invitation">
                  <button
                    id="start-first-thought"
                    className="introduction-start"
                    onClick={startSpeaking}
                  >
                    <Icon name="mic" />
                    Speak your idea
                  </button>
                  <span>No drawing needed. Just a thought.</span>
                </div>
              )}
              {isSpeakingStage && (
                <div className="first-thought">
                  <div
                    id="first-transcript"
                    ref={words}
                    className="first-transcript"
                    aria-live="polite"
                    aria-atomic="false"
                  >
                    {state.transcript.trim() ? (
                      state.transcript
                        .trim()
                        .split(/\s+/)
                        .map((word, index) => (
                          <span key={index} className="first-word">
                            {word}{' '}
                          </span>
                        ))
                    ) : (
                      <span className="first-thought-prompt">
                        {state.isSpeechConnecting
                          ? 'Opening your microphone…'
                          : 'What’s on your mind?'}
                      </span>
                    )}
                  </div>
                  <div className="first-thought-status" role="status">
                    {listeningMessage}
                  </div>
                  {showConnectionHelp && (
                    <button
                      className="introduction-text"
                      onClick={() => actions?.openModelDialog()}
                    >
                      Open model connection
                    </button>
                  )}
                  <button
                    className="introduction-text"
                    onClick={() =>
                      state.isListening ? actions?.toggleMicrophone() : actions?.startFirstThought()
                    }
                  >
                    {state.isListening ? 'Pause listening' : 'Resume listening'}
                  </button>
                  {!state.isListening && !state.isSpeechConnecting && (
                    <button className="introduction-text" onClick={useText}>
                      Start with text
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      )}
    </>
  );
}
