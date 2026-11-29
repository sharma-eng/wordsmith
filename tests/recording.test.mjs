import test from 'node:test';
import assert from 'node:assert/strict';
import { recordingMime, recordingClock, recordingFilename } from '../client/session-recorder.mjs';

test('recording codec negotiation keeps audio, file extension and unsupported browser states honest', () => {
  const safari = { isTypeSupported: (type) => type === 'video/mp4' };
  assert.equal(recordingMime(true, safari), 'video/mp4');
  const chrome = { isTypeSupported: (type) => type.startsWith('video/webm;codecs=vp8') };
  assert.equal(recordingMime(true, chrome), 'video/webm;codecs=vp8,opus');
  assert.equal(recordingMime(false, chrome), 'video/webm;codecs=vp8');
  assert.equal(recordingMime(true, { isTypeSupported: () => false }), '');
  assert.equal(
    recordingFilename({ created: 0, mime: 'video/mp4' }),
    'wordsmith-1970-01-01-00-00-00.mp4',
  );
  assert.ok(recordingFilename({ created: 0, mime: 'video/webm' }, '-8x').endsWith('-8x.webm'));
  assert.equal(recordingClock(61000), '01:01');
  assert.equal(recordingClock(-4), '00:00');
});
