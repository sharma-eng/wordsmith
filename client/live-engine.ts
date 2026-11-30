import type { Scene, SceneDecision, RenderOptions } from '../shared/scene.ts';
import type { Timer } from '../shared/painters.ts';
type GenerationResult = Scene | SceneDecision | null;
interface LiveEngineOptions {
  generate(
    text: string,
    signal: AbortSignal,
    onPartial: (result: GenerationResult) => void,
  ): Promise<GenerationResult>;
  onState?(state: string, error?: Error): void;
  onScene?(scene: Scene, options: RenderOptions): void;
  onFocus?(ids: string[]): void;
  onReset?(): void;
  now?(): number;
  schedule?(handler: () => void, delay: number): Timer;
  cancel?(timer: Timer | null): void;
  debounce?: number;
  maxWait?: number;
}
export class LiveEngine {
  generate: LiveEngineOptions['generate'];
  onState: NonNullable<LiveEngineOptions['onState']>;
  onScene: NonNullable<LiveEngineOptions['onScene']>;
  onFocus: NonNullable<LiveEngineOptions['onFocus']>;
  onReset: NonNullable<LiveEngineOptions['onReset']>;
  now: () => number;
  schedule: NonNullable<LiveEngineOptions['schedule']>;
  cancel: NonNullable<LiveEngineOptions['cancel']>;
  debounce;
  maxWait;
  epoch;
  latest;
  pendingSince: number | null;
  timer: Timer | null;
  active: { text: string; controller: AbortController } | null;

  constructor({
    generate,
    onState = () => {},
    onScene = () => {},
    onFocus = () => {},
    onReset = () => {},
    now = () => Date.now(),
    schedule = (handler, delay) => globalThis.setTimeout(handler, delay),
    cancel = (id) => globalThis.clearTimeout(id ?? undefined),
    debounce = 220,
    maxWait = 850,
  }: LiveEngineOptions) {
    this.generate = generate;
    this.onState = onState;
    this.onScene = onScene;
    this.onFocus = onFocus;
    this.onReset = onReset;
    this.now = now;
    this.schedule = schedule;
    this.cancel = cancel;
    this.debounce = debounce;
    this.maxWait = maxWait;
    this.epoch = 0;
    this.latest = '';
    this.pendingSince = null;
    this.timer = null;
    this.active = null;
  }
  submit(text: string) {
    const latest = text.trim();
    if (latest === this.latest) return;
    this.latest = latest;
    if (!this.latest) {
      this.reset();
      return;
    }
    if (this.pendingSince === null) this.pendingSince = this.now();
    if (this.active) {
      this.onState('queued');
      return;
    }
    this.arm();
  }
  arm(delay?: number) {
    this.cancel(this.timer);
    const wait =
      delay ??
      Math.max(
        0,
        Math.min(this.debounce, this.maxWait - (this.now() - (this.pendingSince ?? this.now()))),
      );
    this.timer = this.schedule(() => this.run(), wait);
    this.onState('queued');
  }
  async run() {
    if (this.active || !this.latest) return;
    const epoch = this.epoch;
    const text = this.latest;
    const controller = new AbortController();
    const active = {
      text,
      controller,
    };
    this.active = active;
    this.pendingSince = null;
    this.timer = null;
    this.onState('generating');
    try {
      const scene = await this.generate(text, controller.signal, (partial) => {
        if (this.epoch === epoch && this.active === active) this.deliver(partial, true);
      });
      if (this.epoch === epoch && this.active === active) this.onState(this.deliver(scene, false));
    } catch (error) {
      if (this.epoch === epoch && !(error instanceof Error && error.name === 'AbortError')) {
        this.onState('error', error instanceof Error ? error : new Error(String(error)));
        this.pendingSince = null;
        this.latest = text;
      }
    } finally {
      if (this.active === active) {
        this.active = null;
        if (this.epoch === epoch && this.latest !== text) this.arm(100);
      }
    }
  }
  deliver(value: GenerationResult, partial: boolean) {
    if (!value || ('action' in value && value.action === 'hold')) return 'held';
    if ('action' in value && value.action === 'focus') {
      if (!partial) this.onFocus(value.focusIds);
      return 'focused';
    }
    const decision = 'action' in value ? value : null;
    this.onScene(decision?.action === 'update' ? decision.scene : (value as Scene), {
      partial,
      focusIds: decision?.focusIds || [],
      ...(decision?.changedIds
        ? {
            changedIds: decision?.changedIds,
          }
        : {}),
    });
    return 'ready';
  }
  reset() {
    this.epoch++;
    this.cancel(this.timer);
    this.timer = null;
    this.active?.controller.abort();
    this.active = null;
    this.latest = '';
    this.pendingSince = null;
    this.onReset();
    this.onState('idle');
  }
}

// Consume SSE safely even when UTF-8 or event boundaries straddle chunks.
export async function consumeResponses(
  stream: ReadableStream<Uint8Array> | null,
  onDelta: (text: string) => void,
) {
  if (!stream) throw Error('The model did not return a response stream.');
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let finished = false;
  let output = '';
  function event(frame: string) {
    const data = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data || data === '[DONE]') return;
    const value = JSON.parse(data);
    if (value.type === 'response.output_text.delta') {
      output += value.delta;
      onDelta(output);
    } else if (value.type === 'response.refusal.delta')
      throw Error('The model could not diagram this request. Try rephrasing it.');
    else if (value.type === 'response.completed') finished = true;
    else if (['error', 'response.failed', 'response.incomplete'].includes(value.type))
      throw Error('The model response was interrupted or incomplete. Try again.');
  }
  try {
    for (;;) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, {
        stream: !done,
      });
      pending = pending.replace(/\r\n/g, '\n');
      let end;
      while ((end = pending.indexOf('\n\n')) >= 0) {
        const frame = pending.slice(0, end);
        pending = pending.slice(end + 2);
        event(frame);
      }
      if (done) break;
    }
    if (pending.trim()) event(pending);
    if (!finished)
      throw Error('The model connection ended before the diagram was complete. Try again.');
    return output;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
