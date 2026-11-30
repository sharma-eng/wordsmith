import type { SessionView } from './ui/types.ts';
import type { PainterId, PainterActivity, RefinementSnapshot } from '../shared/painters.ts';
import type { DrawingReview } from '../shared/scene.ts';
interface PainterRow {
  stage: string;
  detail: string;
  started: number | null;
  elapsed: number;
  outcome?: string | null;
}
const painterBusy = new Set([
  'thinking',
  'drawing',
  'working',
  'capturing',
  'repairing',
  'reviewing',
  'progress',
]);
const painterLabels: Record<string, string> = {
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
// Status comes from the request/coordinator events, never invented reasoning,
// percentages or timer-driven phase changes. Timers display elapsed time only.
export class SessionStatus {
  onChange: (view: SessionView) => void;
  now;
  rows: Map<PainterId, PainterRow>;
  input;
  lastSent;
  filteredInput: string | null;
  sample;
  connected;
  listening;
  muted;
  sentCount;
  timer: number | null;
  recording = false;

  constructor({
    now = () => Date.now(),
    onChange = () => {},
  }: { now?: () => number; onChange?: (view: SessionView) => void } = {}) {
    this.onChange = onChange;
    this.now = now;
    this.rows = new Map(
      (['main', 'refine-1', 'refine-2'] as PainterId[]).map((id) => [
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
  transcript(value: string, { sample = false, connected = this.connected } = {}) {
    this.input = String(value || '');
    this.sample = sample;
    this.connected = !!connected;
    if (this.filteredInput !== this.input) this.filteredInput = null;
    this.renderInput();
  }
  filtered(text: string) {
    this.filteredInput = text;
    this.renderInput();
  }
  microphone(listening: boolean, muted: boolean, recording = false) {
    this.listening = listening;
    this.muted = muted;
    this.recording = recording;
    this.renderInput();
  }
  main(state: string, { label = '', error = '' } = {}) {
    const row = this.rows.get('main')!;
    if (state === 'queued' && painterBusy.has(row.stage)) {
      this.renderInput();
      return;
    }
    const stage =
      (
        {
          generating: 'thinking',
          ready: 'done',
          held: 'done',
          focused: 'done',
        } as Record<string, string>
      )[state] || state;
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
  background(activity: PainterActivity, snapshot: RefinementSnapshot) {
    if (activity.id && this.rows.has(activity.id)) {
      const row = this.rows.get(activity.id)!;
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
          }[activity.reason || ''] || 'Refinement stopped';
      }
      this.update(activity.id, stage, detail, {
        restart: activity.state === 'working',
        elapsed: activity.elapsedMs,
      });
    }
    this.sync(snapshot);
  }
  review(workerId: PainterId, review: DrawingReview) {
    const row = this.rows.get(workerId);
    if (!row) return;
    row.outcome =
      review.verdict === 'accept'
        ? review.changed
          ? 'Drawing refined and checked'
          : 'Drawing checked; kept as is'
        : 'Preparing another refinement';
  }
  sync(snapshot: RefinementSnapshot | null, pending = 0) {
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
  update(
    id: PainterId | null | undefined,
    stage: string,
    detail: string,
    { restart = false, elapsed }: { restart?: boolean; elapsed?: number } = {},
  ) {
    if (!id) return;
    const row = this.rows.get(id);
    if (!row) return;
    const wasBusy = painterBusy.has(row.stage);
    const busy = painterBusy.has(stage);
    if (restart || (busy && !wasBusy)) row.started = this.now();
    if (!busy && wasBusy && row.started !== null) row.elapsed = this.now() - row.started;
    if (typeof elapsed === 'number' && Number.isFinite(elapsed)) row.elapsed = elapsed;
    row.stage = stage;
    row.detail = detail;
    this.render();
  }
  sent(text: string) {
    this.lastSent = text;
    this.filteredInput = null;
    this.sentCount++;
    this.renderInput();
  }
  getDeliveryLabel() {
    if (!this.input.trim()) return 'Waiting for words';
    if (this.sample) return 'Example · not sent';
    if (this.rows.get('main')!.stage === 'error') return 'Needs attention';
    if (!this.connected) return 'Not sent · model needed';
    if (this.filteredInput === this.input) return 'Filler skipped';
    if (this.input.trim() === this.lastSent.trim()) return 'Sent';
    return 'Queued to send';
  }
  snapshot(): SessionView {
    const painters = [...this.rows].map(([id, row]) => {
      const isBusy = painterBusy.has(row.stage);
      const elapsed = isBusy && row.started !== null ? this.now() - row.started : row.elapsed;
      return {
        id,
        stage: row.stage,
        label: painterLabels[row.stage] || 'Ready',
        detail: row.detail,
        elapsedSeconds: Math.floor(elapsed / 1000),
        isBusy,
      };
    });
    const working = painters.filter((painter) => painter.isBusy).length;
    let activity = 'Ready';
    if (working) activity = working + ' working';
    else if (painters.some((painter) => painter.stage === 'error')) activity = 'Needs attention';
    else if (painters.some((painter) => painter.stage === 'queued')) activity = 'Queued';
    let microphone = 'Mic off';
    if (this.muted) microphone = 'Muted';
    else if (this.listening) microphone = 'Listening';
    else if (this.recording) microphone = 'Recording voice';
    return {
      delivery: this.getDeliveryLabel(),
      microphone,
      wordCount: this.input.trim() ? this.input.trim().split(/\s+/).length : 0,
      lastSentTranscript: this.lastSent,
      sentCount: this.sentCount,
      activity,
      painters,
    };
  }
  renderInput() {
    this.onChange(this.snapshot());
  }
  render() {
    const active = [...this.rows.values()].some((painter) => painterBusy.has(painter.stage));
    if (
      active &&
      this.timer === null &&
      typeof window !== 'undefined' &&
      typeof window.setInterval === 'function'
    )
      this.timer = window.setInterval(() => this.render(), 1000);
    else if (!active && this.timer !== null) {
      clearInterval(this.timer);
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
    this.render();
  }
  dispose() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }
}
