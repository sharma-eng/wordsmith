// Two scoped model workers refine existing drawings independently of the main
// speech request. apply() is deliberately synchronous: ownership is checked and
// a small visual patch commits atomically before a newer correction can win.
export class RefinementEngine {
  constructor({ run, apply, onActivity = () => {}, onError = () => {}, clock = () => performance.now(), timers = {}, concurrency = 2, maxPasses = 2, maxMs = 12000, deadlineMs = 15000 } = {}) {
    if (typeof run !== 'function' || typeof apply !== 'function') throw TypeError('Refinement requires model and patch callbacks.');
    this.run = run; this.apply = apply; this.onActivity = onActivity; this.onError = onError; this.clock = clock;
    this.schedule = timers.setTimeout ? (fn, ms) => timers.setTimeout(fn, ms) : (fn, ms) => globalThis.setTimeout(fn, ms);
    this.unschedule = timers.clearTimeout ? id => timers.clearTimeout(id) : id => globalThis.clearTimeout(id);
    this.concurrency = Math.max(1, Math.min(2, Math.floor(concurrency) || 2));
    this.maxPasses = Math.max(1, Math.min(4, Math.floor(maxPasses) || 2));
    this.maxMs = Math.max(1, Math.min(60000, Number(maxMs) || 12000));
    this.deadlineMs = Math.max(1, Math.min(60000, Number(deadlineMs) || 15000));
    this.scopes = new Map(); this.versions = new Map(); this.active = new Map();
    this.epoch = 0; this.sequence = 0; this.leaseSequence = 0; this.mainBusy = false; this.paused = false; this.cancelled = false; this.destroyed = false; this.pumping = false;
    this.transcript = ''; this.title = '';
  }

  // Only ids actually edited by the main cursor get a new semantic version.
  // Unchanged scopes keep both their refinements and their finite work budget.
  commitMain(scene, { transcript = this.transcript, changedIds = [], mainBusy } = {}) {
    if (this.destroyed) return;
    this.transcript = String(transcript || '').slice(-24000); this.title = String(scene?.title || '').slice(0, 120);
    if (mainBusy !== undefined) this.mainBusy = !!mainBusy;
    this.cancelled = false;
    const drawings = Array.isArray(scene?.drawings) ? scene.drawings.filter(scope => scope && typeof scope.id === 'string') : [];
    const present = new Set(drawings.map(scope => scope.id)), changed = new Set(changedIds);
    for (const [id, record] of this.scopes) if (!present.has(id)) {
      if (record.lease) this.stopLease(record.lease, 'removed');
      this.scopes.delete(id);
    }
    for (const scope of drawings) {
      if (!scope || typeof scope.id !== 'string') continue;
      let record = this.scopes.get(scope.id);
      if (!record || changed.has(scope.id)) {
        if (record?.lease) this.stopLease(record.lease, 'superseded');
        const version = (this.versions.get(scope.id) || 0) + 1; this.versions.set(scope.id, version);
        record = { scope, version, attempts: 0, spentMs: 0, finished: false, lease: null, order: record?.order ?? ++this.sequence, changedAt: ++this.sequence };
        this.scopes.set(scope.id, record);
        this.emit({ id: null, state: 'queued', scopeId: scope.id, label: scope.label || '', baseVersion: version, pass: 0 });
      }
    }
    this.pump();
  }
  reconcile(scene, options) { this.commitMain(scene, options); }
  setMainBusy(value) { this.mainBusy = !!value; if (!this.mainBusy) this.pump(); }
  updateScopeSnapshot(id, scope) {
    const record = this.scopes.get(id);
    if (record && scope?.id === id) record.scope = scope;
  }
  setPaused(value) {
    if (this.destroyed) return;
    this.paused = !!value;
    if (this.paused) for (const lease of [...this.active.values()]) this.stopLease(lease, 'paused');
    else { this.cancelled = false; this.pump(); }
  }
  cancel() {
    if (this.destroyed) return;
    this.cancelled = true;
    for (const lease of [...this.active.values()]) this.stopLease(lease, 'cancelled');
  }
  reset() {
    this.epoch++;
    for (const lease of [...this.active.values()]) this.stopLease(lease, 'reset');
    this.scopes.clear(); this.versions.clear(); this.mainBusy = false; this.cancelled = false;
    this.transcript = ''; this.title = '';
  }
  destroy() { this.destroyed = true; this.reset(); }
  get activeCount() { return this.active.size; }
  get pendingCount() { return this.cancelled || this.destroyed ? 0 : [...this.scopes.values()].filter(r => this.eligible(r)).length; }
  snapshot() {
    return { paused: this.paused, cancelled: this.cancelled, mainBusy: this.mainBusy, active: this.active.size,
      scopes: [...this.scopes].map(([id, r]) => ({ id, baseVersion: r.version, attempts: r.attempts, spentMs: Math.round(r.spentMs + (r.lease ? this.elapsed(r.lease) : 0)), finished: r.finished, workerId: r.lease?.workerId || null })) };
  }
  eligible(record) { return !record.finished && !record.lease && record.attempts < this.maxPasses && record.spentMs < this.maxMs; }
  pump() {
    if (this.pumping || this.destroyed || this.paused || this.cancelled || this.mainBusy) return;
    this.pumping = true;
    try {
      while (this.active.size < this.concurrency && !this.paused && !this.cancelled && !this.mainBusy) {
        const record = [...this.scopes.values()].filter(r => this.eligible(r)).sort((a, b) => a.attempts - b.attempts || a.changedAt - b.changedAt || a.order - b.order)[0];
        if (!record) break;
        const workerId = Array.from({ length: this.concurrency }, (_, i) => 'refine-' + (i + 1)).find(id => !this.active.has(id));
        this.launch(record, workerId);
      }
    } finally { this.pumping = false; }
  }
  contextFor(record) {
    const center = scope => ({ x: Number(scope.x || 0) + Number(scope.width || 0) / 2, y: Number(scope.y || 0) + Number(scope.height || 0) / 2 });
    const point = center(record.scope);
    const neighboring_scopes = [...this.scopes.values()].filter(r => r !== record).sort((a, b) => {
      const aPoint = center(a.scope), bPoint = center(b.scope);
      return Math.hypot(aPoint.x - point.x, aPoint.y - point.y) - Math.hypot(bPoint.x - point.x, bPoint.y - point.y);
    }).slice(0, 4).map(r => ({ id: r.scope.id, label: String(r.scope.label || '').slice(0, 100), description: String(r.scope.description || '').slice(0, 600) }));
    return { title: this.title, scope_label: record.scope.label || '', scope_description: record.scope.description || '', neighboring_scopes };
  }
  launch(record, workerId) {
    const lease = { token: ++this.leaseSequence, epoch: this.epoch, workerId, scopeId: record.scope.id, version: record.version, record, controller: new AbortController(), startedAt: this.clock(), alive: true, changed: false, timer: null };
    record.attempts++; record.lease = lease; this.active.set(workerId, lease);
    const limit = Math.min(this.deadlineMs, this.maxMs - record.spentMs);
    lease.timer = this.schedule(() => {
      if (!this.valid(lease)) return;
      record.finished = true; this.stopLease(lease, 'budget'); this.pump();
    }, limit);
    this.emit(this.activity(lease, 'working'));
    if (!this.valid(lease)) return;
    let result;
    try {
      result = this.run({ scope: record.scope, scope_id: lease.scopeId, base_version: lease.version, transcript: this.transcript, context: this.contextFor(record), signal: lease.controller.signal, pass: record.attempts, workerId,
        onPartial: response => {
          if (!this.valid(lease)) return false;
          try { return this.applyResponse(lease, response, true); }
          catch (error) { this.fail(lease, error); return false; }
        } });
    } catch (error) { this.fail(lease, error); return; }
    Promise.resolve(result).then(response => {
      if (!this.valid(lease)) return;
      try {
        const changed = this.applyResponse(lease, response, false);
        if (!this.valid(lease)) return;
        if (response?.action === 'done' || (!changed && !lease.changed)) record.finished = true;
        this.complete(lease);
      } catch (error) { this.fail(lease, error); }
    }, error => this.fail(lease, error));
  }
  valid(lease) {
    return lease.alive && !lease.controller.signal.aborted && this.epoch === lease.epoch && this.active.get(lease.workerId) === lease && this.scopes.get(lease.scopeId) === lease.record && lease.record.version === lease.version && lease.record.lease === lease;
  }
  applyResponse(lease, response, partial) {
    if (!this.valid(lease) || response?.action !== 'refine' || response.scope_id !== lease.scopeId || response.base_version !== lease.version) return false;
    const before = lease.record.scope;
    const applied = this.apply({ scope_id: lease.scopeId, base_version: lease.version, response, partial, workerId: lease.workerId, leaseId: lease.token });
    if (applied?.then) throw TypeError('Refinement patches must commit synchronously.');
    if (!this.valid(lease)) return false;
    let changed = applied === true;
    if (applied && typeof applied === 'object') {
      if (applied.id !== lease.scopeId) throw Error('A refinement changed its drawing scope.');
      changed = JSON.stringify(applied) !== JSON.stringify(before);
      if (changed) lease.record.scope = applied;
    }
    if (changed) {
      lease.changed = true;
      this.emit(this.activity(lease, 'progress', { partial }));
    }
    return changed;
  }
  elapsed(lease) { return Math.max(0, this.clock() - lease.startedAt); }
  detach(lease) {
    if (!lease.alive) return;
    lease.alive = false; this.unschedule(lease.timer); lease.timer = null;
    lease.record.spentMs += this.elapsed(lease);
    if (lease.record.lease === lease) lease.record.lease = null;
    if (this.active.get(lease.workerId) === lease) this.active.delete(lease.workerId);
    if (lease.record.attempts >= this.maxPasses || lease.record.spentMs >= this.maxMs) lease.record.finished = true;
  }
  complete(lease) {
    if (!this.valid(lease)) return;
    this.detach(lease); this.emit(this.activity(lease, 'done')); this.pump();
  }
  stopLease(lease, reason) {
    if (!lease.alive) return;
    this.detach(lease); lease.controller.abort(); this.emit(this.activity(lease, 'cancelled', { reason }));
  }
  fail(lease, error) {
    if (!this.valid(lease)) return;
    lease.record.finished = true; this.detach(lease); lease.controller.abort();
    this.emit(this.activity(lease, 'error')); this.reportError(error, this.activity(lease, 'error')); this.pump();
  }
  activity(lease, state, extra = {}) {
    return { id: lease.workerId, state, scopeId: lease.scopeId, label: lease.record.scope.label || '', baseVersion: lease.version, pass: lease.record.attempts, elapsedMs: Math.round(this.elapsed(lease)), leaseId: lease.token, ...extra };
  }
  emit(activity) { try { this.onActivity(activity); } catch (error) { this.reportError(error, activity); } }
  reportError(error, activity) { try { this.onError(error, activity); } catch {} }
}
