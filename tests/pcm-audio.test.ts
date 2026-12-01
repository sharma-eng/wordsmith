import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';

function audioProcessor(rate: number) {
  const messages: { type: string; buffer?: ArrayBuffer; id?: number }[] = [];
  let Processor;
  class ProcessorFixture {
    port = { onmessage: null, postMessage: (message) => messages.push(message) };
  }
  const source = readFileSync(new URL('../client/pcm-worklet.ts', import.meta.url), 'utf8');
  const compiled = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' }).code;
  runInNewContext(compiled, {
    exports: {},
    module: { exports: {} },
    AudioWorkletProcessor: ProcessorFixture,
    sampleRate: rate,
    registerProcessor: (_, candidate) => (Processor = candidate),
  });
  const processor = new Processor();
  const feed = (input: Float32Array) => {
    for (let offset = 0; offset < input.length; offset += 128) {
      const output = new Float32Array(Math.min(128, input.length - offset)).fill(1);
      processor.process([[input.slice(offset, offset + 128)]], [[output]]);
      assert.ok(
        output.every((sample) => sample === 0),
        'Microphone capture never plays back',
      );
    }
  };
  const flush = () => processor.port.onmessage({ data: { type: 'flush', id: 7 } });
  const samples = () => {
    const buffers = messages
      .filter((message) => message.type === 'audio')
      .map((message) => Buffer.from(message.buffer!));
    const bytes = Buffer.concat(buffers);
    return Array.from({ length: bytes.length / 2 }, (_, index) => bytes.readInt16LE(index * 2));
  };
  return { processor, messages, feed, flush, samples };
}

test('PCM batches preserve every sample, clip safely, flush before acknowledgement and keep the output silent', () => {
  const audio = audioProcessor(24000);
  audio.feed(new Float32Array(1300).fill(1.2));
  assert.equal(audio.messages.length, 1);
  audio.flush();
  assert.deepEqual(
    audio.messages.map((message) => message.type),
    ['audio', 'audio', 'flushed'],
  );
  assert.equal(audio.messages.at(-1)?.id, 7);
  assert.equal(audio.samples().length, 1300);
  assert.ok(audio.samples().every((sample) => sample === 32767));
  audio.processor.port.onmessage({ data: { type: 'stop' } });
  assert.equal(
    audio.processor.process([[new Float32Array(128)]], [[new Float32Array(128)]]),
    false,
  );
});

test('48 kHz and 44.1 kHz input retain duration, pitch and amplitude at 24 kHz across audio block boundaries', () => {
  for (const rate of [48000, 44100]) {
    const audio = audioProcessor(rate);
    audio.feed(
      Float32Array.from(
        { length: rate / 10 },
        (_, index) => 0.4 * Math.sin((2 * Math.PI * 440 * index) / rate),
      ),
    );
    audio.flush();
    const output = audio.samples();
    assert.ok(Math.abs(output.length - 2400) <= 1);
    const error = Math.max(
      ...output.map((sample, index) =>
        Math.abs(sample / 32767 - 0.4 * Math.sin((2 * Math.PI * 440 * index) / 24000)),
      ),
    );
    assert.ok(error < 0.002, `Resampling error ${error} at ${rate} Hz`);
  }
});
