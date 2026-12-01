import test from 'node:test';
import assert from 'node:assert/strict';
import { CursorOverlay } from '../client/cursor-overlay.ts';
import { VectorElement } from './vector-dom.ts';
import type { Scene } from '../shared/scene.ts';
import type { CanvasCamera } from '../client/camera.ts';

function presenceFixture({ hasReducedMotion = false, hasAnimationFrames = true } = {}) {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  let nowMs = 0;
  let nextFrameId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const listeners = new Map<string, () => void>();
  const preference = {
    matches: hasReducedMotion,
    addEventListener: (_: string, listener: () => void) => listeners.set('motion', listener),
    removeEventListener: () => listeners.delete('motion'),
  };
  class Element extends VectorElement {
    removeAttribute(name: string) {
      this.attributes.delete(name);
    }
  }
  globalThis.document = {
    createElementNS: (_: string, tag: string) => new Element(tag),
    documentElement: { dataset: { theme: 'light' } },
    hidden: false,
    addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
    removeEventListener: (name: string) => listeners.delete(name),
  } as unknown as Document;
  globalThis.window = {
    performance: { now: () => nowMs },
    matchMedia: () => preference,
    ...(hasAnimationFrames
      ? {
          requestAnimationFrame(callback: FrameRequestCallback) {
            frames.set(++nextFrameId, callback);
            return nextFrameId;
          },
          cancelAnimationFrame(id: number) {
            frames.delete(id);
          },
        }
      : {}),
  } as unknown as Window & typeof globalThis;
  const svg = new Element('svg');
  const camera = { current: { x: 0, y: 0, width: 1200, height: 800 } };
  const overlay = new CursorOverlay(
    svg as unknown as SVGSVGElement,
    { getBoundingClientRect: () => ({ width: 1200 }) } as HTMLElement,
    camera as CanvasCamera,
  );
  const scene: Scene = {
    type: 'freeform',
    title: 'Two ideas',
    nodes: [],
    edges: [],
    drawings: ['first', 'second'].map((id, index) => ({
      id,
      label: id,
      description: '',
      x: 100 + index * 400,
      y: 150,
      width: 300,
      height: 220,
      primitives: [],
    })),
  };
  overlay.setScene(scene);
  const advance = (durationMs: number) => {
    const endMs = nowMs + durationMs;
    while (nowMs < endMs) {
      nowMs = Math.min(endMs, nowMs + 16);
      const current = [...frames.values()];
      frames.clear();
      for (const callback of current) callback(nowMs);
    }
  };
  return {
    svg,
    overlay,
    scene,
    camera,
    frames,
    listeners,
    preference,
    advance,
    get(id: string) {
      return svg.querySelector(`[data-drawing-cursor="${id}"]`);
    },
    dispose() {
      overlay.dispose();
      globalThis.document = originalDocument;
      globalThis.window = originalWindow;
    },
  };
}

function translateX(element: VectorElement): number {
  return Number(element.getAttribute('transform')?.match(/translate\(([^ ]+)/)?.[1]);
}

test('active cursors retain their SVG identity, pulse without new activity, and glide to new targets', () => {
  const fixture = presenceFixture();
  try {
    fixture.overlay.activity({
      id: 'main',
      state: 'composing',
      scopeId: 'first',
      point: { x: 100, y: 200 },
    });
    const group = fixture.get('main');
    const glow = group.querySelector('[data-cursor-glow]');
    fixture.advance(500);
    const firstOpacity = Number(glow.getAttribute('opacity'));
    fixture.advance(500);
    assert.notEqual(
      Number(glow.getAttribute('opacity')),
      firstOpacity,
      'The active indication remains alive during a model wait',
    );
    fixture.overlay.activity({
      id: 'main',
      state: 'drawing',
      scopeId: 'first',
      point: { x: 300, y: 200 },
    });
    assert.equal(fixture.get('main'), group);
    assert.equal(group.querySelector('[data-cursor-glow]'), glow);
    assert.equal(
      translateX(group),
      100,
      'An activity event changes the target without teleporting the pointer',
    );
    fixture.advance(96);
    assert.ok(translateX(group) > 100 && translateX(group) < 300);
    fixture.advance(208);
    assert.ok(Math.abs(translateX(group) - 300) < 3);
    fixture.camera.current.x = 40;
    fixture.overlay.draw();
    assert.equal(fixture.get('main'), group);
    assert.equal(fixture.svg.getAttribute('viewBox'), '40 0 1200 800');
    assert.equal(fixture.camera.current.x, 40);
  } finally {
    fixture.dispose();
  }
});

test('refining cursors use a smaller quieter glow and inactive cursors stop pulsing while fading out', () => {
  const fixture = presenceFixture();
  try {
    for (const id of ['main', 'refine-1', 'refine-2'] as const)
      fixture.overlay.activity({ id, state: 'reviewing', scopeId: 'first' });
    fixture.advance(400);
    const mainGlow = fixture.get('main').querySelector('[data-cursor-glow]');
    for (const id of ['refine-1', 'refine-2']) {
      const group = fixture.get(id);
      const glow = group.querySelector('[data-cursor-glow]');
      assert.ok(Number(glow.getAttribute('r')) < Number(mainGlow.getAttribute('r')));
      assert.ok(Number(glow.getAttribute('opacity')) < Number(mainGlow.getAttribute('opacity')));
    }
    const leaving = fixture.get('refine-1');
    fixture.overlay.activity({ id: 'refine-1', state: 'done' });
    const pulse = leaving.getAttribute('data-cursor-pulse');
    const opacity = Number(leaving.getAttribute('opacity'));
    fixture.advance(96);
    assert.equal(leaving.getAttribute('data-cursor-pulse'), pulse);
    assert.ok(Number(leaving.getAttribute('opacity')) < opacity);
    fixture.advance(400);
    assert.equal(fixture.get('refine-1'), null);
    assert.equal(fixture.overlay.entries.has('refine-1'), false);
  } finally {
    fixture.dispose();
  }
});

test('finished drawings get one finite attention signal independent of active background work', () => {
  const fixture = presenceFixture();
  try {
    fixture.overlay.complete(['first'], 'main');
    const completion = fixture.svg.querySelector('[data-completed-drawing="first"]');
    fixture.advance(200);
    assert.equal(Number(completion.getAttribute('opacity')), 1);
    fixture.overlay.complete(['first'], 'refine-1');
    assert.equal(fixture.svg.querySelectorAll('[data-completed-drawing]').length, 1);
    assert.equal(completion.getAttribute('data-completed-by'), 'main');
    fixture.overlay.activity({ id: 'refine-1', state: 'working', scopeId: 'first' });
    assert.equal(fixture.svg.querySelector('[data-completed-drawing="first"]'), completion);
    fixture.advance(1200);
    assert.ok(
      Number(completion.getAttribute('opacity')) > 0 &&
        Number(completion.getAttribute('opacity')) < 1,
    );
    fixture.advance(700);
    assert.equal(fixture.svg.querySelector('[data-completed-drawing="first"]'), null);
    assert.equal(
      fixture.svg.hasAttribute('hidden'),
      false,
      'The active background cursor remains visible',
    );
    fixture.overlay.activity({ id: 'refine-1', state: 'done' });
    fixture.advance(500);
    assert.equal(fixture.svg.hasAttribute('hidden'), true);
  } finally {
    fixture.dispose();
  }
});

test('completion marks disappear on edits/removal and reset/dispose cancel all activity', () => {
  const fixture = presenceFixture();
  try {
    fixture.overlay.complete(['first', 'second']);
    fixture.overlay.forgetCompletions(['first']);
    assert.equal(fixture.svg.querySelector('[data-completed-drawing="first"]'), null);
    fixture.overlay.setScene({ ...fixture.scene, drawings: fixture.scene.drawings?.slice(0, 1) });
    assert.equal(fixture.svg.querySelectorAll('[data-completed-drawing]').length, 0);
    fixture.overlay.activity({ id: 'main', state: 'drawing' });
    fixture.overlay.complete(['first']);
    assert.ok(fixture.frames.size > 0);
    fixture.overlay.clear();
    assert.equal(fixture.frames.size, 0);
    assert.equal(fixture.svg.hasAttribute('hidden'), true);
    assert.equal(fixture.svg.querySelectorAll('[data-drawing-cursor]').length, 0);
    assert.equal(fixture.svg.querySelectorAll('[data-completed-drawing]').length, 0);
    fixture.overlay.dispose();
    assert.equal(fixture.listeners.size, 0);
    fixture.overlay.activity({ id: 'main', state: 'drawing' });
    fixture.overlay.complete(['first']);
    assert.equal(fixture.frames.size, 0);
  } finally {
    fixture.dispose();
  }
});

test('reduced motion keeps static emphasis, moves instantly and never starts an animation loop', () => {
  const fixture = presenceFixture({ hasReducedMotion: true });
  try {
    fixture.overlay.activity({
      id: 'main',
      state: 'drawing',
      scopeId: 'first',
      point: { x: 100, y: 200 },
    });
    const group = fixture.get('main');
    const pulse = group.getAttribute('data-cursor-pulse');
    fixture.overlay.activity({
      id: 'main',
      state: 'reviewing',
      scopeId: 'first',
      point: { x: 400, y: 200 },
    });
    assert.equal(translateX(group), 400);
    assert.equal(group.getAttribute('data-cursor-pulse'), pulse);
    assert.equal(fixture.frames.size, 0);
    fixture.overlay.activity({ id: 'main', state: 'done' });
    fixture.overlay.complete(['first'], 'refine-2');
    assert.equal(fixture.svg.hasAttribute('hidden'), false);
    assert.equal(
      fixture.svg.querySelector('[data-completed-drawing]').getAttribute('opacity'),
      '1',
    );
    fixture.advance(950);
    fixture.overlay.draw();
    assert.equal(fixture.svg.hasAttribute('hidden'), true);
    assert.equal(fixture.frames.size, 0);
  } finally {
    fixture.dispose();
  }
});

test('the no-RAF fallback stays legible in both themes and clears synchronously', () => {
  const fixture = presenceFixture({ hasAnimationFrames: false });
  try {
    fixture.overlay.activity({ id: 'main', state: 'drawing', scopeId: 'first' });
    const group = fixture.get('main');
    const pointer = group.querySelector('[data-cursor-pointer]');
    const lightPaper = pointer.getAttribute('stroke');
    fixture.overlay.theme = 'dark';
    fixture.overlay.draw();
    assert.equal(fixture.get('main'), group);
    assert.notEqual(pointer.getAttribute('stroke'), lightPaper);
    assert.equal(group.getAttribute('opacity'), '1');
    fixture.overlay.activity({ id: 'main', state: 'done' });
    assert.equal(fixture.get('main'), null);
    fixture.overlay.clear();
    assert.equal(fixture.svg.hasAttribute('hidden'), true);
  } finally {
    fixture.dispose();
  }
});

test('the active main painter appears before the first freeform primitive arrives', () => {
  const fixture = presenceFixture();
  try {
    fixture.overlay.setScene({ title: '', type: 'flow', nodes: [], edges: [] });
    fixture.overlay.activity({ id: 'main', state: 'composing' });
    fixture.advance(240);
    assert.equal(fixture.svg.hasAttribute('hidden'), false);
    assert.equal(fixture.get('main').getAttribute('data-cursor-active'), 'true');
    assert.ok(Number(fixture.get('main').getAttribute('opacity')) > 0.8);
    fixture.overlay.clear();
    assert.equal(fixture.svg.hasAttribute('hidden'), true);
  } finally {
    fixture.dispose();
  }
});

test('coincident painter chips keep stable separate lanes and the main painter stays on top', () => {
  const fixture = presenceFixture();
  try {
    const point = { x: 200, y: 250 };
    fixture.overlay.activity({ id: 'main', state: 'composing', scopeId: 'first', point });
    const main = fixture.get('main');
    const mainTop = main.querySelector('[data-cursor-label]').getAttribute('y');
    fixture.overlay.activity({ id: 'refine-1', state: 'reviewing', scopeId: 'first', point });
    fixture.overlay.activity({ id: 'refine-2', state: 'repairing', scopeId: 'first', point });
    fixture.advance(400);
    const labels = ['main', 'refine-1', 'refine-2'].map((id) =>
      fixture.get(id).querySelector('[data-cursor-label]'),
    );
    for (let index = 1; index < labels.length; index++) {
      const previousBottom =
        Number(labels[index - 1].getAttribute('y')) +
        Number(labels[index - 1].getAttribute('height'));
      assert.ok(previousBottom < Number(labels[index].getAttribute('y')));
    }
    assert.equal(main.querySelector('[data-cursor-label]').getAttribute('y'), mainTop);
    assert.equal(fixture.svg.querySelector('[data-cursor-layer]').children.at(-1), main);
    for (const id of ['main', 'refine-1', 'refine-2'])
      assert.equal(fixture.get(id).getAttribute('transform'), 'translate(200 250)');
  } finally {
    fixture.dispose();
  }
});
