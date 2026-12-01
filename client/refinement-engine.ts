import type { Drawing, Scene, JsonValue, JsonObject, RefinementPatch } from '../shared/scene.ts';
import type {
  PainterId,
  PainterActivity,
  Timer,
  RefinementOptions,
  MainCommitOptions,
  RefinementSnapshot,
} from '../shared/painters.ts';
interface ScopeRecord {
  scope: Drawing;
  version: number;
  attempts: number;
  spentMs: number;
  finished: boolean;
  feedback: JsonValue;
  order: number;
  changedAt: number;
  lease: RefinementLease | null;
}
interface RefinementLease {
  token: number;
  epoch: number;
  workerId: PainterId;
  scopeId: string;
  version: number;
  record: ScopeRecord;
  controller: AbortController;
  startedAt: number;
  alive: boolean;
  changed: boolean;
  timer: Timer | null;
  reviewedOnly: boolean;
  stage: string | null;
}
// Keep image-review findings useful but small enough for the next repair call.
// Clone JSON data rather than retaining caller-owned objects or image payloads.
function boundedRefinementFeedback(value: unknown): JsonValue {
  if (value === null || value === undefined) return null;
  let remaining = 6000;
  const walk = (item: unknown, depth: number): JsonValue => {
    if (remaining <= 0 || depth > 5) return null;
    if (typeof item === 'string') {
      const text = item.slice(0, Math.min(1200, remaining));
      remaining -= text.length;
      return text;
    }
    if (typeof item === 'boolean' || item === null) {
      remaining -= 5;
      return item;
    }
    if (typeof item === 'number') {
      remaining -= 24;
      return Number.isFinite(item) ? item : null;
    }
    if (Array.isArray(item)) return item.slice(0, 12).map((child) => walk(child, depth + 1));
    if (item && typeof item === 'object') {
      const result: JsonObject = {};
      for (const [key, child] of Object.entries(item).slice(0, 16)) {
        if (remaining <= 0) break;
        if (['__proto__', 'constructor', 'prototype'].includes(key)) continue;
        const name = key.slice(0, 80);
        remaining -= name.length;
        result[name] = walk(child, depth + 1);
      }
      return result;
    }
    return null;
  };
  const result =
    typeof value === 'string'
      ? {
          summary: walk(value, 0),
        }
      : walk(value, 0);
  const encoded = JSON.stringify(result);
  return encoded.length <= 8000
    ? result
    : {
        summary: encoded.replace(/["\\\u0000-\u001f]/g, ' ').slice(0, 5900),
        truncated: true,
      };
}

// Two scoped model workers refine existing drawings independently of the main
// speech request. apply() is deliberately synchronous: ownership is checked and
// a small visual patch commits atomically before a newer correction can win.
export class RefinementEngine {
  run: RefinementOptions['run'];
  apply: RefinementOptions['apply'];
  onActivity: NonNullable<RefinementOptions['onActivity']>;
  onError: NonNullable<RefinementOptions['onError']>;
  onAccepted: NonNullable<RefinementOptions['onAccepted']>;
  clock;
  schedule;
  unschedule;
  concurrency;
  maxPasses;
  maxMs;
  deadlineMs;
  reviewedOnly;
  scopes: Map<string, ScopeRecord>;
  versions: Map<string, number>;
  active: Map<PainterId, RefinementLease>;
  epoch;
  sequence;
  leaseSequence;
  mainBusy;
  paused;
  cancelled;
  destroyed;
  pumping;
  transcript;
  title;

  constructor({
    run,
    apply,
    onActivity = () => {},
    onError = () => {},
    onAccepted = () => {},
    clock = () => performance.now(),
    timers = {},
    concurrency = 2,
    maxPasses = 2,
    maxMs = 12000,
    deadlineMs = 15000,
    reviewedOnly = false,
  }: RefinementOptions) {
    if (typeof run !== 'function' || typeof apply !== 'function')
      throw TypeError('Refinement requires model and patch callbacks.');
    this.run = run;
    this.apply = apply;
    this.onActivity = onActivity;
    this.onError = onError;
    this.onAccepted = onAccepted;
    this.clock = clock;
    this.schedule = timers.setTimeout
      ? (fn: () => void, ms: number) => timers.setTimeout!(fn, ms)
      : (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms);
    this.unschedule = timers.clearTimeout
      ? (id: Timer | null) => timers.clearTimeout!(id)
      : (id: Timer | null) => globalThis.clearTimeout(id ?? undefined);
    this.concurrency = Math.max(1, Math.min(2, Math.floor(concurrency) || 2));
    this.maxPasses = Math.max(1, Math.min(4, Math.floor(maxPasses) || 2));
    this.maxMs = Math.max(1, Math.min(180000, Number(maxMs) || 12000));
    this.deadlineMs = Math.max(1, Math.min(120000, Number(deadlineMs) || 15000));
    this.reviewedOnly = !!reviewedOnly;
    this.scopes = new Map();
    this.versions = new Map();
    this.active = new Map();
    this.epoch = 0;
    this.sequence = 0;
    this.leaseSequence = 0;
    this.mainBusy = false;
    this.paused = false;
    this.cancelled = false;
    this.destroyed = false;
    this.pumping = false;
    this.transcript = '';
    this.title = '';
  }

  // Only ids actually edited by the main cursor get a new semantic version.
  // Unchanged scopes keep both their refinements and their finite work budget.
  commitMain(
    scene: Scene,
    { transcript = this.transcript, changedIds = [], mainBusy }: MainCommitOptions = {},
  ) {
    if (this.destroyed) return;
    this.transcript = String(transcript || '').slice(-24000);
    this.title = String(scene?.title || '').slice(0, 120);
    if (mainBusy !== undefined) this.mainBusy = !!mainBusy;
    this.cancelled = false;
    const drawings = Array.isArray(scene?.drawings)
      ? scene.drawings.filter((scope) => scope && typeof scope.id === 'string')
      : [];
    const present = new Set(drawings.map((scope) => scope.id));
    const changed = new Set(changedIds);
    for (const [id, record] of this.scopes)
      if (!present.has(id)) {
        if (record.lease) this.stopLease(record.lease, 'removed');
        this.scopes.delete(id);
      }
    for (const scope of drawings) {
      if (!scope || typeof scope.id !== 'string') continue;
      let record = this.scopes.get(scope.id);
      if (!record || changed.has(scope.id)) {
        if (record?.lease) this.stopLease(record.lease, 'superseded');
        const version = (this.versions.get(scope.id) || 0) + 1;
        this.versions.set(scope.id, version);
        record = {
          scope,
          version,
          attempts: 0,
          spentMs: 0,
          finished: false,
          lease: null,
          feedback: null,
          order: record?.order ?? ++this.sequence,
          changedAt: ++this.sequence,
        };
        this.scopes.set(scope.id, record);
        this.emit({
          id: null,
          state: 'queued',
          scopeId: scope.id,
          label: scope.label || '',
          baseVersion: version,
          pass: 0,
        });
      }
    }
    this.pump();
  }
  reconcile(scene: Scene, options?: MainCommitOptions) {
    this.commitMain(scene, options);
  }
  setMainBusy(value: boolean) {
    this.mainBusy = !!value;
    if (!this.mainBusy) this.pump();
  }
  updateScopeSnapshot(id: string, scope: Drawing) {
    const record = this.scopes.get(id);
    if (record && scope?.id === id) record.scope = scope;
  }
  setPaused(value: boolean) {
    if (this.destroyed) return;
    this.paused = !!value;
    if (this.paused) for (const lease of [...this.active.values()]) this.stopLease(lease, 'paused');
    else {
      this.cancelled = false;
      this.pump();
    }
  }
  cancel() {
    if (this.destroyed) return;
    this.cancelled = true;
    for (const lease of [...this.active.values()]) this.stopLease(lease, 'cancelled');
  }
  reset() {
    this.epoch++;
    for (const lease of [...this.active.values()]) this.stopLease(lease, 'reset');
    this.scopes.clear();
    this.versions.clear();
    this.mainBusy = false;
    this.cancelled = false;
    this.transcript = '';
    this.title = '';
  }
  destroy() {
    this.destroyed = true;
    this.reset();
  }
  get activeCount() {
    return this.active.size;
  }
  get pendingCount() {
    return this.cancelled || this.destroyed
      ? 0
      : [...this.scopes.values()].filter((r) => this.eligible(r)).length;
  }
  snapshot(): RefinementSnapshot {
    return {
      paused: this.paused,
      cancelled: this.cancelled,
      mainBusy: this.mainBusy,
      active: this.active.size,
      scopes: [...this.scopes].map(([id, r]) => ({
        id,
        baseVersion: r.version,
        attempts: r.attempts,
        spentMs: Math.round(r.spentMs + (r.lease ? this.elapsed(r.lease) : 0)),
        finished: r.finished,
        workerId: r.lease?.workerId || null,
      })),
    };
  }
  eligible(record: ScopeRecord) {
    return (
      !record.finished &&
      !record.lease &&
      record.attempts < this.maxPasses &&
      record.spentMs < this.maxMs
    );
  }
  pump() {
    if (this.pumping || this.destroyed || this.paused || this.cancelled || this.mainBusy) return;
    this.pumping = true;
    try {
      while (
        this.active.size < this.concurrency &&
        !this.paused &&
        !this.cancelled &&
        !this.mainBusy
      ) {
        const record = [...this.scopes.values()]
          .filter((r) => this.eligible(r))
          .sort(
            (a, b) => a.attempts - b.attempts || a.changedAt - b.changedAt || a.order - b.order,
          )[0];
        if (!record) break;
        const workerId = Array.from(
          {
            length: this.concurrency,
          },
          (_, i) => ('refine-' + (i + 1)) as PainterId,
        ).find((id) => !this.active.has(id));
        this.launch(record, workerId!);
      }
    } finally {
      this.pumping = false;
    }
  }
  contextFor(record: ScopeRecord) {
    const center = (scope: Drawing) => ({
      x: Number(scope.x || 0) + Number(scope.width || 0) / 2,
      y: Number(scope.y || 0) + Number(scope.height || 0) / 2,
    });
    const point = center(record.scope);
    const neighboring_scopes = [...this.scopes.values()]
      .filter((r) => r !== record)
      .sort((a, b) => {
        const aPoint = center(a.scope);
        const bPoint = center(b.scope);
        return (
          Math.hypot(aPoint.x - point.x, aPoint.y - point.y) -
          Math.hypot(bPoint.x - point.x, bPoint.y - point.y)
        );
      })
      .slice(0, 4)
      .map((r) => ({
        id: r.scope.id,
        label: String(r.scope.label || '').slice(0, 100),
        description: String(r.scope.description || '').slice(0, 600),
      }));
    return {
      title: this.title,
      scope_label: record.scope.label || '',
      scope_description: record.scope.description || '',
      neighboring_scopes,
      ...(record.feedback
        ? {
            visual_findings: boundedRefinementFeedback(record.feedback),
          }
        : {}),
    };
  }
  launch(record: ScopeRecord, workerId: PainterId) {
    const lease: RefinementLease = {
      token: ++this.leaseSequence,
      epoch: this.epoch,
      workerId,
      scopeId: record.scope.id,
      version: record.version,
      record,
      controller: new AbortController(),
      startedAt: this.clock(),
      alive: true,
      changed: false,
      timer: null,
      reviewedOnly: this.reviewedOnly,
      stage: null,
    };
    record.attempts++;
    record.lease = lease;
    this.active.set(workerId, lease);
    const limit = Math.min(this.deadlineMs, this.maxMs - record.spentMs);
    lease.timer = this.schedule(() => {
      if (!this.valid(lease)) return;
      record.finished = true;
      this.stopLease(lease, 'budget');
      this.pump();
    }, limit);
    this.emit(this.activity(lease, 'working'));
    if (!this.valid(lease)) return;
    let result;
    try {
      result = this.run({
        scope: record.scope,
        scope_id: lease.scopeId,
        base_version: lease.version,
        transcript: this.transcript,
        context: this.contextFor(record),
        feedback: boundedRefinementFeedback(record.feedback),
        signal: lease.controller.signal,
        pass: record.attempts,
        workerId,
        onStage: (stage) => {
          if (!this.valid(lease) || !['capturing', 'repairing', 'reviewing'].includes(stage))
            return false;
          lease.reviewedOnly = true;
          lease.stage = stage;
          this.emit(
            this.activity(lease, stage, {
              stage,
            }),
          );
          return true;
        },
        onPartial: (response) => {
          if (!this.valid(lease) || lease.reviewedOnly) return false;
          try {
            return this.applyResponse(lease, response, true);
          } catch (error) {
            this.fail(lease, error);
            return false;
          }
        },
      });
    } catch (error) {
      this.fail(lease, error);
      return;
    }
    Promise.resolve(result).then(
      (response) => {
        if (!this.valid(lease)) return;
        try {
          if (
            !['refine', 'done', 'retry'].includes(response?.action) ||
            response.scope_id !== lease.scopeId ||
            response.base_version !== lease.version
          )
            throw Error('The refinement review did not match its drawing revision.');
          if (lease.reviewedOnly) {
            const verdict = response.visual_review?.verdict;
            const retryAllowed =
              ['repair', 'reject'].includes(verdict || '') ||
              (verdict === 'accept' && response.visual_review?.needs_more === true);
            if (response.action === 'retry' ? !retryAllowed : verdict !== 'accept')
              throw Error('A refinement must pass visual review before it can be accepted.');
          }
          if (response.action === 'retry') {
            record.feedback = boundedRefinementFeedback(
              response.feedback ?? response.visual_review,
            );
            this.complete(lease, {
              retry: true,
              reason: 'review-repair',
            });
            return;
          }
          const changed = this.applyResponse(lease, response, false);
          if (!this.valid(lease)) return;
          // Review callbacks run before commit. Promote reusable geometry only
          // here, after this lease still owns the accepted drawing revision.
          if (
            (response.action === 'done' || changed) &&
            response.visual_review?.verdict === 'accept' &&
            response.visual_review.needs_more !== true
          ) {
            try {
              this.onAccepted(structuredClone(record.scope), record.version);
            } catch (error) {
              this.reportError(error, this.activity(lease, 'error'));
            }
            if (!this.valid(lease)) return;
          }
          record.feedback = null;
          if (
            response.action === 'done' ||
            response.stop_after_accept === true ||
            (!changed && !lease.changed)
          )
            record.finished = true;
          this.complete(lease);
        } catch (error) {
          this.fail(lease, error);
        }
      },
      (error) => this.fail(lease, error),
    );
  }
  valid(lease: RefinementLease) {
    return (
      lease.alive &&
      !lease.controller.signal.aborted &&
      this.epoch === lease.epoch &&
      this.active.get(lease.workerId) === lease &&
      this.scopes.get(lease.scopeId) === lease.record &&
      lease.record.version === lease.version &&
      lease.record.lease === lease
    );
  }
  applyResponse(lease: RefinementLease, response: RefinementPatch, partial: boolean) {
    if (
      !this.valid(lease) ||
      response?.action !== 'refine' ||
      response.scope_id !== lease.scopeId ||
      response.base_version !== lease.version
    )
      return false;
    const before = lease.record.scope;
    const applied = this.apply({
      scope_id: lease.scopeId,
      base_version: lease.version,
      response,
      partial,
      workerId: lease.workerId,
      leaseId: lease.token,
    });
    if (applied && typeof applied === 'object' && 'then' in applied && applied.then)
      throw TypeError('Refinement patches must commit synchronously.');
    if (!this.valid(lease)) return false;
    let changed = applied === true;
    if (applied && typeof applied === 'object') {
      if (applied.id !== lease.scopeId) throw Error('A refinement changed its drawing scope.');
      changed = JSON.stringify(applied) !== JSON.stringify(before);
      if (changed) lease.record.scope = applied;
    }
    if (changed) {
      lease.changed = true;
      this.emit(
        this.activity(lease, 'progress', {
          partial,
        }),
      );
    }
    return changed;
  }
  elapsed(lease: RefinementLease) {
    return Math.max(0, this.clock() - lease.startedAt);
  }
  detach(lease: RefinementLease) {
    if (!lease.alive) return;
    lease.alive = false;
    this.unschedule(lease.timer);
    lease.timer = null;
    lease.record.spentMs += this.elapsed(lease);
    if (lease.record.lease === lease) lease.record.lease = null;
    if (this.active.get(lease.workerId) === lease) this.active.delete(lease.workerId);
    if (lease.record.attempts >= this.maxPasses || lease.record.spentMs >= this.maxMs)
      lease.record.finished = true;
  }
  complete(lease: RefinementLease, extra: Partial<PainterActivity> = {}) {
    if (!this.valid(lease)) return;
    this.detach(lease);
    this.emit(this.activity(lease, 'done', extra));
    this.pump();
  }
  stopLease(lease: RefinementLease, reason: string) {
    if (!lease.alive) return;
    this.detach(lease);
    lease.controller.abort();
    this.emit(
      this.activity(lease, 'cancelled', {
        reason,
      }),
    );
  }
  fail(lease: RefinementLease, error: unknown) {
    if (!this.valid(lease)) return;
    lease.record.finished = true;
    this.detach(lease);
    lease.controller.abort();
    this.emit(this.activity(lease, 'error'));
    this.reportError(error, this.activity(lease, 'error'));
    this.pump();
  }
  activity(lease: RefinementLease, state: string, extra: Partial<PainterActivity> = {}) {
    return {
      id: lease.workerId,
      state,
      scopeId: lease.scopeId,
      label: lease.record.scope.label || '',
      baseVersion: lease.version,
      pass: lease.record.attempts,
      elapsedMs: Math.round(this.elapsed(lease)),
      leaseId: lease.token,
      ...extra,
    };
  }
  emit(activity: PainterActivity) {
    try {
      this.onActivity(activity);
    } catch (error) {
      this.reportError(error, activity);
    }
  }
  reportError(error: unknown, activity: PainterActivity) {
    try {
      this.onError(error, activity);
    } catch {}
  }
}
