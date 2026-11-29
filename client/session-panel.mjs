const painterBusy = new Set([
  'thinking',
  'drawing',
  'working',
  'capturing',
  'repairing',
  'reviewing',
  'progress',
]);
const painterLabels = {
  idle: 'Ready',
  queued: 'Queued',
  thinking: 'Thinking',
  drawing: 'Drawing',
  working: 'Starting',
  capturing: 'Inspecting',
  repairing: 'Refining',
  reviewing: 'Checking',
  progress: 'Applying',
  done: 'Up to date',
  paused: 'Paused',
  cancelled: 'Stopped',
  budget: 'Limit reached',
  error: 'Needs attention',
};
const panelText = (id, value) => {
  const el = document.getElementById(id);
  if (el && el.textContent !== value) el.textContent = value;
};

// Status comes from the request/coordinator events, never invented reasoning,
// percentages or timer-driven phase changes. Timers display elapsed time only.
export class SessionPanel {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.rows = new Map(
      ['main', 'refine-1', 'refine-2'].map((id) => [
        id,
        {
          stage: 'idle',
          detail: id === 'main' ? 'Waiting for your next thought' : 'Earlier drawings, when needed',
          started: null,
          elapsed: 0,
        },
      ]),
    );
    this.input = '';
    this.lastSent = '';
    this.filteredInput = null;
    this.sample = false;
    this.connected = false;
    this.listening = false;
    this.muted = false;
    this.sentCount = 0;
    this.timer = null;
    this.render();
  }
  transcript(value, { sample = false, connected = this.connected } = {}) {
    this.input = String(value || '');
    this.sample = sample;
    this.connected = !!connected;
    if (this.filteredInput !== this.input) this.filteredInput = null;
    this.renderInput();
  }
  sent(text) {
    this.lastSent = text;
    this.filteredInput = null;
    this.sentCount++;
    panelText('last-sent-transcript', text);
    panelText('last-sent-count', String(this.sentCount));
    const disclosure = document.getElementById('last-sent-details');
    if (disclosure) disclosure.hidden = false;
    this.renderInput();
  }
  filtered(text) {
    this.filteredInput = text;
    this.renderInput();
  }
  microphone(listening, muted, recording = false) {
    this.listening = listening;
    this.muted = muted;
    this.recording = recording;
    this.renderInput();
  }
  main(state, { label = '', error = '' } = {}) {
    const row = this.rows.get('main');
    if (state === 'queued' && painterBusy.has(row.stage)) {
      this.renderInput();
      return;
    }
    const stage =
      {
        generating: 'thinking',
        ready: 'done',
        held: 'done',
        focused: 'done',
      }[state] || state;
    const detail =
      error ||
      (state === 'held'
        ? 'Keeping the picture steady'
        : state === 'focused'
          ? 'Following this thread'
          : state === 'queued'
            ? 'Gathering your words'
            : state === 'generating'
              ? 'Understanding the next thought'
              : state === 'drawing'
                ? label && label !== 'Drawing'
                  ? label
                  : 'Sketching the new thought'
                : state === 'ready'
                  ? 'Ready for the next thought'
                  : 'Waiting for your next thought');
    this.update('main', stage, detail, {
      restart: state === 'generating',
    });
  }
  background(activity, snapshot) {
    if (activity.id && this.rows.has(activity.id)) {
      const row = this.rows.get(activity.id);
      const record = snapshot?.scopes?.find((r) => r.id === activity.scopeId);
      let stage = activity.state;
      let detail = activity.label || 'Earlier drawing';
      if (stage === 'working') row.outcome = null;
      if (stage === 'done') {
        if (activity.retry && !record?.finished) {
          stage = 'queued';
          detail = 'Another refinement pass queued';
        } else if (activity.retry) {
          stage = 'budget';
          detail = 'Stopped at the refinement limit';
        } else detail = row.outcome || 'Review complete';
      }
      if (stage === 'cancelled') {
        stage =
          activity.reason === 'paused'
            ? 'paused'
            : activity.reason === 'budget'
              ? 'budget'
              : activity.reason === 'superseded'
                ? 'idle'
                : 'cancelled';
        detail =
          {
            paused: 'Resume when you are ready',
            budget: 'Stopped at the refinement limit',
            superseded: 'Following your correction',
            removed: 'Drawing removed',
            reset: 'Waiting for your next thought',
            cancelled: 'Refinement stopped',
          }[activity.reason] || 'Refinement stopped';
      }
      this.update(activity.id, stage, detail, {
        restart: activity.state === 'working',
        elapsed: activity.elapsedMs,
      });
    }
    this.sync(snapshot);
  }
  review(workerId, review) {
    const row = this.rows.get(workerId);
    if (!row) return;
    row.outcome =
      review.verdict === 'accept'
        ? review.changed
          ? 'Drawing refined and checked'
          : 'Drawing checked; kept as is'
        : 'Preparing another refinement';
  }
  sync(snapshot, pending = 0) {
    if (!snapshot) return;
    for (const [id, row] of this.rows) {
      if (id === 'main' || painterBusy.has(row.stage) || row.stage === 'error') continue;
      if (snapshot.paused) this.update(id, 'paused', 'Background painters paused');
      else if (snapshot.cancelled) this.update(id, 'cancelled', 'Background painters stopped');
      else if (pending && !snapshot.scopes.some((r) => r.workerId === id))
        this.update(
          id,
          'queued',
          snapshot.mainBusy ? 'Waiting for the main painter' : 'Earlier drawing queued',
        );
      else if (['paused', 'cancelled', 'queued'].includes(row.stage) && !pending)
        this.update(id, 'idle', 'Earlier drawings, when needed');
    }
    this.render();
  }
  update(id, stage, detail, { restart = false, elapsed } = {}) {
    const row = this.rows.get(id);
    if (!row) return;
    const wasBusy = painterBusy.has(row.stage);
    const busy = painterBusy.has(stage);
    if (restart || (busy && !wasBusy)) row.started = this.now();
    if (!busy && wasBusy && row.started !== null) row.elapsed = this.now() - row.started;
    if (Number.isFinite(elapsed)) row.elapsed = elapsed;
    row.stage = stage;
    row.detail = detail;
    this.render();
  }
  renderInput() {
    let state = !this.input.trim()
      ? 'Waiting for words'
      : this.sample
        ? 'Example · not sent'
        : this.rows.get('main').stage === 'error'
          ? 'Needs attention'
          : !this.connected
            ? 'Not sent · model needed'
            : this.filteredInput === this.input
              ? 'Filler skipped'
              : this.input.trim() === this.lastSent.trim()
                ? 'Sent'
                : 'Queued to send';
    panelText('transcript-delivery', state);
    panelText(
      'transcript-source',
      this.muted
        ? 'Muted'
        : this.listening
          ? 'Listening'
          : this.recording
            ? 'Recording voice'
            : 'Mic off',
    );
    panelText(
      'transcript-word-count',
      this.input.trim() ? `${this.input.trim().split(/\s+/).length} words` : '',
    );
  }
  render() {
    let active = 0;
    for (const [id, row] of this.rows) {
      const busy = painterBusy.has(row.stage);
      if (busy) active++;
      const el = document.getElementById('painter-' + id);
      el?.setAttribute('data-stage', row.stage);
      el?.setAttribute('aria-busy', String(busy));
      panelText('painter-' + id + '-state', painterLabels[row.stage] || 'Ready');
      panelText('painter-' + id + '-detail', row.detail);
      document.getElementById('painter-' + id + '-detail')?.setAttribute('title', row.detail);
      const elapsed = busy && row.started !== null ? this.now() - row.started : row.elapsed;
      panelText('painter-' + id + '-time', elapsed >= 1000 ? Math.floor(elapsed / 1000) + 's' : '');
    }
    const stages = [...this.rows.values()].map((row) => row.stage);
    panelText(
      'painters-active',
      active
        ? `${active} working`
        : stages.includes('error')
          ? 'Needs attention'
          : stages.includes('queued')
            ? 'Queued'
            : 'Ready',
    );
    if (active && this.timer === null && typeof window.setInterval === 'function')
      this.timer = window.setInterval(() => this.render(), 1000);
    else if (!active && this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.renderInput();
  }
  reset() {
    for (const [id, row] of this.rows)
      Object.assign(row, {
        stage: 'idle',
        detail: id === 'main' ? 'Waiting for your next thought' : 'Earlier drawings, when needed',
        started: null,
        elapsed: 0,
        outcome: null,
      });
    this.input = '';
    this.lastSent = '';
    this.filteredInput = null;
    this.sample = false;
    this.sentCount = 0;
    panelText('last-sent-transcript', '');
    panelText('last-sent-count', '');
    const disclosure = document.getElementById('last-sent-details');
    if (disclosure) {
      disclosure.hidden = true;
      disclosure.open = false;
    }
    this.render();
  }
}
