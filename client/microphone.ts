export interface MicrophoneLease {
  stream: MediaStream;
  release(): void;
}

interface MicrophoneBrokerOptions {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createStream?: (tracks: MediaStreamTrack[]) => MediaStream;
}

interface OwnedMicrophoneLease {
  stream: MediaStream;
  isReleased: boolean;
}

/** One physical capture, independent cloned tracks for recognition and recording. */
export class MicrophoneBroker {
  private readonly options: MicrophoneBrokerOptions;
  private source: MediaStream | null = null;
  private opening: Promise<MediaStream> | null = null;
  private readonly leases = new Set<OwnedMicrophoneLease>();
  private pendingAcquisitions = 0;
  private isMuted = false;
  private isDisposed = false;

  constructor(options: MicrophoneBrokerOptions = {}) {
    this.options = options;
  }

  async acquire(): Promise<MicrophoneLease> {
    if (this.isDisposed) throw new DOMException('Microphone controller is closed.', 'AbortError');
    this.pendingAcquisitions++;
    let clones: MediaStreamTrack[] = [];
    try {
      const source = await this.openSource();
      if (this.isDisposed) throw new DOMException('Microphone request cancelled.', 'AbortError');
      const tracks = source.getAudioTracks().filter((track) => track.readyState === 'live');
      if (!tracks.length) throw Error('The microphone disconnected. Reconnect it and try again.');
      clones = tracks.map((track) => track.clone());
      for (const track of clones) track.enabled = !this.isMuted;
      const stream = this.options.createStream
        ? this.options.createStream(clones)
        : new MediaStream(clones);
      const owned: OwnedMicrophoneLease = { stream, isReleased: false };
      this.leases.add(owned);
      return {
        stream,
        release: () => {
          if (owned.isReleased) return;
          owned.isReleased = true;
          this.leases.delete(owned);
          for (const track of stream.getTracks()) track.stop();
          this.releaseUnusedSource();
        },
      };
    } catch (error) {
      for (const track of clones) track.stop();
      throw error;
    } finally {
      this.pendingAcquisitions--;
      this.releaseUnusedSource();
    }
  }

  setMuted(isMuted: boolean): void {
    this.isMuted = isMuted;
    for (const track of this.source?.getAudioTracks() || []) track.enabled = !isMuted;
    // A clone's enabled flag is independent of its parent's flag.
    for (const lease of this.leases)
      for (const track of lease.stream.getAudioTracks()) track.enabled = !isMuted;
  }

  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    for (const lease of this.leases) {
      lease.isReleased = true;
      for (const track of lease.stream.getTracks()) track.stop();
    }
    this.leases.clear();
    this.closeSource();
    // An unresolved permission request cannot be cancelled by the browser API.
    // openSource stops its eventual result before exposing a lease.
  }

  private async openSource(): Promise<MediaStream> {
    if (this.source?.getAudioTracks().some((track) => track.readyState === 'live'))
      return this.source;
    if (this.opening) return this.opening;
    const getUserMedia =
      this.options.getUserMedia ||
      ((constraints: MediaStreamConstraints) => {
        if (!globalThis.navigator?.mediaDevices?.getUserMedia)
          throw Error('Microphone capture needs a secure page and a supported browser.');
        return navigator.mediaDevices.getUserMedia(constraints);
      });
    const pending = Promise.resolve().then(() => {
      if (this.isDisposed) throw new DOMException('Microphone request cancelled.', 'AbortError');
      return getUserMedia({
        audio: {
          channelCount: { ideal: 1 },
          sampleRate: { ideal: 48000 },
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    });
    const opening = pending
      .then((stream) => {
        if (
          this.isDisposed ||
          !stream.getAudioTracks().some((track) => track.readyState === 'live')
        ) {
          for (const track of stream.getTracks()) track.stop();
          if (this.isDisposed)
            throw new DOMException('Microphone request cancelled.', 'AbortError');
          throw Error('No live microphone audio is available.');
        }
        this.source = stream;
        for (const track of stream.getAudioTracks()) {
          track.enabled = !this.isMuted;
          track.addEventListener('ended', () => {
            if (this.source === stream) this.source = null;
          });
        }
        return stream;
      })
      .finally(() => {
        if (this.opening === opening) this.opening = null;
      });
    this.opening = opening;
    return opening;
  }

  private releaseUnusedSource(): void {
    if (!this.leases.size && !this.pendingAcquisitions) this.closeSource();
  }

  private closeSource(): void {
    const source = this.source;
    this.source = null;
    for (const track of source?.getTracks() || []) track.stop();
  }
}
