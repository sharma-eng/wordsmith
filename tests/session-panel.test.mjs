import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionPanel } from '../client/session-panel.mjs';

function panelFixture(t) {
  const old = { document: globalThis.document, window: globalThis.window },
    elements = new Map();
  let clock = 1000;
  globalThis.document = {
    getElementById(id) {
      if (!elements.has(id))
        elements.set(id, {
          textContent: '',
          hidden: false,
          attrs: {},
          setAttribute(k, v) {
            this.attrs[k] = v;
          },
        });
      return elements.get(id);
    },
  };
  globalThis.window = {};
  t.after(() => Object.assign(globalThis, old));
  return {
    panel: new SessionPanel({ now: () => clock }),
    get: (id) => elements.get(id),
    advance: (ms) => {
      clock += ms;
    },
  };
}
test('the panel distinguishes unsent, sent, queued, filtered and prepared-example words', (t) => {
  const { panel, get } = panelFixture(t);
  panel.transcript('Draw a boat.');
  assert.match(get('transcript-delivery').textContent, /Not sent/);
  panel.transcript('Draw a boat.', { connected: true });
  assert.match(get('transcript-delivery').textContent, /Queued/);
  panel.main('generating');
  panel.sent('Draw a boat.');
  assert.equal(get('transcript-delivery').textContent, 'Sent');
  assert.equal(get('last-sent-transcript').textContent, 'Draw a boat.');
  panel.main('drawing', { label: 'Boat' });
  panel.transcript('Draw a boat. Add a river.', { connected: true });
  panel.main('queued');
  assert.equal(get('painter-main-state').textContent, 'Drawing');
  assert.equal(get('last-sent-transcript').textContent, 'Draw a boat.');
  assert.match(get('transcript-delivery').textContent, /Queued/);
  panel.filtered('Draw a boat. Add a river.');
  assert.equal(get('transcript-delivery').textContent, 'Filler skipped');
  panel.transcript('Prepared workflow', { sample: true });
  assert.equal(get('transcript-delivery').textContent, 'Example · not sent');
  panel.microphone(false, true);
  assert.equal(get('transcript-source').textContent, 'Muted');
});
test('three real activity streams, review results and pauses keep independent visible states', (t) => {
  const { panel, get, advance } = panelFixture(t),
    snapshot = {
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
  assert.equal(get('painters-active').textContent, '3 working');
  assert.equal(get('painter-refine-1-state').textContent, 'Checking');
  assert.equal(get('painter-refine-2-detail').textContent, 'River');
  advance(4000);
  panel.background(
    { id: 'refine-2', state: 'cancelled', reason: 'paused', elapsedMs: 4000 },
    { ...snapshot, paused: true },
  );
  assert.equal(get('painter-refine-2-state').textContent, 'Paused');
  assert.equal(get('painter-refine-2-time').textContent, '4s');
  panel.review('refine-1', { verdict: 'accept', changed: false });
  panel.background({ id: 'refine-1', state: 'done', scopeId: 'boat', elapsedMs: 4000 }, snapshot);
  assert.equal(get('painter-refine-1-detail').textContent, 'Drawing checked; kept as is');
  panel.main('error', { error: 'Connection interrupted' });
  assert.equal(get('painter-main-state').textContent, 'Needs attention');
  panel.reset();
  assert.equal(get('painters-active').textContent, 'Ready');
  assert.equal(get('last-sent-details').hidden, true);
  assert.equal(get('painter-main').attrs['aria-busy'], 'false');
});
