import test from 'node:test';
import assert from 'node:assert/strict';
import { createUiStore } from '../client/ui/store.ts';

test('React receives stable immutable snapshots and one notification for a semantic update', () => {
  const ui = createUiStore();
  const initial = ui.getSnapshot();
  let notifications = 0;
  const unsubscribe = ui.subscribe(() => notifications++);
  ui.update({ transcript: '' });
  assert.equal(ui.getSnapshot(), initial);
  assert.equal(notifications, 0);
  const result = ui.batch(() => {
    ui.update({ transcript: 'Draw a sailboat.' });
    ui.update({ renderStatus: 'MODEL UPDATE QUEUED' });
    ui.batch(() => ui.update({ isThinking: true }));
    assert.equal(notifications, 0);
    return 'committed';
  });
  assert.equal(result, 'committed');
  assert.equal(notifications, 1);
  assert.equal(initial.transcript, '');
  assert.equal(ui.getSnapshot().transcript, 'Draw a sailboat.');
  assert.equal(ui.getSnapshot().isThinking, true);
  unsubscribe();
  ui.update({ isThinking: false });
  assert.equal(notifications, 1);
});

test('a failed view transaction still publishes its final snapshot and releases the batch', () => {
  const ui = createUiStore();
  let notifications = 0;
  ui.subscribe(() => notifications++);
  assert.throws(
    () =>
      ui.batch(() => {
        ui.update({ modelStatus: 'error' });
        throw Error('Interrupted update');
      }),
    /Interrupted/,
  );
  assert.equal(notifications, 1);
  ui.update({ modelStatus: 'connected' });
  assert.equal(notifications, 2);
});
