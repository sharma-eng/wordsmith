export interface PcmAudio {
  flush(): Promise<void>;
  stop(): void;
}

export async function startPcmAudio(
  stream: MediaStream,
  context: AudioContext,
  onAudio: (bytes: Uint8Array) => void,
  onError: (error: Error) => void = () => {},
): Promise<PcmAudio> {
  if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined')
    throw Error('This browser cannot open the alternate speech connection. Try a current browser.');
  await context.audioWorklet.addModule('/pcm-worklet.ts');
  if (context.state === 'closed')
    throw new DOMException('Speech capture was cancelled.', 'AbortError');
  const source = context.createMediaStreamSource(stream);
  const processor = new AudioWorkletNode(context, 'wordsmith-transcription-audio', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  });
  const pendingFlushes = new Map<
    number,
    { resolve(): void; timer: ReturnType<typeof setTimeout> }
  >();
  let nextFlushId = 0;
  let isStopped = false;
  const reportProcessorError = () => {
    if (!isStopped) onError(Error('Microphone processing stopped. Start listening again.'));
  };
  processor.addEventListener('processorerror', reportProcessorError);
  processor.port.onmessage = (event: MessageEvent<unknown>) => {
    if (isStopped || !event.data || typeof event.data !== 'object' || !('type' in event.data))
      return;
    const message = event.data;
    if (message.type === 'audio' && 'buffer' in message && message.buffer instanceof ArrayBuffer)
      onAudio(new Uint8Array(message.buffer));
    if (message.type === 'flushed' && 'id' in message && typeof message.id === 'number') {
      const pending = pendingFlushes.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      pending.resolve();
      pendingFlushes.delete(message.id);
    }
  };
  source.connect(processor);
  // The processor outputs zeros. A connected output keeps it scheduled while
  // ensuring that the user's microphone is never played through the speakers.
  processor.connect(context.destination);
  try {
    await context.resume();
  } catch (error) {
    source.disconnect();
    processor.disconnect();
    processor.port.close();
    throw error;
  }
  return {
    flush() {
      if (isStopped) return Promise.resolve();
      const id = ++nextFlushId;
      return new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          pendingFlushes.delete(id);
          resolve();
        }, 250);
        pendingFlushes.set(id, { resolve, timer });
        processor.port.postMessage({ type: 'flush', id });
      });
    },
    stop() {
      if (isStopped) return;
      isStopped = true;
      processor.port.postMessage({ type: 'stop' });
      processor.port.onmessage = null;
      processor.removeEventListener('processorerror', reportProcessorError);
      processor.port.close();
      source.disconnect();
      processor.disconnect();
      for (const pending of pendingFlushes.values()) {
        clearTimeout(pending.timer);
        pending.resolve();
      }
      pendingFlushes.clear();
    },
  };
}
