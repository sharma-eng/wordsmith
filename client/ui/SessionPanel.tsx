import { useEffect, useRef, useState } from 'react';
import { recordingClock } from '../session-recorder.ts';
import { painterNames } from '../../shared/painters.ts';
import type { ControlProps } from './CanvasControls.tsx';
import type { CanvasActions, RecordingView, SessionView } from './types.ts';
import { Icon } from './components.tsx';

function TranscriptPanel({
  transcript,
  session,
  actions,
}: {
  transcript: string;
  session: SessionView;
  actions?: CanvasActions;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const followsSpeech = useRef(true);
  const isScrollingToSpeech = useRef(false);
  useEffect(() => {
    const element = input.current;
    if (!element || !followsSpeech.current || document.activeElement === element) return;
    isScrollingToSpeech.current = true;
    element.scrollTop = element.scrollHeight;
    const frame = requestAnimationFrame(() => {
      isScrollingToSpeech.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [transcript]);
  return (
    <section className="session-transcript" aria-label="Your words">
      <div className="session-section-heading">
        <label htmlFor="transcript">Transcript</label>
        <span id="transcript-delivery" role="status">
          {session.delivery}
        </span>
      </div>
      <textarea
        id="transcript"
        ref={input}
        onScroll={() => {
          const element = input.current;
          if (!element || isScrollingToSpeech.current) return;
          followsSpeech.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < 32;
        }}
        aria-label="Live transcript"
        placeholder={
          'Speak freely. Your words appear here.\n\nYou can also type or correct a thought.'
        }
        spellCheck={false}
        value={transcript}
        onChange={(event) => actions?.updateTranscript(event.currentTarget.value)}
      />
      <div className="transcript-meta">
        <span id="transcript-word-count">
          {session.wordCount ? `${session.wordCount} words` : ''}
        </span>
        <button id="clear" className="text-control" onClick={() => actions?.clearCanvas()}>
          Clear canvas
        </button>
      </div>
      <details
        key={session.sentCount ? 'sent' : 'empty'}
        id="last-sent-details"
        className="last-sent"
        hidden={!session.lastSentTranscript}
      >
        <summary>
          Last sent to DaVinci <span id="last-sent-count">{session.sentCount || ''}</span>
        </summary>
        <p id="last-sent-transcript">{session.lastSentTranscript}</p>
      </details>
    </section>
  );
}

function PainterActivity({ session }: { session: SessionView }) {
  return (
    <>
      <div className="session-section-heading">
        <span>DaVinci &amp; minions</span>
        <span id="painters-active" role="status">
          {session.activity}
        </span>
      </div>
      {session.painters.map((painter, index) => (
        <div
          key={painter.id}
          id={`painter-${painter.id}`}
          className={`painter-row painter-${painter.id}`}
          data-stage={painter.stage}
          aria-busy={painter.isBusy}
        >
          <span className="painter-number" aria-hidden="true">
            {String(index + 1).padStart(2, '0')}
          </span>
          <div className="painter-copy">
            <div className="painter-line">
              <span className="painter-name">{painterNames[painter.id]}</span>
              <span id={`painter-${painter.id}-time`} className="painter-time" aria-hidden="true">
                {painter.elapsedSeconds ? `${painter.elapsedSeconds}s` : ''}
              </span>
            </div>
            <span
              id={`painter-${painter.id}-detail`}
              className="painter-detail"
              title={painter.detail}
            >
              {painter.detail}
            </span>
          </div>
          <span id={`painter-${painter.id}-state`} className="painter-state" role="status">
            {painter.label}
          </span>
        </div>
      ))}
    </>
  );
}

function RecordingControls({
  recording,
  audioMode,
  actions,
}: {
  recording: RecordingView;
  audioMode: string;
  actions?: CanvasActions;
}) {
  const [isPreviewVisible, setPreviewVisible] = useState(false);
  const preview = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    setPreviewVisible(false);
  }, [recording.videoUrl]);
  useEffect(() => {
    if (!isPreviewVisible || recording.isBusy) preview.current?.pause();
  }, [isPreviewVisible, recording.isBusy]);
  let buttonLabel = 'Record session';
  if (recording.phase === 'starting') buttonLabel = 'Opening mic…';
  if (recording.phase === 'recording') buttonLabel = 'Finish recording';
  if (recording.phase === 'stopping') buttonLabel = 'Saving…';
  const isExporting = recording.exportProgress !== null;
  const selected = recording.selectedRecording;
  return (
    <section
      id="recording-section"
      className="session-recording"
      aria-label="Session recording"
      data-state={recording.phase}
    >
      <div className="session-section-heading">
        <span>Recording</span>
        <span id="recording-time" aria-live="off">
          {recording.isBusy ? recording.elapsed : ''}
        </span>
      </div>
      <div className="recording-controls">
        <button
          id="record-session"
          className="record-button"
          disabled={!recording.isSupported || recording.isSaving || isExporting}
          aria-pressed={recording.phase === 'recording'}
          onClick={() => void actions?.toggleRecording()}
        >
          {buttonLabel}
        </button>
        <select
          id="recording-audio"
          aria-label="Recording audio"
          value={audioMode}
          disabled={recording.isBusy}
          onChange={(event) => actions?.setRecordingAudio(event.currentTarget.value)}
        >
          <option value="voice">Voice + canvas</option>
          <option value="silent">Canvas only</option>
        </select>
      </div>
      <p id="recording-status" className="recording-status" role="status">
        {recording.message}
      </p>
      <div
        id="recording-result"
        className="recording-result"
        hidden={recording.isBusy || !selected}
      >
        <a
          id="download-recording"
          href={recording.videoUrl || undefined}
          download={recording.videoFilename}
        >
          Download {selected?.audio ? 'voice + canvas' : 'canvas video'}
        </a>
        <button id="play-recording" onClick={() => setPreviewVisible(!isPreviewVisible)}>
          Play
        </button>
        <button
          id="make-timelapse"
          hidden={!selected?.counts?.frame || !!recording.timelapseUrl}
          disabled={isExporting}
          onClick={() => void actions?.createTimelapse()}
        >
          {isExporting
            ? `Creating 8× · ${Math.round((recording.exportProgress || 0) * 100)}%`
            : 'Create silent 8× timelapse'}
        </button>
        <button
          id="cancel-timelapse"
          hidden={!isExporting}
          onClick={() => actions?.cancelTimelapse()}
        >
          Cancel export
        </button>
        <a
          id="download-timelapse"
          href={recording.timelapseUrl || undefined}
          download={recording.timelapseFilename}
          hidden={!recording.timelapseUrl}
        >
          Download silent 8× timelapse
        </a>
        <video
          id="recording-preview"
          ref={preview}
          key={recording.videoUrl}
          src={recording.videoUrl || undefined}
          controls
          playsInline
          preload="metadata"
          aria-label="Recorded canvas and voice"
          hidden={!isPreviewVisible}
        />
      </div>
      <details
        id="saved-recordings"
        className="saved-recordings"
        hidden={!recording.savedRecordings.length}
      >
        <summary>Saved recordings on this device</summary>
        <div id="recording-history">
          {recording.savedRecordings.map((saved) => (
            <div className="recording-history-row" key={saved.id}>
              <button onClick={() => void actions?.selectRecording(saved)}>
                {new Date(saved.created).toLocaleString([], {
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                })}{' '}
                · {recordingClock(saved.duration || 0)}
                {saved.state === 'recording' ? ' · recovered' : ''}
              </button>
              <button
                disabled={recording.isBusy || isExporting}
                aria-label={`Delete saved recording from ${new Date(saved.created).toLocaleString()}`}
                onClick={() => void actions?.deleteRecording(saved)}
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}

export function SessionPanel({ state, actions }: ControlProps) {
  return (
    <aside
      id="transcript-panel"
      className="transcript-drawer session-panel"
      data-compact={state.isTranscriptCompact}
      aria-label="Live transcript and painter activity"
      hidden={!state.isTranscriptOpen}
    >
      <div className="compact-session-heading">
        <span>Your words</span>
        <button
          className="icon-control"
          aria-label="Expand transcript and painters"
          onClick={() => actions?.openTranscript()}
        >
          <Icon name="more" />
        </button>
      </div>
      <div className="panel-heading">
        <span className="micro-label">THE LIVE SESSION</span>
        <div className="session-panel-actions">
          <button
            className="text-control"
            aria-label="Minimize transcript"
            onClick={() => actions?.minimizeTranscript()}
          >
            Keep small
          </button>
          <button
            id="close-transcript"
            className="icon-control"
            aria-label="Close transcript"
            onClick={() => actions?.closeTranscript()}
          >
            <Icon name="close" />
          </button>
        </div>
      </div>
      <div className="session-panel-title">
        <h2>Words into view.</h2>
        <span id="transcript-source" className="session-source">
          {state.session.microphone}
        </span>
      </div>
      <TranscriptPanel transcript={state.transcript} session={state.session} actions={actions} />
      <span className="compact-painter-summary">
        DaVinci · {state.session.painters[0].label} · {state.session.activity}
      </span>
      <section className="session-painters" aria-label="DaVinci and minion activity">
        <PainterActivity session={state.session} />
        <div
          id="refinement-controls"
          className="refinement-controls"
          hidden={!state.showRefinements}
        >
          <span id="refinement-status" role="status">
            {state.refinementStatus}
          </span>
          <button
            id="pause-refinement"
            aria-pressed={state.areRefinementsPaused}
            onClick={() => actions?.toggleRefinements()}
          >
            {state.refinementButtonLabel}
          </button>
          <button id="cancel-refinement" onClick={() => actions?.cancelRefinements()}>
            Cancel minions
          </button>
          <details id="visual-review-details" hidden={!state.showReview}>
            <summary id="visual-review-summary">{state.reviewSummary}</summary>
            <div id="visual-review-findings">
              {state.reviewFindings.map((finding, index) => (
                <p key={index}>{finding}</p>
              ))}
            </div>
          </details>
        </div>
      </section>
      <details className="session-settings" id="session-settings">
        <summary>Speech &amp; visual memory</summary>
        <label htmlFor="speech-provider">Speech recognition</label>
        <select
          id="speech-provider"
          value={state.speechProvider}
          onChange={(event) => actions?.setSpeechProvider(event.currentTarget.value)}
        >
          <option value="realtime">AI streaming</option>
          <option value="browser">Browser speech</option>
        </select>
        <label htmlFor="speech-language">Language</label>
        <select
          id="speech-language"
          value={state.speechLanguage}
          onChange={(event) => actions?.setSpeechLanguage(event.currentTarget.value)}
        >
          <option value="">Auto detect</option>
          <option value="en">English</option>
          <option value="es">Spanish</option>
          <option value="fr">French</option>
          <option value="de">German</option>
          <option value="hi">Hindi</option>
          <option value="ja">Japanese</option>
          <option value="zh">Chinese</option>
        </select>
        <label htmlFor="speech-glossary">Names &amp; technical terms</label>
        <textarea
          id="speech-glossary"
          rows={2}
          placeholder="DaVinci, PixiJS, Kubernetes"
          value={state.speechGlossary}
          onChange={(event) => actions?.setSpeechGlossary(event.currentTarget.value)}
          aria-describedby="speech-settings-note"
        />
        <p id="speech-settings-note">
          Separate terms with commas. Changes apply when you next start listening. AI streaming
          sends microphone audio to OpenAI.
        </p>
        <p role="status" hidden={!state.speechSettingsError}>
          {state.speechSettingsError}
        </p>
        <div className="memory-controls">
          <label>
            <input
              id="visual-memory"
              type="checkbox"
              checked={state.isVisualMemoryEnabled}
              onChange={() => actions?.toggleVisualMemory()}
            />
            Reuse reviewed visuals
          </label>
          <span id="component-memory-count">
            {state.componentCount} saved {state.componentCount === 1 ? 'part' : 'parts'}
          </span>
          <button
            id="clear-visual-memory"
            className="text-control"
            onClick={() => void actions?.clearVisualMemory()}
          >
            Forget saved parts
          </button>
        </div>
        <p>
          Reviewed drawings and isolated parts stay on this device. Exact matches can be reused
          while new ideas are drawn freely.
        </p>
        <p role="status" hidden={!state.visualMemoryMessage}>
          {state.visualMemoryMessage}
        </p>
      </details>
      <RecordingControls
        recording={state.recording}
        audioMode={state.recordingAudioMode}
        actions={actions}
      />
      <p className="panel-note session-privacy">
        Your model receives the transcript and, with AI speech, microphone audio. Recordings stay on
        this device. Basic visit counts use an anonymous browser cookie; no speech, recordings or IP
        addresses are stored in traffic data.
      </p>
    </aside>
  );
}
