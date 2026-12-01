// This module runs on the browser's audio thread. It batches mono PCM without
// scheduling audio work on the drawing thread or producing microphone playback.
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

class TranscriptionAudioProcessor extends AudioWorkletProcessor {
  private samples = new Int16Array(1200);
  private sampleCount = 0;
  private inputPosition = 0;
  private outputPosition = 0;
  private previousSample = 0;
  private isStopped = false;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<unknown>) => {
      const message = event.data;
      if (!message || typeof message !== 'object' || !('type' in message)) return;
      if (message.type === 'stop') this.isStopped = true;
      if (message.type === 'flush' && 'id' in message && typeof message.id === 'number') {
        this.flush();
        this.port.postMessage({ type: 'flushed', id: message.id });
      }
    };
  }

  private append(value: number) {
    const bounded = Math.max(-1, Math.min(1, value));
    this.samples[this.sampleCount++] = Math.round(bounded * (bounded < 0 ? 32768 : 32767));
    if (this.sampleCount === this.samples.length) this.flush();
  }

  private flush() {
    if (!this.sampleCount) return;
    const buffer = this.samples.slice(0, this.sampleCount).buffer;
    this.port.postMessage({ type: 'audio', buffer }, [buffer]);
    this.sampleCount = 0;
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    for (const output of outputs) for (const channel of output) channel.fill(0);
    if (this.isStopped) return false;
    const channels = inputs[0];
    if (!channels?.length) return true;
    for (let index = 0; index < channels[0].length; index++) {
      let sample = 0;
      for (const channel of channels) sample += channel[index] / channels.length;
      // AudioContext normally performs its native resampling to 24 kHz. The
      // interpolation also handles devices that retain their hardware rate.
      while (this.outputPosition <= this.inputPosition) {
        const fraction = this.outputPosition - this.inputPosition + 1;
        const value =
          this.inputPosition === 0
            ? sample
            : this.previousSample + (sample - this.previousSample) * fraction;
        this.append(value);
        this.outputPosition += sampleRate / 24000;
      }
      this.previousSample = sample;
      this.inputPosition++;
    }
    return true;
  }
}

registerProcessor('wordsmith-transcription-audio', TranscriptionAudioProcessor);
export {};
