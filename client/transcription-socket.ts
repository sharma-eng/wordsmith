import { createTranscriptionSession } from '../shared/transcription.ts';
import type { TranscriptionConfig, TranscriptionCredential } from '../shared/transcription.ts';
import { startPcmAudio } from './pcm-audio.ts';

const socketEncoder = new TextEncoder();

export interface TranscriptionChannel extends EventTarget {
  readonly readyState: RTCDataChannelState;
  send(data: string): void;
  close(): void;
  setMuted?(isMuted: boolean): void;
}

interface PcmCapture {
  flush(): Promise<void>;
  stop(): void;
}

interface SocketConnection extends EventTarget {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(): void;
}

export interface TranscriptionSocketOptions {
  credential: TranscriptionCredential;
  config: TranscriptionConfig;
  stream: MediaStream;
  context: AudioContext | null;
  signal: AbortSignal;
  createSocket?: (url: string, protocols: string[]) => SocketConnection;
  startAudio?: (
    stream: MediaStream,
    context: AudioContext,
    onAudio: (bytes: Uint8Array) => void,
    onError?: (error: Error) => void,
  ) => Promise<PcmCapture>;
}

function pcmBase64(bytes: Uint8Array): string {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 8192)
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(text);
}

/** The same transcription events as RTC, carried by ordered PCM WebSocket input. */
export class TranscriptionSocket extends EventTarget implements TranscriptionChannel {
  private readonly options: TranscriptionSocketOptions;
  private readonly socket: SocketConnection;
  private capture: PcmCapture | null = null;
  private state: RTCDataChannelState = 'connecting';
  private isMuted = true;
  private isFlushing = false;
  private isClosed = false;
  private isOpeningAudio = false;
  private commands = Promise.resolve();
  private readonly abortListener: () => void;

  constructor(options: TranscriptionSocketOptions) {
    super();
    if (!options.context)
      throw Error('This browser cannot prepare microphone audio for the speech connection.');
    if (options.signal.aborted)
      throw new DOMException('Speech connection cancelled.', 'AbortError');
    this.options = options;
    const factory = options.createSocket || ((url, protocols) => new WebSocket(url, protocols));
    this.socket = factory('wss://api.openai.com/v1/realtime?intent=transcription', [
      'realtime',
      'openai-insecure-api-key.' + options.credential.value,
    ]);
    this.abortListener = () => this.close();
    options.signal.addEventListener('abort', this.abortListener, { once: true });
    this.socket.addEventListener('message', (event) => {
      if (this.isClosed) return;
      const data = (event as MessageEvent<unknown>).data;
      if (typeof data === 'string') this.dispatchEvent(new MessageEvent('message', { data }));
    });
    this.socket.addEventListener('open', () => {
      void this.openAudio();
    });
    this.socket.addEventListener('error', () => this.fail());
    this.socket.addEventListener('close', () => this.close());
    if (this.socket.readyState === 1) void this.openAudio();
  }

  get readyState(): RTCDataChannelState {
    return this.state;
  }

  setMuted(isMuted: boolean): void {
    this.isMuted = isMuted;
  }

  send(data: string): void {
    if (this.state !== 'open' || this.isClosed)
      throw new DOMException('Speech connection is not open.', 'InvalidStateError');
    let shouldFlush = false;
    try {
      const event: unknown = JSON.parse(data);
      shouldFlush =
        !!event &&
        typeof event === 'object' &&
        'type' in event &&
        event.type === 'input_audio_buffer.commit';
    } catch {
      /* Other commands remain inert protocol strings. */
    }
    this.commands = this.commands
      .then(async () => {
        if (this.isClosed) return;
        if (shouldFlush && this.capture) {
          // The helper's flush acknowledgement follows its pending onAudio
          // callbacks. Send those directly before this commit, including the
          // already-captured tail of a newly muted utterance.
          this.isFlushing = true;
          try {
            await this.capture.flush();
          } finally {
            this.isFlushing = false;
          }
        }
        if (!this.isClosed) this.sendWire(data);
      })
      .catch(() => this.fail());
  }

  close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.state = 'closed';
    this.options.signal.removeEventListener('abort', this.abortListener);
    this.capture?.stop();
    this.capture = null;
    try {
      this.socket.close();
    } catch {
      /* Already closed. */
    }
    this.dispatchEvent(new Event('close'));
  }

  private async openAudio(): Promise<void> {
    if (this.isClosed || this.isOpeningAudio || this.capture || !this.options.context) return;
    this.isOpeningAudio = true;
    try {
      const session = createTranscriptionSession(this.options.config);
      this.sendWire(
        JSON.stringify({
          type: 'session.update',
          session: {
            ...session,
            audio: {
              input: {
                ...session.audio.input,
                format: { type: 'audio/pcm', rate: 24000 },
              },
            },
          },
        }),
      );
      const capture = await (this.options.startAudio || startPcmAudio)(
        this.options.stream,
        this.options.context,
        (bytes) => {
          if (
            this.isClosed ||
            (!this.isFlushing && (this.isMuted || this.state !== 'open')) ||
            !bytes.byteLength
          )
            return;
          try {
            this.sendWire(
              JSON.stringify({ type: 'input_audio_buffer.append', audio: pcmBase64(bytes) }),
            );
          } catch {
            this.fail();
          }
        },
        () => this.fail(),
      );
      if (this.isClosed) {
        capture.stop();
        return;
      }
      this.capture = capture;
      this.state = 'open';
      this.dispatchEvent(new Event('open'));
    } catch {
      this.fail();
    } finally {
      this.isOpeningAudio = false;
    }
  }

  private sendWire(data: string): void {
    if (this.isClosed || this.socket.readyState !== 1)
      throw new DOMException('Speech connection is not open.', 'InvalidStateError');
    if (this.socket.bufferedAmount + socketEncoder.encode(data).byteLength > 256 * 1024)
      throw Error('The speech connection cannot keep up with microphone audio.');
    this.socket.send(data);
  }

  private fail(): void {
    if (this.isClosed) return;
    this.dispatchEvent(new Event('error'));
    this.close();
  }
}

export function createTranscriptionSocket(
  options: TranscriptionSocketOptions,
): TranscriptionChannel {
  return new TranscriptionSocket(options);
}
