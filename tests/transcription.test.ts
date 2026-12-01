import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTranscriptionSession,
  normalizeTranscriptionConfig,
  TRANSCRIPTION_CONTEXT_LIMIT,
} from '../shared/transcription.ts';
import { MicrophoneBroker } from '../client/microphone.ts';
import type { MicrophoneLease } from '../client/microphone.ts';
import { TranscriptLedger } from '../client/transcript-ledger.ts';
import { RealtimeTranscription } from '../client/realtime-transcription.ts';
import type { TranscriptionState } from '../client/realtime-transcription.ts';
import type { TranscriptSnapshot } from '../client/transcript-ledger.ts';

const wait = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, milliseconds = 1000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > milliseconds)
      throw Error('Expected speech test state did not arrive.');
    await wait(2);
  }
}

class TrackFixture extends EventTarget {
  enabled = true;
  readyState: MediaStreamTrackState = 'live';
  stops = 0;
  readonly clones: TrackFixture[] = [];
  clone() {
    const track = new TrackFixture();
    this.clones.push(track);
    return track;
  }
  stop() {
    this.stops++;
    this.readyState = 'ended';
  }
}
class StreamFixture {
  readonly tracks: TrackFixture[];
  constructor(tracks: TrackFixture[]) {
    this.tracks = tracks;
  }
  getAudioTracks() {
    return this.tracks;
  }
  getTracks() {
    return this.tracks;
  }
}
const streamType = (stream: StreamFixture) => stream as unknown as MediaStream;
class ChannelFixture extends EventTarget {
  readyState: RTCDataChannelState = 'connecting';
  readonly sent: Record<string, unknown>[] = [];
  send(value: string) {
    this.sent.push(JSON.parse(value) as Record<string, unknown>);
  }
  message(value: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) }));
  }
  open() {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
  close() {
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  }
}
class PeerFixture extends EventTarget {
  readonly channel = new ChannelFixture();
  connectionState: RTCPeerConnectionState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  readonly tracks: MediaStreamTrack[] = [];
  autoOpen = true;
  addTrack(track: MediaStreamTrack) {
    this.tracks.push(track);
  }
  createDataChannel(label: string) {
    assert.equal(label, 'oai-events');
    return this.channel;
  }
  async createOffer() {
    return { type: 'offer', sdp: 'v=0\r\nfixture-offer' } as const;
  }
  async setLocalDescription(offer: RTCSessionDescriptionInit) {
    this.localDescription = offer;
  }
  async setRemoteDescription(answer: RTCSessionDescriptionInit) {
    this.remoteDescription = answer;
    this.connectionState = 'connected';
    if (this.autoOpen) this.channel.open();
  }
  fail() {
    this.connectionState = 'failed';
    this.dispatchEvent(new Event('connectionstatechange'));
  }
  close() {
    this.connectionState = 'closed';
    this.dispatchEvent(new Event('connectionstatechange'));
  }
}

function speechFixture({ autoOpen = true, analyser = false } = {}) {
  const peers: PeerFixture[] = [],
    leases: { track: TrackFixture; released: number }[] = [];
  const states: TranscriptionState[] = [],
    snapshots: TranscriptSnapshot[] = [];
  let now = 0,
    amplitude = 0,
    requests = 0;
  const source = { connect() {}, disconnect() {} };
  const audio = {
    fftSize: 1024,
    getFloatTimeDomainData(samples: Float32Array) {
      samples.fill(amplitude);
    },
  };
  const context = {
    async resume() {},
    async close() {},
    createMediaStreamSource() {
      return source;
    },
    createAnalyser() {
      return audio;
    },
  };
  const client = new RealtimeTranscription({
    async acquireMicrophone() {
      const lease = { track: new TrackFixture(), released: 0 };
      leases.push(lease);
      return {
        stream: streamType(new StreamFixture([lease.track])),
        release() {
          lease.released++;
          lease.track.stop();
        },
      };
    },
    async fetchSession(config) {
      assert.equal(config.signal.aborted, false);
      return {
        value: 'ephemeral-fixture-not-a-provider-key',
        expiresAt: Math.floor(Date.now() / 1000) + 60,
      };
    },
    request: async (url, options) => {
      requests++;
      assert.equal(url, 'https://api.openai.com/v1/realtime/calls');
      assert.equal(new Headers(options?.headers).get('Content-Type'), 'application/sdp');
      assert.equal(options?.body, 'v=0\r\nfixture-offer');
      return new Response('v=0\r\nfixture-answer');
    },
    createPeerConnection() {
      const peer = new PeerFixture();
      peer.autoOpen = autoOpen;
      peers.push(peer);
      return peer as unknown as RTCPeerConnection;
    },
    createAudioContext: () => (analyser ? (context as unknown as AudioContext) : null),
    now: () => now,
    onState: (state) => states.push(state),
    onTranscript: (snapshot) => snapshots.push(snapshot),
    pollingMilliseconds: 5,
    drainTimeoutMilliseconds: 30,
    reconnectDelayMilliseconds: 5,
    connectionTimeoutMilliseconds: 300,
  });
  return {
    client,
    peers,
    leases,
    states,
    snapshots,
    setNow(value: number) {
      now = value;
    },
    setAmplitude(value: number) {
      amplitude = value;
    },
    get requests() {
      return requests;
    },
  };
}

test('transcription settings bound the glossary, omit automatic language hints and reject malformed terms', () => {
  const config = normalizeTranscriptionConfig({
    glossary: 'PostgreSQL, Redis\n Kubernetes ,redis',
    context: 4,
  });
  assert.equal(config.language, 'en');
  assert.deepEqual(config.glossary, ['PostgreSQL', 'Redis', 'Kubernetes']);
  assert.equal(config.context, '');
  assert.equal(normalizeTranscriptionConfig({ language: 'auto' }).language, '');
  const session = createTranscriptionSession(
    normalizeTranscriptionConfig({ language: '', glossary: ['C++'] }),
  );
  assert.equal(session.type, 'transcription');
  assert.equal(session.audio.input.turn_detection, null);
  assert.ok(!('languages' in session.audio.input.transcription));
  assert.deepEqual(session.audio.input.transcription.keywords, ['C++']);
  assert.equal(
    normalizeTranscriptionConfig({ context: 'x'.repeat(3000) }).context.length,
    TRANSCRIPTION_CONTEXT_LIMIT,
  );
  for (const glossary of [
    ['Map<T>'],
    ['first\nsecond'],
    ['x'.repeat(97)],
    Array.from({ length: 65 }, (_, i) => `term ${i}`),
  ])
    assert.throws(() => normalizeTranscriptionConfig({ glossary }));
});

test('microphone leases share one capture, mute every clone, and stop the physical input only after final release', async () => {
  let captures = 0;
  const physical = new TrackFixture(),
    source = streamType(new StreamFixture([physical]));
  const broker = new MicrophoneBroker({
    async getUserMedia(constraints) {
      captures++;
      assert.equal(constraints.video, false);
      return source;
    },
    createStream: (tracks) => streamType(new StreamFixture(tracks as unknown as TrackFixture[])),
  });
  const [recognition, recording] = await Promise.all([broker.acquire(), broker.acquire()]);
  assert.equal(captures, 1);
  assert.notEqual(recognition.stream.getAudioTracks()[0], recording.stream.getAudioTracks()[0]);
  broker.setMuted(true);
  assert.ok(physical.clones.every((track) => !track.enabled));
  broker.setMuted(false);
  assert.ok(physical.clones.every((track) => track.enabled));
  recognition.release();
  assert.equal(physical.readyState, 'live');
  assert.equal(recording.stream.getAudioTracks()[0].readyState, 'live');
  recognition.release();
  recording.release();
  assert.equal(physical.stops, 1);
  broker.dispose();
});

test('disposed microphone capture releases a late permission result, and a failed request can retry', async () => {
  let deliver: ((stream: MediaStream) => void) | undefined;
  const physical = new TrackFixture();
  const broker = new MicrophoneBroker({
    getUserMedia: () =>
      new Promise((resolve) => {
        deliver = resolve;
      }),
  });
  const pending = broker.acquire();
  await until(() => !!deliver);
  broker.dispose();
  deliver?.(streamType(new StreamFixture([physical])));
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(physical.stops, 1);
  let attempts = 0;
  const retry = new MicrophoneBroker({
    async getUserMedia() {
      if (++attempts === 1) throw new DOMException('Denied', 'NotAllowedError');
      return streamType(new StreamFixture([new TrackFixture()]));
    },
    createStream: (tracks) => streamType(new StreamFixture(tracks as unknown as TrackFixture[])),
  });
  await assert.rejects(retry.acquire(), { name: 'NotAllowedError' });
  const lease = await retry.acquire();
  assert.equal(attempts, 2);
  lease.release();
  retry.dispose();
});

test('ledger reconciles complete-before-ack, out-of-order finals and revised final wording without duplicates', () => {
  const ledger = new TranscriptLedger();
  ledger.handle(
    {
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'b',
      transcript: 'Then add the queue.',
    },
    0,
  );
  assert.equal(ledger.snapshot(0).committed, '');
  ledger.handle({ type: 'input_audio_buffer.committed', item_id: 'a', previous_item_id: null }, 1);
  ledger.handle({ type: 'input_audio_buffer.committed', item_id: 'b', previous_item_id: 'a' }, 2);
  assert.equal(
    ledger.snapshot(2).committed,
    '',
    'A later final cannot jump an unfinished earlier item',
  );
  ledger.handle(
    {
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'a',
      transcript: 'Use Redis.',
    },
    3,
  );
  assert.equal(ledger.snapshot(3).committed, 'Use Redis. Then add the queue.');
  ledger.handle(
    {
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'a',
      transcript: 'Use PostgreSQL.',
    },
    4,
  );
  assert.equal(ledger.snapshot(4).committed, 'Use PostgreSQL. Then add the queue.');
  ledger.handle(
    {
      type: 'conversation.item.input_audio_transcription.delta',
      item_id: 'a',
      delta: 'late duplicate',
    },
    5,
  );
  assert.equal(ledger.snapshot(5).committed, 'Use PostgreSQL. Then add the queue.');
});

test('provisional stability holds back uncertain tail words without inventing confidence or delaying display', () => {
  const ledger = new TranscriptLedger();
  ledger.handle(
    {
      type: 'conversation.item.input_audio_transcription.delta',
      item_id: 'a',
      delta: 'Put Redis in front of Post',
    },
    0,
  );
  assert.deepEqual(ledger.snapshot(100), {
    committed: '',
    interim: 'Put Redis in front of Post',
    stable: 'Put Redis in front',
  });
  ledger.handle(
    { type: 'conversation.item.input_audio_transcription.delta', item_id: 'a', delta: 'greSQL' },
    150,
  );
  assert.equal(ledger.snapshot(300).interim, 'Put Redis in front of PostgreSQL');
  assert.equal(ledger.snapshot(700).stable, 'Put Redis in front of PostgreSQL');
  ledger.discardProvisional();
  assert.deepEqual(ledger.snapshot(800), { committed: '', interim: '', stable: '' });
});

test('recognition reports readiness only after SDP and channel open, then retains legitimate premute finals', async (t) => {
  const f = speechFixture({ autoOpen: false });
  t.after(() => f.client.dispose());
  const starting = f.client.start(normalizeTranscriptionConfig({ glossary: ['Redis'] }));
  await until(() => !!f.peers[0]?.remoteDescription);
  assert.equal(f.states.at(-1)?.status, 'connecting');
  assert.equal(f.leases[0].track.enabled, false);
  f.peers[0].channel.open();
  await starting;
  assert.equal(f.states.at(-1)?.status, 'listening');
  f.setNow(200);
  const channel = f.peers[0].channel;
  channel.message({
    type: 'conversation.item.input_audio_transcription.delta',
    item_id: 'a',
    delta: 'Use read is cache',
  });
  f.client.setMuted(true);
  assert.equal(f.leases[0].track.enabled, false);
  assert.equal(channel.sent.at(-1)?.type, 'input_audio_buffer.commit');
  channel.message({ type: 'input_audio_buffer.committed', item_id: 'a', previous_item_id: null });
  channel.message({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'a',
    transcript: 'Use Redis cache.',
  });
  channel.message({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'unheard',
    transcript: 'Words spoken after mute',
  });
  assert.equal(f.snapshots.at(-1)?.committed, 'Use Redis cache.');
  f.client.setMuted(false);
  assert.equal(f.leases[0].track.enabled, true);
  await f.client.stop({ drain: false });
  assert.equal(f.leases[0].released, 1);
  assert.equal(f.states.at(-1)?.status, 'idle');
});

test('VAD finalizes speech without throwing away quiet audio and buffers final-before-ack during mute', async (t) => {
  const f = speechFixture({ analyser: true });
  t.after(() => f.client.dispose());
  await f.client.start(normalizeTranscriptionConfig({}));
  const channel = f.peers[0].channel;
  f.setAmplitude(0.03);
  f.setNow(200);
  await wait(12);
  f.client.setMuted(true);
  assert.equal(
    channel.sent.filter((event) => event.type === 'input_audio_buffer.commit').length,
    1,
  );
  channel.message({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'delayed',
    transcript: 'Preserved before mute.',
  });
  assert.equal(f.snapshots.at(-1)?.committed, '');
  channel.message({
    type: 'input_audio_buffer.committed',
    item_id: 'delayed',
    previous_item_id: null,
  });
  assert.equal(f.snapshots.at(-1)?.committed, 'Preserved before mute.');
  f.client.setMuted(false);
  f.setAmplitude(0);
  f.setNow(500);
  channel.message({
    type: 'conversation.item.input_audio_transcription.delta',
    item_id: 'quiet',
    delta: 'A quiet but useful thought',
  });
  f.setNow(1200);
  await until(() => channel.sent.length === 2);
  assert.equal(f.leases[0].track.enabled, true, 'VAD controls commits, never audio gating');
  channel.message({ type: 'error', error: { code: 'input_audio_buffer_commit_empty' } });
  assert.notEqual(f.states.at(-1)?.status, 'error');
  await f.client.stop({ drain: false });
});

test('stop cancels credential work and releases a permission result that arrives afterwards', async () => {
  let provideLease: ((lease: MicrophoneLease) => void) | undefined,
    releases = 0,
    credentials = 0;
  const states: TranscriptionState[] = [];
  const client = new RealtimeTranscription({
    acquireMicrophone: () =>
      new Promise((resolve) => {
        provideLease = resolve;
      }),
    async fetchSession() {
      credentials++;
      return { value: 'fixture', expiresAt: 0 };
    },
    createPeerConnection: () => new PeerFixture() as unknown as RTCPeerConnection,
    createAudioContext: () => null,
    onState: (state) => states.push(state),
    onTranscript() {},
  });
  const starting = client.start(normalizeTranscriptionConfig({}));
  await client.stop({ drain: false });
  provideLease?.({
    stream: streamType(new StreamFixture([new TrackFixture()])),
    release() {
      releases++;
    },
  });
  await starting;
  await wait();
  assert.equal(releases, 1);
  assert.equal(credentials, 0);
  assert.equal(states.at(-1)?.status, 'idle');
  client.dispose();
});

test('ordinary stop drains only the premute item and ignores all callbacks after idle', async (t) => {
  const f = speechFixture();
  t.after(() => f.client.dispose());
  await f.client.start(normalizeTranscriptionConfig({}));
  f.setNow(200);
  const channel = f.peers[0].channel;
  channel.message({
    type: 'conversation.item.input_audio_transcription.delta',
    item_id: 'a',
    delta: 'The last useful thought',
  });
  const stopping = f.client.stop();
  assert.equal(f.leases[0].track.enabled, false);
  channel.message({ type: 'input_audio_buffer.committed', item_id: 'a', previous_item_id: null });
  channel.message({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'a',
    transcript: 'The last useful thought.',
  });
  await stopping;
  const count = f.snapshots.length;
  channel.message({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'a',
    transcript: 'Late wrong replacement.',
  });
  assert.equal(f.snapshots.length, count);
  assert.equal(f.snapshots.at(-1)?.committed, 'The last useful thought.');
  assert.equal(f.states.at(-1)?.status, 'idle');
});

test('stopping during credential creation aborts the request and never starts an SDP exchange', async () => {
  let provideCredential: ((credential: { value: string; expiresAt: number }) => void) | undefined;
  let credentialSignal: AbortSignal | undefined;
  let releases = 0;
  let sdpRequests = 0;
  const client = new RealtimeTranscription({
    async acquireMicrophone() {
      return {
        stream: streamType(new StreamFixture([new TrackFixture()])),
        release() {
          releases++;
        },
      };
    },
    fetchSession({ signal }) {
      credentialSignal = signal;
      return new Promise((resolve) => {
        provideCredential = resolve;
      });
    },
    async request() {
      sdpRequests++;
      return new Response('v=0');
    },
    createPeerConnection: () => new PeerFixture() as unknown as RTCPeerConnection,
    createAudioContext: () => null,
    onTranscript() {},
    onState() {},
  });
  const starting = client.start(normalizeTranscriptionConfig({}));
  await until(() => !!provideCredential);
  await client.stop({ drain: false });
  assert.equal(credentialSignal?.aborted, true);
  provideCredential?.({
    value: 'fixture-late-credential',
    expiresAt: Math.floor(Date.now() / 1000) + 60,
  });
  await starting;
  assert.equal(sdpRequests, 0);
  assert.equal(releases, 1);
  client.dispose();
});

test('a transport reconnect preserves finalized text, marks the gap and ignores the old transport', async (t) => {
  const f = speechFixture();
  t.after(() => f.client.dispose());
  await f.client.start(normalizeTranscriptionConfig({}));
  const first = f.peers[0].channel;
  first.message({ type: 'input_audio_buffer.committed', item_id: 'a', previous_item_id: null });
  first.message({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'a',
    transcript: 'Keep the original thought.',
  });
  f.peers[0].fail();
  await until(() => f.peers.length === 2 && f.states.at(-1)?.status === 'listening');
  assert.ok(f.states.some((state) => state.status === 'connecting' && state.gap));
  first.message({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'a',
    transcript: 'Stale replacement.',
  });
  const second = f.peers[1].channel;
  second.message({ type: 'input_audio_buffer.committed', item_id: 'b', previous_item_id: null });
  second.message({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'b',
    transcript: 'Continue after reconnecting.',
  });
  assert.equal(
    f.snapshots.at(-1)?.committed,
    'Keep the original thought. Continue after reconnecting.',
  );
  assert.equal(f.requests, 2);
  await f.client.stop({ drain: false });
  assert.ok(f.leases.every((lease) => lease.released === 1));
});

test('reconnect attempts are bounded and a user stop cancels scheduled reconnection', async (t) => {
  const f = speechFixture();
  t.after(() => f.client.dispose());
  await f.client.start(normalizeTranscriptionConfig({}));
  f.peers[0].fail();
  await until(() => f.peers.length === 2 && f.states.at(-1)?.status === 'listening');
  f.peers[1].fail();
  await until(() => f.peers.length === 3 && f.states.at(-1)?.status === 'listening');
  f.peers[2].fail();
  await until(() => f.states.at(-1)?.status === 'error');
  await wait(25);
  assert.equal(f.peers.length, 3);
  const stopped = speechFixture();
  t.after(() => stopped.client.dispose());
  await stopped.client.start(normalizeTranscriptionConfig({}));
  stopped.peers[0].fail();
  await stopped.client.stop({ drain: false });
  await wait(25);
  assert.equal(stopped.peers.length, 1);
});

test('muting during a reconnect cancels the attempt and unmuting resumes without losing finals', async (t) => {
  const f = speechFixture();
  t.after(() => f.client.dispose());
  await f.client.start(normalizeTranscriptionConfig({}));
  f.peers[0].channel.message({
    type: 'input_audio_buffer.committed',
    item_id: 'a',
    previous_item_id: null,
  });
  f.peers[0].channel.message({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'a',
    transcript: 'Keep the completed thought.',
  });
  f.peers[0].fail();
  f.client.setMuted(true);
  await wait(25);
  assert.equal(f.peers.length, 1);
  assert.equal(f.states.at(-1)?.status, 'muted');
  f.client.setMuted(false);
  await until(() => f.peers.length === 2 && f.states.at(-1)?.status === 'listening');
  assert.equal(f.snapshots.at(-1)?.committed, 'Keep the completed thought.');
  await f.client.stop({ drain: false });
});

test('quiet speech with no provisional deltas gets an eight-second commit probe, and silence probes cannot spin', async (t) => {
  const f = speechFixture({ analyser: true });
  t.after(() => f.client.dispose());
  await f.client.start(normalizeTranscriptionConfig({}));
  const channel = f.peers[0].channel;
  f.setAmplitude(0.001); // Below the energy threshold, but still transported.
  f.setNow(7999);
  await wait(15);
  assert.equal(channel.sent.length, 0);
  assert.equal(f.leases[0].track.enabled, true);
  f.setNow(8000);
  await until(() => channel.sent.length === 1);
  channel.message({
    type: 'input_audio_buffer.committed',
    item_id: 'quiet',
    previous_item_id: null,
  });
  channel.message({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'quiet',
    transcript: 'These quiet words still matter.',
  });
  assert.equal(f.snapshots.at(-1)?.committed, 'These quiet words still matter.');
  f.setAmplitude(0);
  f.setNow(15999);
  await wait(15);
  assert.equal(channel.sent.length, 1);
  f.setNow(16000);
  await until(() => channel.sent.length === 2);
  channel.message({ type: 'error', error: { code: 'input_audio_buffer_commit_empty' } });
  await wait(20);
  assert.equal(channel.sent.length, 2, 'An empty-buffer error does not retry immediately');
  assert.notEqual(f.states.at(-1)?.status, 'error');
  f.setNow(23999);
  await wait(15);
  assert.equal(channel.sent.length, 2);
  f.setNow(24000);
  await until(() => channel.sent.length === 3);
  channel.message({ type: 'error', error: { code: 'input_audio_buffer_commit_empty' } });
  await f.client.stop({ drain: false });
});

test('mute flushes a quiet uncommitted buffer without deltas, then stops all periodic probes while muted', async (t) => {
  const f = speechFixture({ analyser: true });
  t.after(() => f.client.dispose());
  await f.client.start(normalizeTranscriptionConfig({}));
  const channel = f.peers[0].channel;
  f.setAmplitude(0.001);
  f.setNow(200);
  await wait(10);
  f.client.setMuted(true);
  assert.equal(channel.sent.length, 1);
  assert.equal(channel.sent[0].type, 'input_audio_buffer.commit');
  assert.equal(f.leases[0].track.enabled, false);
  channel.message({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'quiet-before-mute',
    transcript: 'A final quiet word.',
  });
  channel.message({
    type: 'input_audio_buffer.committed',
    item_id: 'quiet-before-mute',
    previous_item_id: null,
  });
  assert.equal(f.snapshots.at(-1)?.committed, 'A final quiet word.');
  f.setNow(30000);
  await wait(20);
  assert.equal(channel.sent.length, 1, 'Muted wall-clock time never causes another buffer probe');
  await f.client.stop();
  assert.equal(
    channel.sent.length,
    1,
    'Stopping an already-flushed muted buffer does not commit it twice',
  );
});

test('normal stop flushes quiet buffered audio after the minimum age but skips sub-150ms buffers', async (t) => {
  const short = speechFixture({ analyser: true });
  t.after(() => short.client.dispose());
  await short.client.start(normalizeTranscriptionConfig({}));
  short.setNow(149);
  await short.client.stop();
  assert.equal(short.peers[0].channel.sent.length, 0);

  const f = speechFixture({ analyser: true });
  t.after(() => f.client.dispose());
  await f.client.start(normalizeTranscriptionConfig({}));
  const channel = f.peers[0].channel;
  f.setAmplitude(0.001);
  f.setNow(200);
  const stopping = f.client.stop();
  assert.equal(channel.sent.length, 1);
  channel.message({
    type: 'input_audio_buffer.committed',
    item_id: 'quiet-stop',
    previous_item_id: null,
  });
  channel.message({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'quiet-stop',
    transcript: 'Quiet finalization works.',
  });
  await stopping;
  assert.equal(f.snapshots.at(-1)?.committed, 'Quiet finalization works.');
  assert.equal(f.states.at(-1)?.status, 'idle');
});
