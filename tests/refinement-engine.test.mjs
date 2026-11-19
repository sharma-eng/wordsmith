import test from 'node:test';
import assert from 'node:assert/strict';
import { RefinementEngine } from '../client/refinement-engine.mjs';

const drawing = (id, text = id) => ({ id, label: id.toUpperCase(), description: text, x: 0, y: 0, width: 300, height: 200, primitives: [{ id: id + '-label', kind: 'text', text, x: 20, y: 30 }] });
const scene = (...drawings) => ({ title: 'A live picture', type: 'freeform', drawings });
const tick = async () => { await Promise.resolve(); await Promise.resolve(); };
function fakeTime() {
  let now = 0, id = 0; const tasks = new Map();
  return {
    clock: () => now,
    timers: { setTimeout(fn, delay) { const key = ++id; tasks.set(key, { fn, at: now + delay }); return key; }, clearTimeout(key) { tasks.delete(key); } },
    advance(ms) { const end = now + ms; for (;;) { const next = [...tasks].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!next) break; tasks.delete(next[0]); now = next[1].at; next[1].fn(); } now = end; },
    get pendingTimers() { return tasks.size; }
  };
}
function fixture(options = {}) {
  const time = fakeTime(), calls = [], changes = [], activities = [], errors = [];
  const engine = new RefinementEngine({ ...time,
    run: args => new Promise((resolve, reject) => calls.push({ ...args, resolve, reject })),
    apply: ({ scope_id, response, partial }) => { changes.push({ scope_id, response, partial }); return response.updated || false; },
    onActivity: activity => activities.push(activity), onError: error => errors.push(error), ...options });
  const response = (call, updated, action = 'refine') => ({ action, scope_id: call.scope_id, base_version: call.base_version, primitives: [], remove_ids: [], ...(updated ? { updated } : {}) });
  return { engine, time, calls, changes, activities, errors, response };
}

test('two distinct model workers overlap and continue independent scopes while the main cursor works', async () => {
  const f = fixture();
  f.engine.commitMain(scene(drawing('a'), drawing('b'), drawing('c')), { transcript: 'First draw a, then b and c.', changedIds: ['a', 'b', 'c'] });
  assert.equal(f.calls.length, 2); assert.equal(f.engine.activeCount, 2);
  assert.deepEqual(new Set(f.calls.map(c => c.workerId)), new Set(['refine-1', 'refine-2']));
  assert.notEqual(f.calls[0].scope_id, f.calls[1].scope_id);
  f.engine.setMainBusy(true);
  const updated = { ...f.calls[0].scope, primitives: [...f.calls[0].scope.primitives, { id: 'curve', kind: 'path', d: 'M 0 0 C 1 2 3 4 5 6' }] };
  assert.equal(f.calls[0].onPartial(f.response(f.calls[0], updated)), true);
  assert.equal(f.changes.length, 1, 'An existing background request can visibly refine while main generation is in progress');
  f.calls[0].resolve(f.response(f.calls[0], updated, 'done')); await tick();
  assert.equal(f.calls.length, 2, 'New refinement requests wait behind the main cursor');
  assert.equal(f.engine.activeCount, 1); assert.equal(f.calls[1].signal.aborted, false);
  f.engine.setMainBusy(false);
  assert.equal(f.calls.length, 3); assert.equal(f.calls[2].scope_id, 'c', 'Unrefined older scopes get a first pass before another pass');
  assert.ok(f.activities.some(a => a.state === 'progress' && a.scopeId === 'a'));
  f.engine.destroy();
});

test('main corrections invalidate only the edited scope and cannot be restored by late partial or final refinements', async () => {
  const f = fixture(); const a = drawing('a', 'three workers'), b = drawing('b', 'database');
  f.engine.commitMain(scene(a, b), { changedIds: ['a', 'b'] }); const old = f.calls[0], independent = f.calls[1];
  f.engine.setMainBusy(true);
  const corrected = drawing('a', 'two workers');
  f.engine.commitMain(scene(corrected, b), { transcript: 'Actually two workers, not three.', changedIds: ['a'] });
  assert.equal(old.signal.aborted, true); assert.equal(independent.signal.aborted, false);
  assert.equal(old.onPartial(f.response(old, a)), false); old.resolve(f.response(old, a)); await tick();
  assert.equal(f.changes.length, 0);
  f.engine.setMainBusy(false);
  const latest = f.calls.find(c => c.scope_id === 'a' && c !== old);
  assert.equal(latest.scope.description, 'two workers'); assert.equal(latest.base_version, old.base_version + 1);
  assert.match(latest.transcript, /two workers/);
  latest.onPartial({ ...f.response(latest, a), base_version: old.base_version });
  latest.onPartial({ ...f.response(latest, a), scope_id: 'b' });
  assert.equal(f.changes.length, 0, 'Wrong version and wrong scope patches cannot commit');
  f.engine.destroy();
});

test('a reset isolates an older discussion even when a scope ID is reused', async () => {
  const f = fixture(); f.engine.commitMain(scene(drawing('same', 'old topic'))); const old = f.calls[0];
  f.engine.reset(); f.engine.commitMain(scene(drawing('same', 'new topic'))); const current = f.calls[1];
  old.onPartial(f.response(old, drawing('same', 'old topic'))); old.resolve(f.response(old, drawing('same', 'old topic'))); await tick();
  assert.equal(old.signal.aborted, true); assert.equal(f.changes.length, 0);
  assert.equal(current.scope.description, 'new topic');
  f.engine.destroy(); assert.equal(f.time.pendingTimers, 0);
});

test('pause and cancel abort work while preserving completed drawing snapshots and remaining finite budgets', async () => {
  const f = fixture({ concurrency: 1 }); f.engine.commitMain(scene(drawing('a'))); const first = f.calls[0];
  const better = { ...first.scope, primitives: [...first.scope.primitives, { id: 'detail', kind: 'ellipse', x: 10, y: 10 }] };
  first.onPartial(f.response(first, better)); f.time.advance(100);
  f.engine.setPaused(true); assert.equal(first.signal.aborted, true); assert.equal(f.engine.activeCount, 0);
  first.resolve(f.response(first, drawing('a', 'stale'))); await tick();
  assert.equal(f.calls.length, 1); assert.equal(f.engine.scopes.get('a').scope, better);
  f.engine.setPaused(false); assert.equal(f.calls.length, 2); assert.equal(f.calls[1].scope, better); assert.equal(f.calls[1].pass, 2);
  f.engine.cancel(); const second = f.calls[1]; assert.equal(second.signal.aborted, true);
  assert.equal(f.engine.pendingCount, 0, 'Cancel clears runnable pending work');
  f.engine.setMainBusy(false); assert.equal(f.calls.length, 2, 'Cancel does not immediately relaunch a worker');
  f.engine.commitMain(scene(drawing('b')), { changedIds: ['b'] }); assert.equal(f.calls.length, 3, 'A new authoritative speech commit can start fresh scoped work');
  f.engine.destroy();
});

test('refinement stops after bounded model passes and subsequent passes receive the actual refined snapshot', async () => {
  const f = fixture({ concurrency: 1, maxPasses: 2 }); f.engine.commitMain(scene(drawing('a')));
  const one = f.calls[0], refined = { ...one.scope, primitives: [...one.scope.primitives, { id: 'curve-1', kind: 'path', d: 'M 0 0 L 20 10' }] };
  one.resolve(f.response(one, refined)); await tick();
  assert.equal(f.calls.length, 2); assert.equal(f.calls[1].scope, refined); assert.equal(f.calls[1].base_version, one.base_version);
  const two = f.calls[1], final = { ...refined, primitives: [...refined.primitives, { id: 'curve-2', kind: 'path', d: 'M 1 1 L 30 20' }] };
  two.resolve(f.response(two, final)); await tick();
  f.engine.commitMain(scene(final), { changedIds: [] }); await tick();
  assert.equal(f.calls.length, 2); assert.equal(f.engine.activeCount, 0); assert.equal(f.engine.snapshot().scopes[0].finished, true);
  assert.equal(f.time.pendingTimers, 0); f.engine.destroy();
});

test('done and no-change responses stop without decorative progress or repeated paid calls', async () => {
  for (const action of ['done', 'refine']) {
    const f = fixture({ concurrency: 1 }); f.engine.commitMain(scene(drawing('a'))); const call = f.calls[0];
    call.resolve(f.response(call, undefined, action)); await tick();
    assert.equal(f.calls.length, 1); assert.equal(f.activities.some(a => a.state === 'progress'), false);
    assert.equal(f.engine.activeCount, 0); assert.equal(f.time.pendingTimers, 0); f.engine.destroy();
  }
});

test('request deadlines and cumulative active-time budgets stop streams and reject their late output', async () => {
  const f = fixture({ concurrency: 1, maxMs: 100, deadlineMs: 80 }); f.engine.commitMain(scene(drawing('a'))); const first = f.calls[0];
  f.time.advance(60); first.resolve(f.response(first, { ...first.scope, x: 3 })); await tick();
  assert.equal(f.calls.length, 2); const second = f.calls[1];
  f.time.advance(39); assert.equal(second.signal.aborted, false); f.time.advance(1);
  assert.equal(second.signal.aborted, true); assert.equal(f.engine.activeCount, 0);
  second.onPartial(f.response(second, { ...second.scope, x: 99 })); second.resolve(f.response(second, { ...second.scope, x: 99 })); await tick();
  assert.equal(f.calls.length, 2); assert.equal(f.changes.length, 1); assert.equal(f.engine.snapshot().scopes[0].spentMs, 100);
  assert.ok(f.activities.some(a => a.state === 'cancelled' && a.reason === 'budget')); f.engine.destroy();
  const one = fixture({ concurrency: 1, maxMs: 200, deadlineMs: 50 }); one.engine.commitMain(scene(drawing('deadline')));
  one.time.advance(50); assert.equal(one.calls[0].signal.aborted, true); assert.equal(one.engine.activeCount, 0); assert.equal(one.calls.length, 1);
  assert.equal(one.engine.snapshot().scopes[0].spentMs, 50); one.engine.destroy();
});

test('a provider or patch error stops that scope without a retry storm or unhandled rejection', async () => {
  const f = fixture({ concurrency: 1 }); f.engine.commitMain(scene(drawing('a'))); f.calls[0].reject(Error('provider unavailable')); await tick();
  assert.equal(f.calls.length, 1); assert.equal(f.errors.length, 1); assert.equal(f.engine.activeCount, 0); assert.equal(f.time.pendingTimers, 0);
  f.engine.commitMain(scene(drawing('a')), { changedIds: [] }); assert.equal(f.calls.length, 1);
  f.engine.destroy();
  const p = fixture({ apply: () => { throw Error('invalid drawing'); } }); p.engine.commitMain(scene(drawing('a'))); p.calls[0].onPartial(p.response(p.calls[0], { x: 1 }));
  assert.equal(p.calls[0].signal.aborted, true); assert.equal(p.errors.length, 1); p.engine.destroy();
});

test('activity callbacks can pause immediately without starting an already cancelled model call', () => {
  let engine; const calls = []; const time = fakeTime();
  engine = new RefinementEngine({ ...time, run: args => { calls.push(args); return Promise.resolve({ action: 'done' }); }, apply: () => false,
    onActivity: activity => { if (activity.state === 'working') engine.setPaused(true); } });
  engine.commitMain(scene(drawing('a'))); assert.equal(calls.length, 0); assert.equal(engine.activeCount, 0); assert.equal(time.pendingTimers, 0); engine.destroy();
});
