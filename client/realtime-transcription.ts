import {
  createTranscriptionSession,
  normalizeTranscriptionConfig,
  TRANSCRIPTION_MODEL,
} from '../shared/transcription.ts';
import type { TranscriptionConfig, TranscriptionCredential } from '../shared/transcription.ts';
import type { MicrophoneLease } from './microphone.ts';
import { TranscriptLedger } from './transcript-ledger.ts';
import type { TranscriptSnapshot } from './transcript-ledger.ts';
import { createTranscriptionSocket } from './transcription-socket.ts';
import type { TranscriptionChannel, TranscriptionSocketOptions } from './transcription-socket.ts';

export type TranscriptionTransportKind = 'webrtc' | 'websocket';

export type TranscriptionStatus =
  'idle' | 'connecting' | 'listening' | 'muted' | 'stopping' | 'error';

export interface TranscriptionState {
  status: TranscriptionStatus;
  error?: string;
  gap?: boolean;
  /** Actual microphone RMS, not a transcription confidence or progress value. */
  level?: number;
}

export interface RealtimeTranscriptionOptions {
  acquireMicrophone: () => Promise<MicrophoneLease>;
  fetchSession: (
    config: TranscriptionConfig & { signal: AbortSignal },
  ) => Promise<TranscriptionCredential>;
  onTranscript: (snapshot: TranscriptSnapshot) => void;
  onState: (state: TranscriptionState) => void;
  request?: typeof fetch;
  createPeerConnection?: () => RTCPeerConnection;
  createAudioContext?: () => AudioContext | null;
  preferredTransport?: TranscriptionTransportKind;
  createSocketTransport?: (
    options: TranscriptionSocketOptions,
  ) => TranscriptionChannel | Promise<TranscriptionChannel>;
  now?: () => number;
  connectionTimeoutMilliseconds?: number;
  drainTimeoutMilliseconds?: number;
  pollingMilliseconds?: number;
  reconnectDelayMilliseconds?: number;
}

interface TranscriptionTransport {
  kind: TranscriptionTransportKind;
  epoch: number;
  abort: AbortController;
  lease?: MicrophoneLease;
  peer?: RTCPeerConnection;
  channel?: TranscriptionChannel;
  failure?: Error;
  canFallback: boolean;
  context: AudioContext | null;
  source?: MediaStreamAudioSourceNode;
  analyser?: AnalyserNode;
  samples?: Float32Array<ArrayBuffer>;
  poll?: ReturnType<typeof setInterval>;
  timeout?: ReturnType<typeof setTimeout>;
  disconnectedTimeout?: ReturnType<typeof setTimeout>;
  drainTimeout?: ReturnType<typeof setTimeout>;
  resolveDrain?: () => void;
  rejectReady?: (error: Error) => void;
  resolveReady?: () => void;
  isReadySettled: boolean;
  isRemoteReady: boolean;
  hasStarted: boolean;
  isStopping: boolean;
  isCleaned: boolean;
  noiseFloor: number;
  lastVoiceAt: number;
  turnStartedAt: number;
  audioBufferStartedAt: number;
  isAudioBufferOpen: boolean;
  hasSpeechSinceCommit: boolean;
  awaitingCommitAcks: number;
  committedItems: Set<string>;
  seenItems: Set<string>;
  allowedWhileMuted: Set<string>;
  heldEvents: Map<string, Record<string, unknown>[]>;
}

function realtimeRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function abortError(): DOMException {
  return new DOMException('Speech connection cancelled.', 'AbortError');
}

function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(abortError());
    signal.addEventListener('abort', aborted, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener('abort', aborted);
        if (signal.aborted) reject(abortError());
        else resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', aborted);
        reject(error);
      },
    );
  });
}

function speechError(error: unknown): string {
  if (error instanceof TypeError)
    return 'Could not reach the speech service. Check your connection and try again.';
  if (error instanceof Error) {
    if (error.name === 'NotAllowedError')
      return 'Microphone access was denied. Allow it in your browser or type your thought.';
    if (error.name === 'NotFoundError')
      return 'No microphone was found. Connect one and try again.';
    if (error.name === 'NotReadableError')
      return 'The microphone is busy or unavailable. Check its connection and try again.';
    return error.message || 'The speech connection failed. Try again.';
  }
  return 'The speech connection failed. Try again.';
}

/** Dedicated transcription only: it never requests a spoken assistant response. */
export class RealtimeTranscription {
  private readonly options: RealtimeTranscriptionOptions;
  private readonly ledger = new TranscriptLedger();
  private current: TranscriptionTransport | null = null;
  private config = normalizeTranscriptionConfig({});
  private epoch = 0;
  private isListeningRequested = false;
  private isMuted = false;
  private isDisposed = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connecting: Promise<void> | null = null;
  private lastSnapshot = '';
  private preferredTransport: TranscriptionTransportKind;

  constructor(options: RealtimeTranscriptionOptions) {
    this.options = options;
    this.preferredTransport = options.preferredTransport || 'webrtc';
  }

  get transport(): TranscriptionTransportKind {
    return this.preferredTransport;
  }

  async start(config: TranscriptionConfig): Promise<void> {
    if (this.isDisposed) throw abortError();
    if (this.isListeningRequested) return this.connecting || undefined;
    if (
      this.preferredTransport === 'webrtc' &&
      !this.options.createPeerConnection &&
      !globalThis.RTCPeerConnection &&
      this.canUseSocket()
    )
      this.preferredTransport = 'websocket';
    if (
      this.preferredTransport === 'webrtc' &&
      !this.options.createPeerConnection &&
      !globalThis.RTCPeerConnection
    ) {
      const error = Error(
        'Live transcription needs a current browser with WebRTC. You can still type your thought.',
      );
      this.emit({ status: 'error', error: error.message });
      throw error;
    }
    this.config = normalizeTranscriptionConfig(config);
    this.ledger.clear();
    this.lastSnapshot = '';
    this.reconnectAttempts = 0;
    this.isListeningRequested = true;
    this.publishTranscript();
    this.emit({ status: 'connecting' });
    const connecting = this.connect();
    this.connecting = connecting;
    try {
      await connecting;
    } catch (error) {
      if (
        !this.isListeningRequested ||
        this.isDisposed ||
        (error instanceof Error && error.name === 'AbortError')
      )
        return;
      this.isListeningRequested = false;
      if (this.current) this.cleanup(this.current);
      this.emit({ status: 'error', error: speechError(error) });
      throw error;
    } finally {
      if (this.connecting === connecting) this.connecting = null;
    }
  }

  updateConfig(config: TranscriptionConfig): void {
    this.config = normalizeTranscriptionConfig(config);
    const session = this.current;
    if (session?.hasStarted && session.channel?.readyState === 'open')
      session.channel.send(
        JSON.stringify({
          type: 'session.update',
          session: createTranscriptionSession(this.config),
        }),
      );
  }

  setMuted(isMuted: boolean): void {
    if (this.isDisposed || isMuted === this.isMuted) return;
    this.isMuted = isMuted;
    const session = this.current;
    for (const track of session?.lease?.stream.getAudioTracks() || []) track.enabled = !isMuted;
    session?.channel?.setMuted?.(isMuted);
    if (!session) {
      if (isMuted) {
        this.cancelReconnect();
        if (this.isListeningRequested) this.emit({ status: 'muted', level: 0 });
      } else if (this.isListeningRequested && !this.connecting) {
        this.reconnectAttempts = 0;
        this.scheduleReconnect();
      }
      return;
    }
    if (!session?.hasStarted || session.isStopping) return;
    if (isMuted) {
      session.allowedWhileMuted = new Set(session.seenItems);
      this.commitSpeech(session, true);
      session.isAudioBufferOpen = false;
    } else {
      session.lastVoiceAt = this.now();
      session.turnStartedAt = this.now();
      session.audioBufferStartedAt = this.now();
      session.isAudioBufferOpen = true;
    }
    this.emit({ status: isMuted ? 'muted' : 'listening', level: 0 });
  }

  async stop({ drain = true }: { drain?: boolean } = {}): Promise<void> {
    if (this.isDisposed) return;
    this.isListeningRequested = false;
    this.cancelReconnect();
    const session = this.current;
    if (!session) {
      this.ledger.discardProvisional();
      this.publishTranscript();
      this.emit({ status: 'idle' });
      return;
    }
    if (session.isStopping) return;
    session.isStopping = true;
    session.allowedWhileMuted = new Set(session.seenItems);
    for (const track of session.lease?.stream.getAudioTracks() || []) track.enabled = false;
    // These HTTP operations are finished in an active transport; abort also
    // cancels credential/SDP work if the user stops while connecting.
    if (!session.hasStarted) session.abort.abort();
    clearTimeout(session.timeout);
    clearTimeout(session.disconnectedTimeout);
    clearInterval(session.poll);
    this.emit({ status: 'stopping', level: 0 });
    if (drain && session.hasStarted && session.channel?.readyState === 'open') {
      this.commitSpeech(session, true);
      session.isAudioBufferOpen = false;
      if (session.awaitingCommitAcks || this.ledger.hasPending)
        await new Promise<void>((resolve) => {
          session.resolveDrain = resolve;
          session.drainTimeout = setTimeout(resolve, this.options.drainTimeoutMilliseconds ?? 750);
        });
    }
    if (!this.isCurrent(session)) return;
    this.cleanup(session);
    this.ledger.discardProvisional();
    this.publishTranscript();
    this.emit({ status: 'idle', level: 0 });
  }

  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.isListeningRequested = false;
    this.cancelReconnect();
    if (this.current) this.cleanup(this.current);
    this.epoch++;
  }

  private now(): number {
    return this.options.now?.() ?? performance.now();
  }

  private emit(state: TranscriptionState): void {
    if (!this.isDisposed) this.options.onState(state);
  }

  private publishTranscript(): void {
    if (this.isDisposed) return;
    const snapshot = this.ledger.snapshot(this.now());
    const signature = JSON.stringify(snapshot);
    if (signature === this.lastSnapshot) return;
    this.lastSnapshot = signature;
    this.options.onTranscript(snapshot);
  }

  private isCurrent(session: TranscriptionTransport): boolean {
    return (
      !this.isDisposed &&
      !session.isCleaned &&
      this.current === session &&
      session.epoch === this.epoch
    );
  }

  private makeAudioContext(): AudioContext | null {
    try {
      if (this.options.createAudioContext) return this.options.createAudioContext();
      const AudioContextClass =
        globalThis.AudioContext ||
        (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) return null;
      try {
        return new AudioContextClass({ sampleRate: 24000 });
      } catch {
        return new AudioContextClass();
      }
    } catch {
      return null;
    }
  }

  private async connect(): Promise<void> {
    const kind = this.preferredTransport;
    try {
      await this.connectTransport(kind);
    } catch (error) {
      const failed = this.current;
      const failure = failed?.failure || error;
      const canFallback =
        kind === 'webrtc' &&
        !!failed?.canFallback &&
        this.canUseSocket(failed.context) &&
        this.isListeningRequested &&
        !this.isDisposed;
      if (!canFallback || !failed) throw failure;
      // Preserve the context unlocked by the original user action. Starting a
      // second context after an ICE timeout can be blocked on mobile devices.
      const context = failed.context;
      failed.context = null;
      this.cleanup(failed);
      this.preferredTransport = 'websocket';
      if (this.isMuted) {
        void context?.close().catch(() => {});
        this.emit({ status: 'muted', level: 0 });
        return;
      }
      this.emit({ status: 'connecting', error: 'Trying another speech connection…' });
      await this.connectTransport('websocket', context);
    }
  }

  private canUseSocket(context?: AudioContext | null): boolean {
    if (this.options.createSocketTransport) return true;
    if (typeof globalThis.WebSocket === 'undefined') return false;
    if (context !== undefined) return !!context;
    return !!(
      this.options.createAudioContext ||
      globalThis.AudioContext ||
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    );
  }

  private async connectTransport(
    kind: TranscriptionTransportKind,
    context?: AudioContext | null,
  ): Promise<void> {
    const session: TranscriptionTransport = {
      kind,
      canFallback: false,
      epoch: ++this.epoch,
      abort: new AbortController(),
      context: context || this.makeAudioContext(),
      isReadySettled: false,
      isRemoteReady: false,
      hasStarted: false,
      isStopping: false,
      isCleaned: false,
      noiseFloor: 0.003,
      lastVoiceAt: this.now(),
      turnStartedAt: this.now(),
      audioBufferStartedAt: this.now(),
      isAudioBufferOpen: false,
      hasSpeechSinceCommit: false,
      awaitingCommitAcks: 0,
      committedItems: new Set(),
      seenItems: new Set(),
      allowedWhileMuted: new Set(),
      heldEvents: new Map(),
    };
    this.current = session;
    // Resume in the initiating user action where possible, before network waits.
    void session.context?.resume().catch(() => {});
    const pendingLease = this.options.acquireMicrophone();
    void pendingLease.then(
      (lease) => {
        if (!this.isCurrent(session)) lease.release();
      },
      () => {},
    );
    const lease = await abortable(pendingLease, session.abort.signal);
    if (!this.isCurrent(session)) {
      lease.release();
      throw abortError();
    }
    session.lease = lease;
    const tracks = lease.stream.getAudioTracks().filter((track) => track.readyState === 'live');
    if (!tracks.length) throw Error('No live microphone audio is available.');
    for (const track of tracks) {
      track.enabled = false;
      track.addEventListener('ended', () => {
        if (this.isCurrent(session) && !session.isStopping)
          this.transportFailed(session, Error('The microphone disconnected.'), false);
      });
    }
    const ready = new Promise<void>((resolve, reject) => {
      session.resolveReady = resolve;
      session.rejectReady = reject;
    });
    // It can fail while credential/SDP HTTP work is still pending.
    void ready.catch(() => {});
    session.timeout = setTimeout(
      () => {
        if (!this.isCurrent(session)) return;
        this.transportFailed(session, Error('The speech connection timed out. Try again.'));
      },
      this.options.connectionTimeoutMilliseconds ?? (kind === 'webrtc' ? 7000 : 15000),
    );
    if (kind === 'webrtc') {
      const peer = this.options.createPeerConnection?.() || new RTCPeerConnection();
      session.peer = peer;
      for (const track of tracks) peer.addTrack(track, lease.stream);
      session.channel = peer.createDataChannel('oai-events', { ordered: true });
      this.installChannelEvents(session);
      peer.addEventListener('connectionstatechange', () => {
        if (!this.isCurrent(session) || session.isStopping) return;
        if (peer.connectionState === 'failed' || peer.connectionState === 'closed')
          this.transportFailed(session, Error('The speech connection was interrupted.'));
        else if (peer.connectionState === 'disconnected') {
          clearTimeout(session.disconnectedTimeout);
          session.disconnectedTimeout = setTimeout(() => {
            if (this.isCurrent(session) && peer.connectionState === 'disconnected')
              this.transportFailed(session, Error('The speech connection was interrupted.'));
          }, 1500);
        } else clearTimeout(session.disconnectedTimeout);
      });
    }

    const credential = await abortable(
      this.options.fetchSession({ ...this.config, signal: session.abort.signal }),
      session.abort.signal,
    );
    const expiry = credential.expiresAt < 1e12 ? credential.expiresAt * 1000 : credential.expiresAt;
    if (
      typeof credential.value !== 'string' ||
      !credential.value.trim() ||
      !Number.isFinite(expiry) ||
      expiry <= Date.now()
    )
      throw Error('The temporary speech connection expired. Try again.');
    if (kind === 'webrtc') {
      const peer = session.peer;
      if (!peer) throw Error('The browser could not prepare a microphone connection.');
      session.canFallback = true;
      const offer = await abortable(peer.createOffer(), session.abort.signal);
      await abortable(peer.setLocalDescription(offer), session.abort.signal);
      const sdp = peer.localDescription?.sdp || offer.sdp;
      if (!sdp) throw Error('The browser could not prepare a microphone connection.');
      const response = await abortable(
        (this.options.request || fetch)('https://api.openai.com/v1/realtime/calls', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${credential.value}`,
            'Content-Type': 'application/sdp',
          },
          body: sdp,
          signal: session.abort.signal,
        }),
        session.abort.signal,
      );
      if (!response.ok) {
        if (response.status < 500) session.canFallback = false;
        throw Error(
          response.status === 429
            ? 'The speech service reached its quota or rate limit. Try again shortly.'
            : response.status === 401
              ? 'The temporary speech connection was rejected. Try again.'
              : 'The speech service could not establish a connection. Try again.',
        );
      }
      const answer = await abortable(response.text(), session.abort.signal);
      await abortable(
        peer.setRemoteDescription({ type: 'answer', sdp: answer }),
        session.abort.signal,
      );
    } else {
      const pendingChannel = Promise.resolve(
        (this.options.createSocketTransport || createTranscriptionSocket)({
          credential,
          config: this.config,
          stream: lease.stream,
          context: session.context,
          signal: session.abort.signal,
        }),
      );
      void pendingChannel.then(
        (channel) => {
          if (!this.isCurrent(session)) channel.close();
        },
        () => {},
      );
      session.channel = await abortable(pendingChannel, session.abort.signal);
      this.installChannelEvents(session);
    }
    session.isRemoteReady = true;
    this.checkReady(session);
    await abortable(ready, session.abort.signal);
    if (!this.isCurrent(session) || !this.isListeningRequested) throw abortError();
    clearTimeout(session.timeout);
    session.hasStarted = true;
    session.audioBufferStartedAt = this.now();
    session.isAudioBufferOpen = !this.isMuted;
    for (const track of tracks) track.enabled = !this.isMuted;
    session.channel?.setMuted?.(this.isMuted);
    try {
      if (session.context) {
        session.source = session.context.createMediaStreamSource(lease.stream);
        session.analyser = session.context.createAnalyser();
        session.analyser.fftSize = 1024;
        session.samples = new Float32Array(1024);
        session.source.connect(session.analyser);
        void session.context.resume().catch(() => {});
      }
    } catch {
      // Recognition still receives every sample. Transcript activity also
      // drives finalization when an analyser is unavailable on the device.
      session.analyser = undefined;
    }
    session.poll = setInterval(() => this.poll(session), this.options.pollingMilliseconds ?? 100);
    this.emit({ status: this.isMuted ? 'muted' : 'listening' });
  }

  private installChannelEvents(session: TranscriptionTransport): void {
    const channel = session.channel;
    if (!channel) return;
    channel.addEventListener('open', () => this.checkReady(session));
    channel.addEventListener('message', (event) => {
      const data = (event as MessageEvent<unknown>).data;
      if (!this.isCurrent(session) || typeof data !== 'string') return;
      try {
        this.receive(session, JSON.parse(data) as unknown);
      } catch {
        /* Ignore malformed messages; never execute protocol contents. */
      }
    });
    channel.addEventListener('close', () => {
      if (this.isCurrent(session) && !session.isStopping)
        this.transportFailed(session, Error('The speech connection closed.'));
    });
    channel.addEventListener('error', () => {
      if (this.isCurrent(session) && !session.isStopping)
        this.transportFailed(session, Error('The speech connection was interrupted.'));
    });
  }

  private checkReady(session: TranscriptionTransport): void {
    if (
      !this.isCurrent(session) ||
      session.isReadySettled ||
      !session.isRemoteReady ||
      session.channel?.readyState !== 'open'
    )
      return;
    session.isReadySettled = true;
    session.resolveReady?.();
  }

  private poll(session: TranscriptionTransport): void {
    if (!this.isCurrent(session) || !session.hasStarted || session.isStopping) return;
    const now = this.now();
    let rms = 0;
    if (!this.isMuted && session.analyser && session.samples) {
      try {
        session.analyser.getFloatTimeDomainData(session.samples);
      } catch {
        session.analyser = undefined;
        session.samples.fill(0);
      }
      for (const sample of session.samples) rms += sample * sample;
      rms = Math.sqrt(rms / session.samples.length);
      const threshold = Math.max(0.006, Math.min(0.025, session.noiseFloor * 2.5));
      if (rms >= threshold) {
        if (!session.hasSpeechSinceCommit) session.turnStartedAt = now;
        session.hasSpeechSinceCommit = true;
        session.lastVoiceAt = now;
      } else session.noiseFloor = session.noiseFloor * 0.95 + rms * 0.05;
    }
    const boundedProbe = session.isAudioBufferOpen && now - session.audioBufferStartedAt >= 8000;
    if (
      !this.isMuted &&
      (boundedProbe ||
        (session.hasSpeechSinceCommit &&
          (now - session.lastVoiceAt >= 600 || now - session.turnStartedAt >= 8000)))
    )
      this.commitSpeech(session, boundedProbe);
    this.publishTranscript();
    this.emit({ status: this.isMuted ? 'muted' : 'listening', level: rms });
  }

  private commitSpeech(session: TranscriptionTransport, shouldProbeBuffer = false): void {
    if (
      !session.hasStarted ||
      (!session.hasSpeechSinceCommit && !(shouldProbeBuffer && session.isAudioBufferOpen)) ||
      this.now() - session.audioBufferStartedAt < 150 ||
      session.channel?.readyState !== 'open'
    )
      return;
    session.awaitingCommitAcks++;
    session.hasSpeechSinceCommit = false;
    session.turnStartedAt = this.now();
    // An energy detector can miss quiet words, and a provider may withhold
    // deltas until commit. Probe the actual unmuted buffer at a bounded cadence
    // instead of waiting forever for either signal. Silence errors do not reset
    // this clock, so they cannot cause a rapid empty-commit retry loop.
    session.audioBufferStartedAt = this.now();
    session.isAudioBufferOpen = !this.isMuted && !session.isStopping;
    try {
      session.channel.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
    } catch {
      session.awaitingCommitAcks = Math.max(0, session.awaitingCommitAcks - 1);
      this.transportFailed(session, Error('The speech connection was interrupted.'));
      return;
    }
  }

  private receive(session: TranscriptionTransport, value: unknown): void {
    if (!this.isCurrent(session)) return;
    const event = realtimeRecord(value);
    if (!event || typeof event.type !== 'string') return;
    if (event.type === 'error') {
      const detail = realtimeRecord(event.error);
      const code = typeof detail?.code === 'string' ? detail.code : '';
      if (/commit_empty|buffer.*empty|minimum_audio|audio.*too_short/.test(code)) {
        session.awaitingCommitAcks = Math.max(0, session.awaitingCommitAcks - 1);
        this.checkDrained(session);
        return;
      }
      this.transportFailed(
        session,
        Error(
          /rate_limit|quota/.test(code)
            ? 'The speech service reached its quota or rate limit. Try again shortly.'
            : 'The speech service could not transcribe this session. Try again.',
        ),
        false,
      );
      return;
    }
    if (event.type === 'session.created' || event.type === 'session.updated') {
      const configured = realtimeRecord(event.session);
      const audio = realtimeRecord(configured?.audio);
      const input = realtimeRecord(audio?.input);
      const transcription = realtimeRecord(input?.transcription);
      if (
        (configured?.type && configured.type !== 'transcription') ||
        (transcription?.model && transcription.model !== TRANSCRIPTION_MODEL)
      )
        this.transportFailed(
          session,
          Error('The speech service returned an unexpected session configuration.'),
          false,
        );
      return;
    }
    const id = typeof event.item_id === 'string' ? event.item_id : '';
    if (!id) return;
    const areResultsRestricted = this.isMuted || session.isStopping;
    if (event.type === 'input_audio_buffer.committed') {
      const isExpectedCommit = session.awaitingCommitAcks > 0;
      if (areResultsRestricted && !isExpectedCommit && !session.allowedWhileMuted.has(id)) return;
      session.awaitingCommitAcks = Math.max(0, session.awaitingCommitAcks - 1);
      session.committedItems.add(id);
      session.allowedWhileMuted.add(id);
      this.ledger.handle(event, this.now());
      for (const held of session.heldEvents.get(id) || []) this.ledger.handle(held, this.now());
      session.heldEvents.delete(id);
      session.seenItems.add(id);
      this.publishTranscript();
      this.checkDrained(session);
      return;
    }
    if (!event.type.startsWith('conversation.item.input_audio_transcription.')) return;
    if (areResultsRestricted && !session.allowedWhileMuted.has(id)) {
      if (session.awaitingCommitAcks > 0 && session.heldEvents.size < 8) {
        const held = session.heldEvents.get(id) || [];
        if (held.length < 64) held.push(event);
        session.heldEvents.set(id, held);
      }
      return;
    }
    session.seenItems.add(id);
    if (
      event.type.endsWith('.delta') &&
      !areResultsRestricted &&
      !session.committedItems.has(id) &&
      !session.awaitingCommitAcks
    ) {
      if (!session.hasSpeechSinceCommit) session.turnStartedAt = this.now();
      session.hasSpeechSinceCommit = true;
      session.lastVoiceAt = this.now();
    }
    if (this.ledger.handle(event, this.now())) this.publishTranscript();
    if (event.type.endsWith('.failed'))
      this.emit({
        status: this.isMuted ? 'muted' : 'listening',
        gap: true,
        error: 'One spoken turn could not be transcribed. Repeat it or correct the transcript.',
      });
    this.checkDrained(session);
  }

  private checkDrained(session: TranscriptionTransport): void {
    if (session.isStopping && !session.awaitingCommitAcks && !this.ledger.hasPending)
      session.resolveDrain?.();
  }

  private transportFailed(session: TranscriptionTransport, error: Error, canRetry = true): void {
    if (!this.isCurrent(session)) return;
    if (!session.hasStarted) {
      session.failure = error;
      if (!canRetry) session.canFallback = false;
      session.isReadySettled = true;
      session.rejectReady?.(error);
      session.abort.abort();
      return;
    }
    const canReconnect =
      canRetry &&
      session.hasStarted &&
      this.isListeningRequested &&
      !this.isMuted &&
      this.reconnectAttempts < 2;
    if (canReconnect && session.kind === 'webrtc' && this.canUseSocket(session.context))
      this.preferredTransport = 'websocket';
    this.cleanup(session, error);
    this.ledger.discardProvisional();
    this.publishTranscript();
    if (canReconnect) {
      this.scheduleReconnect();
    } else {
      this.isListeningRequested = false;
      this.emit({ status: 'error', error: speechError(error), gap: true });
    }
  }

  private scheduleReconnect(): void {
    if (this.isDisposed || !this.isListeningRequested) return;
    this.reconnectAttempts++;
    this.emit({
      status: 'connecting',
      gap: true,
      error: 'Reconnecting speech input. Words spoken while disconnected may be missing.',
    });
    this.reconnectTimer = setTimeout(
      () => {
        this.reconnectTimer = null;
        if (!this.isListeningRequested || this.isDisposed || this.isMuted) return;
        void this.connect().catch((error: unknown) => {
          if (!this.isListeningRequested || this.isDisposed) return;
          if (this.current) this.cleanup(this.current);
          if (this.reconnectAttempts < 2 && !this.isMuted) this.scheduleReconnect();
          else {
            this.isListeningRequested = false;
            this.emit({ status: 'error', error: speechError(error), gap: true });
          }
        });
      },
      (this.options.reconnectDelayMilliseconds ?? 500) * this.reconnectAttempts,
    );
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private cleanup(session: TranscriptionTransport, reason: Error = abortError()): void {
    if (session.isCleaned) return;
    session.isCleaned = true;
    if (this.current === session) this.current = null;
    session.abort.abort();
    clearTimeout(session.timeout);
    clearTimeout(session.disconnectedTimeout);
    clearTimeout(session.drainTimeout);
    clearInterval(session.poll);
    session.resolveDrain?.();
    if (!session.isReadySettled) {
      session.isReadySettled = true;
      session.rejectReady?.(reason);
    }
    try {
      session.channel?.close();
    } catch {
      /* Already closed. */
    }
    try {
      session.peer?.close();
    } catch {
      /* Already closed. */
    }
    try {
      session.source?.disconnect();
    } catch {
      /* Already disconnected. */
    }
    void session.context?.close().catch(() => {});
    session.lease?.release();
    session.heldEvents.clear();
  }
}
