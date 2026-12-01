import test from 'node:test';
import assert from 'node:assert/strict';
import { RefinementEngine } from '../client/refinement-engine.ts';

const drawing = (id, text = id) => ({
  id,
  label: id.toUpperCase(),
  description: text,
  x: 0,
  y: 0,
  width: 300,
  height: 200,
  primitives: [{ id: id + '-label', kind: 'text', text, x: 20, y: 30 }],
});
const scene = (...drawings) => ({ title: 'A live picture', type: 'freeform', drawings });
const tick = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
function fakeTime() {
  let now = 0,
    id = 0;
  const tasks = new Map();
  return {
    clock: () => now,
    timers: {
      setTimeout(fn, delay) {
        const key = ++id;
        tasks.set(key, { fn, at: now + delay });
        return key;
      },
      clearTimeout(key) {
        tasks.delete(key);
      },
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...tasks].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        tasks.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
    get pendingTimers() {
      return tasks.size;
    },
  };
}
function fixture(options = {}) {
  const time = fakeTime(),
    calls = [],
    changes = [],
    activities = [],
    errors = [];
  const engine = new RefinementEngine({
    ...time,
    run: (args) => new Promise((resolve, reject) => calls.push({ ...args, resolve, reject })),
    apply: ({ scope_id, response, partial }) => {
      changes.push({ scope_id, response, partial });
      return response.updated || false;
    },
    onActivity: (activity) => activities.push(activity),
    onError: (error) => errors.push(error),
    ...options,
  });
  const response = (call, updated, action = 'refine') => ({
    action,
    scope_id: call.scope_id,
    base_version: call.base_version,
    primitives: [],
    remove_ids: [],
    ...(updated ? { updated } : {}),
  });
  return { engine, time, calls, changes, activities, errors, response };
}

test('two distinct model workers overlap and continue independent scopes while the main cursor works', async () => {
  const f = fixture();
  f.engine.commitMain(scene(drawing('a'), drawing('b'), drawing('c')), {
    transcript: 'First draw a, then b and c.',
    changedIds: ['a', 'b', 'c'],
  });
  assert.equal(f.calls.length, 2);
  assert.equal(f.engine.activeCount, 2);
  assert.deepEqual(new Set(f.calls.map((c) => c.workerId)), new Set(['refine-1', 'refine-2']));
  assert.notEqual(f.calls[0].scope_id, f.calls[1].scope_id);
  f.engine.setMainBusy(true);
  const updated = {
    ...f.calls[0].scope,
    primitives: [
      ...f.calls[0].scope.primitives,
      { id: 'curve', kind: 'path', d: 'M 0 0 C 1 2 3 4 5 6' },
    ],
  };
  assert.equal(f.calls[0].onPartial(f.response(f.calls[0], updated)), true);
  assert.equal(
    f.changes.length,
    1,
    'An existing background request can visibly refine while main generation is in progress',
  );
  f.calls[0].resolve(f.response(f.calls[0], updated, 'done'));
  await tick();
  assert.equal(f.calls.length, 2, 'New refinement requests wait behind the main cursor');
  assert.equal(f.engine.activeCount, 1);
  assert.equal(f.calls[1].signal.aborted, false);
  f.engine.setMainBusy(false);
  assert.equal(f.calls.length, 3);
  assert.equal(
    f.calls[2].scope_id,
    'c',
    'Unrefined older scopes get a first pass before another pass',
  );
  assert.ok(f.activities.some((a) => a.state === 'progress' && a.scopeId === 'a'));
  f.engine.destroy();
});

test('main corrections invalidate only the edited scope and cannot be restored by late partial or final refinements', async () => {
  const f = fixture();
  const a = drawing('a', 'three workers'),
    b = drawing('b', 'database');
  f.engine.commitMain(scene(a, b), { changedIds: ['a', 'b'] });
  const old = f.calls[0],
    independent = f.calls[1];
  f.engine.setMainBusy(true);
  const corrected = drawing('a', 'two workers');
  f.engine.commitMain(scene(corrected, b), {
    transcript: 'Actually two workers, not three.',
    changedIds: ['a'],
  });
  assert.equal(old.signal.aborted, true);
  assert.equal(independent.signal.aborted, false);
  assert.equal(old.onPartial(f.response(old, a)), false);
  old.resolve(f.response(old, a));
  await tick();
  assert.equal(f.changes.length, 0);
  f.engine.setMainBusy(false);
  const latest = f.calls.find((c) => c.scope_id === 'a' && c !== old);
  assert.equal(latest.scope.description, 'two workers');
  assert.equal(latest.base_version, old.base_version + 1);
  assert.match(latest.transcript, /two workers/);
  latest.onPartial({ ...f.response(latest, a), base_version: old.base_version });
  latest.onPartial({ ...f.response(latest, a), scope_id: 'b' });
  assert.equal(f.changes.length, 0, 'Wrong version and wrong scope patches cannot commit');
  f.engine.destroy();
});

test('a reset isolates an older discussion even when a scope ID is reused', async () => {
  const f = fixture();
  f.engine.commitMain(scene(drawing('same', 'old topic')));
  const old = f.calls[0];
  f.engine.reset();
  f.engine.commitMain(scene(drawing('same', 'new topic')));
  const current = f.calls[1];
  old.onPartial(f.response(old, drawing('same', 'old topic')));
  old.resolve(f.response(old, drawing('same', 'old topic')));
  await tick();
  assert.equal(old.signal.aborted, true);
  assert.equal(f.changes.length, 0);
  assert.equal(current.scope.description, 'new topic');
  f.engine.destroy();
  assert.equal(f.time.pendingTimers, 0);
});

test('pause and cancel abort work while preserving completed drawing snapshots and remaining finite budgets', async () => {
  const f = fixture({ concurrency: 1 });
  f.engine.commitMain(scene(drawing('a')));
  const first = f.calls[0];
  const better = {
    ...first.scope,
    primitives: [...first.scope.primitives, { id: 'detail', kind: 'ellipse', x: 10, y: 10 }],
  };
  first.onPartial(f.response(first, better));
  f.time.advance(100);
  f.engine.setPaused(true);
  assert.equal(first.signal.aborted, true);
  assert.equal(f.engine.activeCount, 0);
  first.resolve(f.response(first, drawing('a', 'stale')));
  await tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.engine.scopes.get('a').scope, better);
  f.engine.setPaused(false);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].scope, better);
  assert.equal(f.calls[1].pass, 2);
  f.engine.cancel();
  const second = f.calls[1];
  assert.equal(second.signal.aborted, true);
  assert.equal(f.engine.pendingCount, 0, 'Cancel clears runnable pending work');
  f.engine.setMainBusy(false);
  assert.equal(f.calls.length, 2, 'Cancel does not immediately relaunch a worker');
  f.engine.commitMain(scene(drawing('b')), { changedIds: ['b'] });
  assert.equal(f.calls.length, 3, 'A new authoritative speech commit can start fresh scoped work');
  f.engine.destroy();
});

test('refinement stops after bounded model passes and subsequent passes receive the actual refined snapshot', async () => {
  const f = fixture({ concurrency: 1, maxPasses: 2 });
  f.engine.commitMain(scene(drawing('a')));
  const one = f.calls[0],
    refined = {
      ...one.scope,
      primitives: [...one.scope.primitives, { id: 'curve-1', kind: 'path', d: 'M 0 0 L 20 10' }],
    };
  one.resolve(f.response(one, refined));
  await tick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].scope, refined);
  assert.equal(f.calls[1].base_version, one.base_version);
  const two = f.calls[1],
    final = {
      ...refined,
      primitives: [...refined.primitives, { id: 'curve-2', kind: 'path', d: 'M 1 1 L 30 20' }],
    };
  two.resolve(f.response(two, final));
  await tick();
  f.engine.commitMain(scene(final), { changedIds: [] });
  await tick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.engine.activeCount, 0);
  assert.equal(f.engine.snapshot().scopes[0].finished, true);
  assert.equal(f.time.pendingTimers, 0);
  f.engine.destroy();
});

test('done and no-change responses stop without decorative progress or repeated paid calls', async () => {
  for (const action of ['done', 'refine']) {
    const f = fixture({ concurrency: 1 });
    f.engine.commitMain(scene(drawing('a')));
    const call = f.calls[0];
    call.resolve(f.response(call, undefined, action));
    await tick();
    assert.equal(f.calls.length, 1);
    assert.equal(
      f.activities.some((a) => a.state === 'progress'),
      false,
    );
    assert.equal(f.engine.activeCount, 0);
    assert.equal(f.time.pendingTimers, 0);
    f.engine.destroy();
  }
});

test('request deadlines and cumulative active-time budgets stop streams and reject their late output', async () => {
  const f = fixture({ concurrency: 1, maxMs: 100, deadlineMs: 80 });
  f.engine.commitMain(scene(drawing('a')));
  const first = f.calls[0];
  f.time.advance(60);
  first.resolve(f.response(first, { ...first.scope, x: 3 }));
  await tick();
  assert.equal(f.calls.length, 2);
  const second = f.calls[1];
  f.time.advance(39);
  assert.equal(second.signal.aborted, false);
  f.time.advance(1);
  assert.equal(second.signal.aborted, true);
  assert.equal(f.engine.activeCount, 0);
  second.onPartial(f.response(second, { ...second.scope, x: 99 }));
  second.resolve(f.response(second, { ...second.scope, x: 99 }));
  await tick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.changes.length, 1);
  assert.equal(f.engine.snapshot().scopes[0].spentMs, 100);
  assert.ok(f.activities.some((a) => a.state === 'cancelled' && a.reason === 'budget'));
  f.engine.destroy();
  const one = fixture({ concurrency: 1, maxMs: 200, deadlineMs: 50 });
  one.engine.commitMain(scene(drawing('deadline')));
  one.time.advance(50);
  assert.equal(one.calls[0].signal.aborted, true);
  assert.equal(one.engine.activeCount, 0);
  assert.equal(one.calls.length, 1);
  assert.equal(one.engine.snapshot().scopes[0].spentMs, 50);
  one.engine.destroy();
});

test('a provider or patch error stops that scope without a retry storm or unhandled rejection', async () => {
  const f = fixture({ concurrency: 1 });
  f.engine.commitMain(scene(drawing('a')));
  f.calls[0].reject(Error('provider unavailable'));
  await tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.errors.length, 1);
  assert.equal(f.engine.activeCount, 0);
  assert.equal(f.time.pendingTimers, 0);
  f.engine.commitMain(scene(drawing('a')), { changedIds: [] });
  assert.equal(f.calls.length, 1);
  f.engine.destroy();
  const p = fixture({
    apply: () => {
      throw Error('invalid drawing');
    },
  });
  p.engine.commitMain(scene(drawing('a')));
  p.calls[0].onPartial(p.response(p.calls[0], { x: 1 }));
  assert.equal(p.calls[0].signal.aborted, true);
  assert.equal(p.errors.length, 1);
  p.engine.destroy();
});

test('activity callbacks can pause immediately without starting an already cancelled model call', () => {
  let engine;
  const calls = [];
  const time = fakeTime();
  engine = new RefinementEngine({
    ...time,
    run: (args) => {
      calls.push(args);
      return Promise.resolve({ action: 'done' });
    },
    apply: () => false,
    onActivity: (activity) => {
      if (activity.state === 'working') engine.setPaused(true);
    },
  });
  engine.commitMain(scene(drawing('a')));
  assert.equal(calls.length, 0);
  assert.equal(engine.activeCount, 0);
  assert.equal(time.pendingTimers, 0);
  engine.destroy();
});

test('rejected image candidates never commit and the next bounded repair receives the visual critique', async () => {
  const f = fixture({ concurrency: 1, maxPasses: 3, reviewedOnly: true });
  const original = drawing('a');
  f.engine.commitMain(scene(original));
  const first = f.calls[0];
  const candidate = { ...original, x: 70 };
  assert.equal(first.feedback, null);
  assert.equal(
    first.onPartial(f.response(first, candidate)),
    false,
    'Even an accidental early callback cannot reveal an unreviewed candidate',
  );
  for (const phase of ['capturing', 'repairing', 'reviewing'])
    assert.equal(first.onStage(phase), true);
  assert.equal(first.onPartial(f.response(first, candidate)), false);
  const critique = {
    verdict: 'repair',
    issues: [
      {
        area: 'label',
        problem: 'The label overlaps the connector.',
        fix: 'Move it below the path.',
      },
    ],
  };
  first.resolve({
    action: 'retry',
    scope_id: first.scope_id,
    base_version: first.base_version,
    feedback: critique,
    visual_review: { verdict: 'repair' },
  });
  await tick();
  assert.equal(f.changes.length, 0);
  assert.equal(f.engine.scopes.get('a').scope, original);
  assert.equal(f.calls.length, 2);
  const repair = f.calls[1];
  assert.equal(repair.scope, original);
  assert.deepEqual(repair.feedback, critique);
  assert.deepEqual(repair.context.visual_findings, critique);
  critique.issues[0].problem = 'mutated externally';
  assert.notEqual(f.engine.scopes.get('a').feedback.issues[0].problem, 'mutated externally');
  const accepted = { ...original, x: 20 };
  repair.onStage('capturing');
  repair.onStage('repairing');
  repair.onStage('reviewing');
  repair.resolve({
    ...f.response(repair, accepted),
    stop_after_accept: true,
    visual_review: { verdict: 'accept' },
  });
  await tick();
  assert.equal(f.changes.length, 1);
  assert.equal(f.engine.scopes.get('a').scope, accepted);
  assert.equal(f.engine.scopes.get('a').feedback, null);
  assert.equal(f.calls.length, 2, 'An approved final repair does not consume the third pass');
  assert.equal(f.engine.activeCount, 0);
  assert.deepEqual(
    f.activities
      .filter((a) => ['capturing', 'repairing', 'reviewing'].includes(a.state))
      .map((a) => a.state),
    ['capturing', 'repairing', 'reviewing', 'capturing', 'repairing', 'reviewing'],
  );
  assert.equal(
    f.activities.filter((a) => a.state === 'progress').length,
    1,
    'Only the accepted image produces visible progress',
  );
  f.engine.destroy();
});

test('a main correction or reset rejects stale visual findings as well as stale patches and phases', async () => {
  const f = fixture({ concurrency: 1, reviewedOnly: true, maxPasses: 3 });
  f.engine.commitMain(scene(drawing('a', 'three workers')));
  const old = f.calls[0];
  old.onStage('capturing');
  old.onStage('repairing');
  f.engine.setMainBusy(true);
  f.engine.commitMain(scene(drawing('a', 'two workers')), { changedIds: ['a'] });
  const eventCount = f.activities.length;
  assert.equal(old.onStage('reviewing'), false);
  old.resolve({
    action: 'retry',
    scope_id: 'a',
    base_version: old.base_version,
    feedback: { problem: 'Restore three workers.' },
    visual_review: { verdict: 'accept', needs_more: true },
  });
  await tick();
  assert.equal(f.activities.length, eventCount);
  assert.equal(f.engine.scopes.get('a').feedback, null);
  assert.equal(f.calls.length, 1);
  f.engine.setMainBusy(false);
  const current = f.calls[1];
  assert.equal(current.feedback, null);
  assert.equal(current.scope.description, 'two workers');
  f.engine.reset();
  f.engine.setMainBusy(true);
  f.engine.commitMain(scene(drawing('a', 'new discussion')));
  current.resolve({
    action: 'retry',
    scope_id: 'a',
    base_version: current.base_version,
    feedback: { problem: 'Old discussion findings.' },
    visual_review: { verdict: 'reject' },
  });
  await tick();
  assert.equal(f.engine.scopes.get('a').feedback, null);
  assert.equal(f.calls.length, 2);
  f.engine.setMainBusy(false);
  assert.equal(f.calls[2].scope.description, 'new discussion');
  assert.equal(f.calls[2].feedback, null);
  f.engine.destroy();
});

test('reviewed workers remain independent and accepted repairs can commit during new main drawing work', async () => {
  const f = fixture({ reviewedOnly: true, maxPasses: 3 });
  f.engine.commitMain(scene(drawing('a'), drawing('b')));
  const a = f.calls[0],
    b = f.calls[1];
  a.onStage('capturing');
  b.onStage('repairing');
  f.engine.setMainBusy(true);
  a.resolve({
    action: 'retry',
    scope_id: a.scope_id,
    base_version: a.base_version,
    feedback: { issue: 'Improve curve spacing.' },
    visual_review: { verdict: 'repair' },
  });
  await tick();
  assert.equal(f.calls.length, 2);
  assert.equal(b.signal.aborted, false);
  assert.equal(b.onStage('reviewing'), true);
  b.resolve({
    ...f.response(b, { ...b.scope, x: 30 }),
    stop_after_accept: true,
    visual_review: { verdict: 'accept' },
  });
  await tick();
  assert.equal(f.changes.length, 1);
  assert.equal(f.changes[0].scope_id, 'b');
  assert.equal(f.calls.length, 2);
  f.engine.setMainBusy(false);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[2].scope_id, 'a');
  assert.deepEqual(f.calls[2].feedback, { issue: 'Improve curve spacing.' });
  f.engine.destroy();
});

test('the whole capture-repair-review pipeline shares one cancellable deadline and cumulative budget', async () => {
  const f = fixture({
    concurrency: 1,
    reviewedOnly: true,
    maxPasses: 3,
    maxMs: 90000,
    deadlineMs: 60000,
  });
  f.engine.commitMain(scene(drawing('a')));
  const first = f.calls[0];
  first.onStage('capturing');
  f.time.advance(1000);
  first.onStage('repairing');
  f.time.advance(40000);
  first.onStage('reviewing');
  f.time.advance(19000);
  assert.equal(first.signal.aborted, true);
  assert.equal(f.engine.activeCount, 0);
  assert.equal(first.onStage('reviewing'), false);
  first.resolve({
    ...f.response(first, { ...first.scope, x: 90 }),
    stop_after_accept: true,
    visual_review: { verdict: 'accept' },
  });
  await tick();
  assert.equal(f.changes.length, 0);
  assert.equal(f.calls.length, 1);
  assert.equal(f.engine.snapshot().scopes[0].spentMs, 60000);
  f.engine.destroy();
  const g = fixture({
    concurrency: 1,
    reviewedOnly: true,
    maxPasses: 3,
    maxMs: 90000,
    deadlineMs: 60000,
  });
  g.engine.commitMain(scene(drawing('b')));
  const attempt = g.calls[0];
  attempt.onStage('repairing');
  g.time.advance(50000);
  attempt.resolve({
    action: 'retry',
    scope_id: attempt.scope_id,
    base_version: attempt.base_version,
    feedback: { issue: 'Not yet clear.' },
    visual_review: { verdict: 'repair' },
  });
  await tick();
  const retry = g.calls[1];
  retry.onStage('reviewing');
  g.time.advance(40000);
  assert.equal(retry.signal.aborted, true);
  assert.equal(g.engine.snapshot().scopes[0].spentMs, 90000);
  assert.equal(g.calls.length, 2);
  g.engine.destroy();
});

test('quality feedback and quality budgets stay bounded, and wrong revision verdicts cannot restart a scope', async () => {
  const f = fixture({ concurrency: 1, reviewedOnly: true });
  f.engine.commitMain(scene(drawing('a')));
  const first = f.calls[0];
  const huge = {
    issues: Array.from({ length: 30 }, () => ({
      problem: '"\\'.repeat(3000),
      fix: 'x'.repeat(10000),
    })),
  };
  first.resolve({
    action: 'retry',
    scope_id: first.scope_id,
    base_version: first.base_version,
    feedback: huge,
    visual_review: { verdict: 'repair' },
  });
  await tick();
  assert.ok(JSON.stringify(f.calls[1].feedback).length <= 8000);
  assert.equal(f.engine.scopes.get('a').scope.description, 'a');
  f.engine.destroy();
  const g = fixture({ concurrency: 1, reviewedOnly: true });
  g.engine.commitMain(scene(drawing('b')));
  const call = g.calls[0];
  call.resolve({
    action: 'retry',
    scope_id: call.scope_id,
    base_version: call.base_version + 1,
    feedback: { issue: 'Wrong revision.' },
    visual_review: { verdict: 'repair' },
  });
  await tick();
  assert.equal(g.calls.length, 1);
  assert.equal(g.engine.scopes.get('b').feedback, null);
  assert.equal(g.changes.length, 0);
  g.engine.destroy();
  const caps = fixture({ maxMs: 1000000, deadlineMs: 1000000 });
  assert.equal(caps.engine.maxMs, 180000);
  assert.equal(caps.engine.deadlineMs, 120000);
  caps.engine.destroy();
});

test('a real quality stage automatically disables the legacy partial-stream commit path', async () => {
  const f = fixture({ concurrency: 1 });
  f.engine.commitMain(scene(drawing('a')));
  const call = f.calls[0];
  assert.equal(call.onStage('unknown phase'), false);
  assert.equal(call.onStage('capturing'), true);
  assert.equal(call.onPartial(f.response(call, { ...call.scope, x: 80 })), false);
  assert.equal(f.changes.length, 0);
  call.onStage('reviewing');
  call.resolve({
    action: 'done',
    scope_id: call.scope_id,
    base_version: call.base_version,
    visual_review: { verdict: 'accept' },
  });
  await tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.changes.length, 0);
  f.engine.destroy();
});

test('reviewed final patches and done verdicts require explicit independent visual acceptance', async () => {
  for (const action of ['refine', 'done'])
    for (const verdict of [undefined, 'repair', 'reject']) {
      const f = fixture({ concurrency: 1, reviewedOnly: true, maxPasses: 3 });
      f.engine.commitMain(scene(drawing('a')));
      const call = f.calls[0];
      call.onStage('reviewing');
      call.resolve({
        ...f.response(call, { ...call.scope, x: 300 }, action),
        ...(verdict ? { visual_review: { verdict } } : {}),
      });
      await tick();
      assert.equal(
        f.changes.length,
        0,
        action + ' with ' + verdict + ' is not an approved drawing',
      );
      assert.equal(f.engine.scopes.get('a').scope.x, 0);
      assert.equal(f.engine.scopes.get('a').feedback, null);
      assert.equal(f.calls.length, 1);
      assert.equal(f.errors.length, 1);
      f.engine.destroy();
    }
  const f = fixture({ concurrency: 1, reviewedOnly: true });
  f.engine.commitMain(scene(drawing('b')));
  const call = f.calls[0];
  call.resolve({
    action: 'retry',
    scope_id: call.scope_id,
    base_version: call.base_version,
    feedback: { issue: 'Ungated critique.' },
  });
  await tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.changes.length, 0);
  assert.equal(f.engine.scopes.get('b').feedback, null);
  f.engine.destroy();
});

test('an accepted unchanged drawing may retry only when the visual critic explicitly requests more work', async () => {
  const f = fixture({ concurrency: 1, reviewedOnly: true, maxPasses: 3 });
  const original = drawing('a');
  f.engine.commitMain(scene(original));
  const call = f.calls[0];
  const critique = {
    verdict: 'accept',
    needs_more: true,
    summary: 'Keep the current picture, but the label spacing can still improve.',
    findings: ['Separate the label and path.'],
  };
  call.resolve({
    action: 'retry',
    scope_id: call.scope_id,
    base_version: call.base_version,
    visual_review: critique,
  });
  await tick();
  assert.equal(f.changes.length, 0);
  assert.equal(f.engine.scopes.get('a').scope, original);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[1].feedback, critique);
  assert.equal(f.calls[1].scope, original);
  f.engine.destroy();
  for (const needs_more of [false, undefined]) {
    const g = fixture({ concurrency: 1, reviewedOnly: true });
    g.engine.commitMain(scene(drawing('b')));
    const done = g.calls[0];
    done.resolve({
      action: 'retry',
      scope_id: done.scope_id,
      base_version: done.base_version,
      visual_review: { verdict: 'accept', ...(needs_more === undefined ? {} : { needs_more }) },
    });
    await tick();
    assert.equal(g.changes.length, 0);
    assert.equal(g.calls.length, 1);
    assert.equal(g.engine.scopes.get('b').feedback, null);
    assert.equal(g.errors.length, 1);
    g.engine.destroy();
  }
});

test('memory promotion happens after the accepted commit and cannot promote stale or refused patches', async () => {
  const promoted = [];
  const f = fixture({
    concurrency: 1,
    reviewedOnly: true,
    onAccepted(scope, version) {
      assert.equal(f.engine.scopes.get(scope.id).scope.x, scope.x);
      promoted.push({ scope, version });
    },
  });
  const original = drawing('a');
  f.engine.commitMain(scene(original), { changedIds: ['a'] });
  const first = f.calls[0];
  first.resolve({
    ...f.response(first, { ...original, x: 45 }),
    stop_after_accept: true,
    visual_review: { verdict: 'accept', needs_more: false },
  });
  await tick();
  assert.equal(promoted.length, 1);
  assert.equal(promoted[0].scope.x, 45);
  assert.notEqual(
    promoted[0].scope,
    f.engine.scopes.get('a').scope,
    'Cache receives its own accepted snapshot',
  );
  f.engine.commitMain(scene({ ...original, description: 'Corrected' }), { changedIds: ['a'] });
  const corrected = f.calls.at(-1);
  f.engine.reset();
  corrected.resolve({
    ...f.response(corrected),
    visual_review: { verdict: 'accept', needs_more: false },
  });
  await tick();
  assert.equal(promoted.length, 1);
  f.engine.commitMain(scene(original), { changedIds: ['a'] });
  const refused = f.calls.at(-1);
  refused.resolve({
    ...f.response(refused),
    visual_review: { verdict: 'accept', needs_more: false },
  });
  await tick();
  assert.equal(promoted.length, 1, 'An explicit false from apply is not an accepted cache entry');
  f.engine.destroy();

  const accepted = [];
  const g = fixture({ reviewedOnly: true, onAccepted: (scope) => accepted.push(scope) });
  g.engine.commitMain(scene(original), { changedIds: ['a'] });
  const done = g.calls[0];
  done.resolve({
    ...g.response(done, null, 'done'),
    visual_review: { verdict: 'accept', needs_more: false },
  });
  await tick();
  assert.equal(accepted.length, 1, 'A reviewed no-change drawing is reusable too');
  g.engine.destroy();
});
