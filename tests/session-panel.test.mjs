import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionStatus } from '../client/session-status.mjs';

function createSession(t) {
  let currentTime = 1000;
  const panel = new SessionStatus({ now: () => currentTime });
  t.after(() => panel.dispose());
  return {
    panel,
    advance: (milliseconds) => {
      currentTime += milliseconds;
    },
  };
}

test('session state distinguishes unsent, sent, queued, filtered and prepared-example words', (t) => {
  const { panel } = createSession(t);
  panel.transcript('Draw a boat.');
  assert.match(panel.snapshot().delivery, /Not sent/);
  panel.transcript('Draw a boat.', { connected: true });
  assert.match(panel.snapshot().delivery, /Queued/);
  panel.main('generating');
  panel.sent('Draw a boat.');
  assert.equal(panel.snapshot().delivery, 'Sent');
  assert.equal(panel.snapshot().lastSentTranscript, 'Draw a boat.');
  assert.equal(panel.snapshot().wordCount, 3);
  panel.main('drawing', { label: 'Boat' });
  panel.transcript('Draw a boat. Add a river.', { connected: true });
  panel.main('queued');
  assert.equal(panel.snapshot().painters[0].label, 'Drawing');
  assert.match(panel.snapshot().delivery, /Queued/);
  panel.filtered('Draw a boat. Add a river.');
  assert.equal(panel.snapshot().delivery, 'Filler skipped');
  panel.transcript('Prepared workflow', { sample: true });
  assert.equal(panel.snapshot().delivery, 'Example · not sent');
  panel.microphone(false, true);
  assert.equal(panel.snapshot().microphone, 'Muted');
  panel.microphone(false, false, true);
  assert.equal(panel.snapshot().microphone, 'Recording voice');
});

test('three real painter streams, review outcomes and pauses retain independent state', (t) => {
  const { panel, advance } = createSession(t);
  const snapshot = {
    scopes: [
      { id: 'boat', finished: false, workerId: 'refine-1' },
      { id: 'river', finished: false, workerId: 'refine-2' },
    ],
    paused: false,
    cancelled: false,
  };
  panel.main('generating');
  panel.background({ id: 'refine-1', scopeId: 'boat', label: 'Boat', state: 'working' }, snapshot);
  panel.background(
    { id: 'refine-1', scopeId: 'boat', label: 'Boat', state: 'reviewing', elapsedMs: 1000 },
    snapshot,
  );
  panel.background(
    { id: 'refine-2', scopeId: 'river', label: 'River', state: 'repairing' },
    snapshot,
  );
  assert.equal(panel.snapshot().activity, '3 working');
  assert.equal(panel.snapshot().painters[1].label, 'Checking');
  assert.equal(panel.snapshot().painters[2].detail, 'River');
  advance(4000);
  panel.background(
    { id: 'refine-2', state: 'cancelled', reason: 'paused', elapsedMs: 4000 },
    { ...snapshot, paused: true },
  );
  assert.equal(panel.snapshot().painters[2].label, 'Paused');
  assert.equal(panel.snapshot().painters[2].elapsedSeconds, 4);
  advance(4000);
  assert.equal(panel.snapshot().painters[2].elapsedSeconds, 4, 'Paused time does not keep growing');
  panel.review('refine-1', { verdict: 'accept', changed: true });
  panel.background({ id: 'refine-1', state: 'done' }, snapshot);
  assert.equal(panel.snapshot().painters[1].detail, 'Drawing refined and checked');
});

test('failures and finite refinement limits remain visible until reset', (t) => {
  const { panel } = createSession(t);
  panel.transcript('A lighthouse.', { connected: true });
  panel.sent('A lighthouse.');
  panel.main('generating');
  panel.main('error', { error: 'Connection interrupted' });
  assert.equal(panel.snapshot().activity, 'Needs attention');
  assert.equal(panel.snapshot().delivery, 'Needs attention');
  assert.equal(panel.snapshot().painters[0].isBusy, false);
  assert.equal(panel.snapshot().painters[0].detail, 'Connection interrupted');
  panel.background(
    { id: 'refine-1', scopeId: 'boat', state: 'done', retry: true },
    { scopes: [{ id: 'boat', finished: true }] },
  );
  assert.equal(panel.snapshot().painters[1].label, 'Limit reached');
  panel.reset();
  assert.equal(panel.snapshot().activity, 'Ready');
  assert.equal(panel.snapshot().lastSentTranscript, '');
  assert.equal(panel.snapshot().sentCount, 0);
  assert.equal(
    panel.snapshot().painters.every((painter) => !painter.isBusy),
    true,
  );
});
