import type { ControlProps } from './CanvasControls.tsx';
import { Dialog, Icon } from './components.tsx';

export function ModelConnectionDialog({ state, actions }: ControlProps) {
  let initialFocus = '#key';
  if (!state.canManageModel) initialFocus = '#close-connection';
  else if (state.areModelInputsDisabled) initialFocus = '#connect';
  return (
    <Dialog
      id="config"
      titleId="connection-title"
      isOpen={state.isModelDialogOpen}
      onClose={() => actions?.closeModelDialog()}
      initialFocus={initialFocus}
    >
      <form
        id="connection-form"
        className="connection-card"
        aria-busy={state.isCheckingConnection}
        onSubmit={(event) => {
          event.preventDefault();
          void actions?.connectModel();
        }}
      >
        <div className="panel-heading">
          <span className="micro-label">THE CONNECTION</span>
          <button
            id="close-connection"
            type="button"
            className="icon-control"
            aria-label="Close model settings"
            onClick={() => actions?.closeModelDialog()}
          >
            <Icon name="close" />
          </button>
        </div>
        <h2 id="connection-title">
          A mind for
          <br />
          <em>your canvas.</em>
        </h2>
        <p id="connection-intro" className="connection-intro">
          {state.modelIntro}
        </p>
        <p id="model-routing" className="model-routing">
          {state.modelRouting}
        </p>
        <p id="connection-help" className="connection-help">
          {state.modelHelp}
        </p>
        <label id="connection-key-field" htmlFor="key" hidden={!state.canManageModel}>
          OPENAI API KEY
          <input
            id="key"
            name="api-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={state.modelKeyPlaceholder}
            aria-describedby="connection-feedback"
            aria-invalid={state.isModelKeyInvalid}
            disabled={state.areModelInputsDisabled}
            value={state.modelKey}
            onChange={(event) => actions?.setModelKey(event.currentTarget.value)}
          />
        </label>
        <label id="connection-model-field" htmlFor="model" hidden={!state.canManageModel}>
          COMPONENT LIBRARY MODEL
          <input
            id="model"
            required={state.canManageModel}
            aria-describedby="connection-feedback"
            disabled={state.areModelInputsDisabled}
            value={state.selectedModel}
            onChange={(event) => actions?.setModelName(event.currentTarget.value)}
          />
        </label>
        <div
          id="connection-feedback"
          role="status"
          aria-live="polite"
          hidden={!state.showModelFeedback}
          data-state={state.modelFeedbackStatus}
        >
          {state.modelFeedback}
        </div>
        <button
          id="connect"
          type="submit"
          className="primary"
          hidden={!state.canManageModel}
          disabled={state.isCheckingConnection}
        >
          {state.connectButtonLabel} <Icon name="arrow" className="arrow-icon" />
        </button>
        <div className="connection-foot">
          <button
            id="disconnect"
            type="button"
            className="text-control"
            hidden={!state.canManageModel}
            disabled={state.isCheckingConnection}
            onClick={() => void actions?.disconnectModel()}
          >
            {state.disconnectButtonLabel}
          </button>
          <span>Saved for this app.</span>
        </div>
        <a
          id="owner-signin"
          className="owner-signin"
          href="/signin-with-chatgpt"
          target="_top"
          hidden={state.canManageModel}
        >
          Owner sign-in <Icon name="arrow" className="arrow-icon" />
        </a>
        <p id="connection-note" className="panel-note">
          {state.modelNote}
        </p>
      </form>
    </Dialog>
  );
}

export function TrafficDialog({ state, actions }: ControlProps) {
  const traffic = state.traffic;
  return (
    <Dialog
      id="traffic-modal"
      titleId="traffic-title"
      isOpen={traffic.isOpen}
      onClose={() => actions?.closeTraffic()}
    >
      <section className="connection-card traffic-card">
        <div className="panel-heading">
          <span className="micro-label">THE AUDIENCE</span>
          <button
            id="close-traffic"
            className="icon-control"
            aria-label="Close traffic"
            onClick={() => actions?.closeTraffic()}
          >
            <Icon name="close" />
          </button>
        </div>
        <h2 id="traffic-title">Who’s here.</h2>
        <p id="traffic-description" className="panel-note">
          {traffic.isOwner
            ? 'Last 30 days. Your marked browsers and automated tests are counted separately.'
            : 'Sign in as the canvas owner once on this browser to mark it as yours. Other visitors cannot mark devices or see traffic.'}
        </p>
        <a
          id="traffic-signin"
          className="owner-signin"
          href="/signin-with-chatgpt"
          target="_top"
          hidden={traffic.isOwner}
        >
          Sign in as owner <Icon name="arrow" className="arrow-icon" />
        </a>
        <div id="traffic-owner" hidden={!traffic.isOwner}>
          <div className="traffic-totals">
            <div>
              <strong id="traffic-others">{traffic.summary.other_devices}</strong>
              <span>Other devices</span>
            </div>
            <div>
              <strong id="traffic-own">{traffic.summary.own_devices}</strong>
              <span>Your devices</span>
            </div>
            <div>
              <strong id="traffic-drawings">{traffic.summary.other_drawings}</strong>
              <span>Other drawing requests</span>
            </div>
          </div>
          <p id="traffic-message" className="panel-note" role="status">
            {traffic.message}
          </p>
          <div id="traffic-devices">
            {traffic.devices.map((device) => {
              let buttonLabel = 'Mark as mine';
              if (device.is_automated) buttonLabel = 'Automated test';
              else if (device.is_owner) buttonLabel = 'Yours ✓';
              return (
                <div className="traffic-device" key={device.id}>
                  <div>
                    <strong>
                      {device.browser} · {device.system}
                      {device.id === traffic.currentDeviceId ? ' · this browser' : ''}
                    </strong>
                    <span>
                      {device.device}
                      {device.country ? ' · ' + device.country : ''} · {device.visits} visits ·{' '}
                      {device.drawings} drawing requests · last{' '}
                      {new Date(device.last_seen).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <button
                    className="text-control"
                    disabled={
                      !!device.is_automated ||
                      traffic.isLoading ||
                      device.id === traffic.currentDeviceId
                    }
                    title={
                      device.is_owner
                        ? 'Count this browser as another device'
                        : 'Exclude this browser from other-device traffic'
                    }
                    onClick={() => void actions?.markOwnDevice(device)}
                  >
                    {buttonLabel}
                  </button>
                </div>
              );
            })}
          </div>
          <button
            id="refresh-traffic"
            className="text-control"
            disabled={traffic.isLoading}
            onClick={() => void actions?.refreshTraffic()}
          >
            Refresh traffic
          </button>
          <p className="panel-note">
            A device means one browser profile, not a confirmed person. Mark your other browsers as
            yours to exclude them. Cookies reset in private browsing or when cleared. Counts begin
            with this update.
          </p>
        </div>
      </section>
    </Dialog>
  );
}
