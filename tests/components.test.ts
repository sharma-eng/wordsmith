import test from 'node:test';
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Drawing, Primitive } from '../shared/scene.ts';
import type { ReusableComponent } from '../shared/components.ts';
import {
  componentLimits,
  validateComponentManifests,
  validateComponentParts,
} from '../shared/components.ts';
import { createComponentDecisionSchema } from '../shared/component-schema.ts';
import { ComponentMemory } from '../client/component-memory.ts';
import { componentManifest, resolveDrawingComponents } from '../client/component-reuse.ts';
import {
  freeformPrimitiveSchema,
  partialFreeformDecision,
  validateFreeformDrawing,
  validateFreeformScene,
} from '../client/freeform.ts';

function primitive(id: string, kind: string, changes: Partial<Primitive> = {}): Primitive {
  return {
    id,
    kind,
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    path: '',
    text: '',
    fill: '#cb6545',
    stroke: 'none',
    strokeWidth: 0,
    opacity: 1,
    fontSize: 20,
    fontFamily: 'sans',
    rotation: 0,
    motion: 'none',
    ...changes,
  };
}

function boat(id = 'boat'): Drawing {
  return {
    id,
    label: 'Two red sails',
    description: 'A sailboat with exactly two red sails attached to a mast.',
    x: 20,
    y: 20,
    width: 400,
    height: 300,
    primitives: [
      primitive('mast', 'rect', { x: 100, y: 40, width: 8, height: 180, fill: '#303b40' }),
      primitive('left-sail', 'path', { path: 'M 100 50 L 30 190 L 100 190 Z' }),
      primitive('right-sail', 'path', { path: 'M 110 50 L 230 190 L 110 190 Z' }),
      primitive('caption', 'text', {
        x: 35,
        y: 260,
        width: 320,
        text: 'Exactly 2 red sails',
        fill: '#303b40',
      }),
    ],
    parts: [
      {
        id: 'sails',
        name: 'Two red sails',
        description: 'Both red sail contours, with their count and colors unchanged.',
        x: 20,
        y: 40,
        width: 230,
        height: 170,
        primitive_ids: ['left-sail', 'right-sail'],
      },
    ],
  };
}

function drawingWithReferences(primitives: unknown[], parts: unknown = []): unknown {
  return {
    id: 'new-composition',
    label: 'Reused composition',
    description: 'Independent translated copies of approved geometry.',
    x: 0,
    y: 0,
    width: 1000,
    height: 500,
    primitives,
    parts,
  };
}

function reference(component: ReusableComponent, id = 'copy', x = 0, y = 0) {
  return { id, kind: 'reuse', component_id: component.id, x, y };
}

async function rememberedBoat(): Promise<{
  memory: ComponentMemory;
  whole: ReusableComponent;
  part: ReusableComponent;
}> {
  const memory = new ComponentMemory();
  await memory.ready;
  await memory.rememberReviewed(boat(), 1);
  const templates = [...memory.snapshot().values()];
  const whole = templates.find((component) => !component.sourcePartId);
  const part = templates.find((component) => component.sourcePartId === 'sails');
  assert.ok(whole);
  assert.ok(part);
  return { memory, whole, part };
}

test('reuse preserves canonical geometry, all factual text, colors and counts while instances remain independent', async () => {
  const { memory, whole } = await rememberedBoat();
  try {
    const frozen = memory.snapshot([whole.id]);
    const raw = drawingWithReferences([reference(whole, 'first'), reference(whole, 'second', 500)]);
    const resolved = resolveDrawingComponents(raw, frozen);
    assert.equal(resolved.primitives.length, 8);
    for (let index = 0; index < whole.primitives.length; index++) {
      const source = whole.primitives[index];
      const first = resolved.primitives[index];
      const second = resolved.primitives[index + whole.primitives.length];
      assert.deepEqual({ ...first, id: source.id }, source);
      assert.deepEqual({ ...second, id: source.id, x: second.x - 500 }, source);
      assert.notEqual(first.id, second.id);
      assert.match(first.id, /^[A-Za-z0-9_-]{1,80}$/);
    }
    assert.deepEqual(
      resolved.primitives.filter((p) => p.kind === 'text').map((p) => p.text),
      ['Exactly 2 red sails', 'Exactly 2 red sails'],
    );
    assert.equal(
      resolved.primitives.filter((p) => p.kind === 'path' && p.fill === '#cb6545').length,
      4,
    );
    assert.deepEqual(
      resolveDrawingComponents(raw, frozen),
      resolved,
      'A streamed reference gets stable expanded IDs',
    );
    resolved.primitives[1].fill = '#ffffff';
    assert.equal(resolved.primitives[5].fill, '#cb6545');
    assert.equal(frozen.get(whole.id)?.primitives[1].fill, '#cb6545');
    const literal = boat('literal');
    assert.deepEqual(
      resolveDrawingComponents(literal, new Map()),
      validateFreeformDrawing(literal),
    );
  } finally {
    memory.dispose();
  }
});

test('explicit reviewed parts use translated local bounds and reference-level part groups expand safely', async () => {
  const { memory, part } = await rememberedBoat();
  try {
    assert.equal(part.primitives.length, 2);
    assert.equal(part.primitives[0].x, -20);
    assert.equal(part.primitives[0].y, -40);
    assert.equal(part.primitives[0].path, boat().primitives[1].path);
    const resolved = resolveDrawingComponents(
      drawingWithReferences(
        [reference(part, 'sails-copy', 100, 40)],
        [
          {
            id: 'new-sails',
            name: 'Both sails',
            description: 'The same two sails.',
            x: 100,
            y: 40,
            width: part.width,
            height: part.height,
            primitive_ids: ['sails-copy'],
          },
        ],
      ),
      memory.snapshot(),
    );
    assert.equal(resolved.parts?.[0].primitive_ids.length, 2);
    assert.deepEqual(
      resolved.parts?.[0].primitive_ids,
      resolved.primitives.map((p) => p.id),
    );
    assert.equal(resolved.primitives[0].x, 80);
    const changed = boat('repaired');
    changed.parts!.push({
      id: 'bad-boundary',
      name: 'Stale group',
      description: 'The old group no longer contains its geometry.',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      primitive_ids: ['right-sail'],
    });
    await memory.rememberReviewed(changed, 1);
    assert.ok(
      [...memory.snapshot().values()].some(
        (component) => component.sourceScopeId === 'repaired' && !component.sourcePartId,
      ),
    );
    assert.ok(
      ![...memory.snapshot().values()].some(
        (component) => component.sourcePartId === 'bad-boundary',
      ),
    );
  } finally {
    memory.dispose();
  }
});

test('streaming an existing reuse instance preserves unrelated earlier primitives until the complete scope arrives', async () => {
  const { memory, whole } = await rememberedBoat();
  try {
    const templates = memory.snapshot();
    const resolve = (drawing: Drawing) => resolveDrawingComponents(drawing, templates);
    const instance = reference(whole, 'same-copy');
    const unrelated = primitive('unrelated-caption', 'text', {
      x: 500,
      y: 300,
      width: 350,
      text: 'Leave this fact intact',
      fill: '#303b40',
    });
    const priorDrawing = resolveDrawingComponents(
      drawingWithReferences([instance, unrelated]),
      templates,
    );
    const previous = validateFreeformScene({
      title: 'A meeting',
      type: 'freeform',
      drawings: [priorDrawing],
    });
    const stream =
      '{"action":"update","title":"A meeting","drawings":[{"id":"new-composition","x":0,"y":0,"width":1000,"height":500,"primitives":[' +
      JSON.stringify({ ...instance, x: 30 }) +
      ',';
    const preview = partialFreeformDecision(stream, previous, resolve);
    assert.equal(preview?.action, 'update');
    if (preview?.action !== 'update') throw Error('The reference did not stream.');
    assert.ok(
      preview.scene.drawings?.[0].primitives.some(
        (mark) => mark.id === unrelated.id && mark.text === unrelated.text,
      ),
    );
    assert.equal(preview.scene.drawings?.[0].primitives.length, whole.primitives.length + 1);
    assert.equal(
      preview.scene.drawings?.[0].primitives.find((mark) => mark.id.startsWith('reuse_'))?.x,
      whole.primitives[0].x + 30,
    );
  } finally {
    memory.dispose();
  }
});

test('reuse references reject absent versions, unsupported overrides, repeated IDs and malformed geometry', async () => {
  const { memory, whole } = await rememberedBoat();
  try {
    const frozen = memory.snapshot();
    const resolve = (item: unknown) =>
      resolveDrawingComponents(drawingWithReferences([item]), frozen);
    assert.throws(
      () => resolve({ ...reference(whole), component_id: 'missing' }),
      /missing|offered/,
    );
    for (const override of [
      { scale: 2 },
      { fill: '#ffffff' },
      { text: 'One blue sail' },
      { width: 50 },
    ]) {
      assert.throws(
        () => resolve({ ...reference(whole), ...override }),
        /only support translation/,
      );
    }
    assert.throws(() => resolve({ ...reference(whole), x: Infinity }), /geometry/);
    assert.throws(() => resolve({ ...reference(whole), kind: 'path' }), /kind=reuse/);
    assert.throws(() => resolve({ ...reference(whole), x: 900 }), /fit/);
    assert.throws(
      () =>
        resolveDrawingComponents(
          drawingWithReferences([reference(whole), reference(whole)]),
          frozen,
        ),
      /repeats/,
    );
    const mismatched = new Map([[whole.id, { ...whole, id: 'different-revision' }]]);
    assert.throws(
      () => resolveDrawingComponents(drawingWithReferences([reference(whole)]), mismatched),
      /immutable revision/,
    );
    const badPrimitive = new Map([
      [whole.id, { ...whole, primitives: [{ ...whole.primitives[0], kind: 'script' }] }],
    ]);
    assert.throws(() =>
      resolveDrawingComponents(drawingWithReferences([reference(whole)]), badPrimitive),
    );
  } finally {
    memory.dispose();
  }
});

test('expanded references obey drawing and scene budgets', async () => {
  const memory = new ComponentMemory();
  try {
    const source = boat('many');
    source.parts = [];
    source.primitives = Array.from({ length: 80 }, (_, index) =>
      primitive('mark-' + index, 'rect', { width: 10, height: 10 }),
    );
    await memory.rememberReviewed(source, 1);
    const component = [...memory.snapshot().values()][0];
    assert.throws(
      () =>
        resolveDrawingComponents(
          drawingWithReferences([
            reference(component, 'first'),
            reference(component, 'second', 500),
          ]),
          memory.snapshot(),
        ),
      /vector budget/,
    );
    const resolved = resolveDrawingComponents(
      drawingWithReferences([reference(component)]),
      memory.snapshot(),
    );
    assert.throws(
      () =>
        validateFreeformScene({
          title: 'Overflow',
          type: 'freeform',
          drawings: Array.from({ length: 9 }, (_, index) => ({
            ...resolved,
            id: 'drawing-' + index,
          })),
        }),
      /vector budget/,
    );
  } finally {
    memory.dispose();
  }
});

test('pending promotions stop after correction, clear, disposal or a newer accepted revision', async () => {
  const memory = new ComponentMemory();
  await memory.ready;
  const pending = memory.rememberReviewed(boat(), 1);
  memory.invalidateScope('boat');
  await pending;
  assert.equal(memory.count, 0);
  const cleared = memory.rememberReviewed(boat(), 2);
  await memory.clear();
  await cleared;
  assert.equal(memory.count, 0);
  const old = memory.rememberReviewed(boat(), 2);
  const current = memory.rememberReviewed({ ...boat(), label: 'Corrected two sails' }, 3);
  await Promise.all([old, current]);
  assert.ok([...memory.snapshot().values()].every((component) => component.sourceVersion === 3));
  await memory.rememberReviewed(boat(), 1);
  assert.ok([...memory.snapshot().values()].every((component) => component.sourceVersion === 3));
  const disposed = memory.rememberReviewed(boat('new'), 1);
  memory.dispose();
  await disposed;
  assert.equal(memory.count, 0);
});

test('pinned snapshots are immutable, isolated from callers and remain usable after memory invalidation', async () => {
  const { memory, whole } = await rememberedBoat();
  try {
    const snapshot = memory.snapshot([whole.id]);
    const stored = snapshot.get(whole.id);
    assert.ok(stored);
    assert.throws(() => {
      stored.primitives[0].fill = '#ffffff';
    }, TypeError);
    assert.throws(() => stored.primitives.push(stored.primitives[0]), TypeError);
    memory.invalidateScope('boat');
    assert.equal(memory.count, 0);
    assert.equal(
      resolveDrawingComponents(drawingWithReferences([reference(whole)]), snapshot).primitives
        .length,
      4,
    );
    const source = boat('immutable-source');
    const promoting = memory.rememberReviewed(source, 1);
    source.primitives[1].fill = '#ffffff';
    source.parts![0].primitive_ids.length = 0;
    await promoting;
    assert.ok(
      [...memory.snapshot().values()].every((component) =>
        component.primitives.every((p) => p.id !== 'left-sail' || p.fill === '#cb6545'),
      ),
    );
  } finally {
    memory.dispose();
  }
});

test('candidate retrieval and worker manifests are compact, bounded and leave unrelated ideas freeform', async () => {
  const { memory } = await rememberedBoat();
  try {
    const candidates = memory.candidates('A second boat with the same two red sails.', 2);
    assert.equal(candidates.length, 2);
    assert.ok(candidates.every((candidate) => candidate.primitive_count > 0));
    assert.deepEqual(validateComponentManifests(candidates), candidates);
    assert.equal(memory.candidates('A database executing a SQL transaction').length, 0);
    assert.equal(memory.candidates('Reuse that illustration', 0).length, 0);
    assert.equal(memory.candidates('').length, 0);
    assert.ok(
      candidates.some((candidate) =>
        candidate.facts.some((fact) => fact.includes('Exactly 2 red sails')),
      ),
    );
    const schema = createComponentDecisionSchema(candidates, freeformPrimitiveSchema);
    const drawing = schema.properties.drawings.items;
    assert.equal(drawing.properties.parts.maxItems, 8);
    assert.ok(drawing.required.includes('parts'));
    assert.equal(drawing.additionalProperties, false);
    const choices = drawing.properties.primitives.items;
    assert.ok('anyOf' in choices);
    if ('anyOf' in choices) {
      assert.deepEqual(
        choices.anyOf[1].properties.component_id.enum,
        candidates.map((candidate) => candidate.id),
      );
    }
    const literal = createComponentDecisionSchema([], freeformPrimitiveSchema);
    assert.deepEqual(
      literal.properties.drawings.items.properties.primitives.items,
      freeformPrimitiveSchema,
    );
    assert.throws(
      () => validateComponentManifests(Array.from({ length: 9 }, () => candidates[0])),
      /Too many/,
    );
    assert.throws(
      () => validateComponentManifests([{ ...candidates[0], primitive_count: 1.5 }]),
      /primitive count/,
    );
    assert.throws(
      () => validateComponentManifests([{ ...candidates[0], facts: ['x'.repeat(241)] }]),
      /text/,
    );
    assert.throws(() => validateComponentManifests([candidates[0], candidates[0]]), /unique/);
  } finally {
    memory.dispose();
  }
});

test('parts reject dangling IDs, invalid metadata and unbounded groups without changing parent vectors', () => {
  const source = boat();
  const part = source.parts![0];
  assert.throws(
    () =>
      validateComponentParts([{ ...part, primitive_ids: ['missing'] }], source.primitives, source),
    /missing/,
  );
  assert.throws(
    () =>
      validateComponentParts(
        [{ ...part, primitive_ids: ['mast', 'mast'] }],
        source.primitives,
        source,
      ),
    /repeated/,
  );
  assert.throws(
    () => validateComponentParts([{ ...part, x: 399 }], source.primitives, source),
    /inside/,
  );
  assert.throws(() => validateComponentParts([part, part], source.primitives, source), /unique/);
  assert.throws(
    () =>
      validateComponentParts(
        Array.from({ length: 9 }, () => part),
        source.primitives,
        source,
      ),
    /eight/,
  );
  assert.deepEqual(validateComponentParts(undefined, source.primitives, source), []);
});

test('offered components retain every exact label and color, or are excluded rather than truncating facts', async () => {
  const memory = new ComponentMemory();
  try {
    const source = boat('long-label');
    source.height = 1000;
    source.primitives[3].text = 'fact-'.repeat(48);
    await memory.rememberReviewed(source, 1);
    assert.equal(
      memory.count,
      1,
      'The sail group remains eligible, but the long protected caption cannot be hidden',
    );
    assert.ok(
      [...memory.snapshot().values()].every((component) => component.sourcePartId === 'sails'),
    );
    const palette = boat('palette');
    palette.parts = [];
    palette.primitives = Array.from({ length: 50 }, (_, index) =>
      primitive('color-' + index, 'rect', {
        width: 10,
        height: 10,
        fill: '#' + (index + 1).toString(16).padStart(6, '0'),
        stroke: '#' + (index + 100).toString(16).padStart(6, '0'),
      }),
    );
    await memory.rememberReviewed(palette, 1);
    const remembered = [...memory.snapshot().values()].find(
      (component) => component.sourceScopeId === 'palette',
    );
    assert.ok(remembered);
    const manifest = componentManifest(remembered);
    for (const color of palette.primitives.flatMap((primitive) => [
      primitive.fill,
      primitive.stroke,
    ])) {
      assert.ok(manifest.facts.join(' ').includes(color));
    }
    assert.ok(manifest.facts.every((fact) => fact.length <= componentLimits.factLength));
    const hiddenLabels = {
      ...remembered,
      primitives: Array.from({ length: 8 }, (_, index) =>
        primitive('label-' + index, 'text', {
          text: 'Protected label ' + index,
          x: 20,
          y: 50,
          width: 300,
        }),
      ),
    };
    assert.throws(() => componentManifest(hiddenLabels), /factual constraints/);
    const fullBrief = {
      ...remembered,
      description:
        'Meeting context. '.repeat(35) + 'Exactly two sails; never reinterpret them as three.',
    };
    const briefOnly = {
      ...fullBrief,
      primitives: [primitive('one', 'rect', { width: 20, height: 20 })],
    };
    const fullManifest = componentManifest(briefOnly);
    assert.ok(fullManifest.description.length < fullBrief.description.length);
    const reconstructedBrief = fullManifest.facts
      .filter((fact) => fact.startsWith('Semantic brief: '))
      .map((fact) => fact.slice('Semantic brief: '.length))
      .join('');
    assert.equal(reconstructedBrief, fullBrief.description);
  } finally {
    memory.dispose();
  }
});

interface FakeRequest<Result> {
  result: Result;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onupgradeneeded?: (() => void) | null;
  onblocked?: (() => void) | null;
}

function installStorage(t: TestContext, initial: unknown[]) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const rows = new Map<string, unknown>();
  initial.forEach((value, index) => {
    const id =
      value && typeof value === 'object' && 'id' in value ? String(value.id) : 'invalid-' + index;
    rows.set(id, structuredClone(value));
  });
  const metadataRows = new Map<string, unknown>();
  const database = {
    close() {},
    createObjectStore() {},
    transaction() {
      let pendingRequests = 0;
      let isFinished = false;
      function complete() {
        queueMicrotask(() => {
          if (!pendingRequests && !isFinished) {
            isFinished = true;
            transaction.oncomplete?.();
          }
        });
      }
      function requestFor<Result>(result: Result): FakeRequest<Result> {
        pendingRequests++;
        const request: FakeRequest<Result> = { result, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          if (isFinished) return;
          request.onsuccess?.();
          pendingRequests--;
          complete();
        });
        return request;
      }
      const transaction = {
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        abort() {
          isFinished = true;
          queueMicrotask(() => transaction.onabort?.());
        },
        objectStore(name: string) {
          const selected = name === 'metadata' ? metadataRows : rows;
          return {
            getAll(_query: unknown, limit: number) {
              return requestFor(structuredClone([...selected.values()].slice(0, limit)));
            },
            get(id: string) {
              return requestFor(structuredClone(selected.get(id)));
            },
            clear() {
              selected.clear();
            },
            put(value: { id: string }) {
              selected.set(value.id, structuredClone(value));
            },
          };
        },
      };
      complete();
      return transaction;
    },
  };
  const factory = {
    open() {
      const request: FakeRequest<typeof database> = {
        result: database,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  } as unknown as IDBFactory;
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  });
  return rows;
}

test('browser storage restores only validated fingerprint-matched components and clear removes stored data', async (t) => {
  const { memory: initial, whole } = await rememberedBoat();
  initial.dispose();
  const changed = structuredClone(whole);
  changed.primitives[0].fill = '#ffffff';
  const rows = installStorage(t, [
    { id: whole.id, component: whole, savedAt: 1 },
    { id: 'mismatch', component: changed, savedAt: 2 },
    {
      id: 'untrusted',
      component: { ...whole, id: 'untrusted', primitives: [{ kind: 'script' }] },
      savedAt: 3,
    },
    { id: 'edited-fingerprint', component: { ...changed, id: 'edited-fingerprint' }, savedAt: 4 },
    null,
  ]);
  const memory = new ComponentMemory();
  try {
    await memory.ready;
    assert.equal(memory.count, 1);
    assert.equal(memory.snapshot().get(whole.id)?.primitives[0].fill, '#303b40');
    await memory.clear();
    assert.equal(rows.size, 0);
  } finally {
    memory.dispose();
  }
});

test('a stale separate tab cannot restore component entries after a durable clear, even without BroadcastChannel', async (t) => {
  const { memory: initial, whole } = await rememberedBoat();
  initial.dispose();
  const rows = installStorage(t, [{ id: whole.id, component: whole, savedAt: 1 }]);
  const first = new ComponentMemory();
  const observedEpochs: number[] = [];
  const olderTab = new ComponentMemory(() => observedEpochs.push(olderTab.clearEpoch));
  try {
    await Promise.all([first.ready, olderTab.ready]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(first.count, 1);
    assert.equal(olderTab.count, 1);
    await first.clear();
    assert.equal(rows.size, 0);
    assert.equal(first.clearEpoch, 1);
    assert.equal(
      olderTab.count,
      1,
      'This simulated suspended tab has missed the clear notification',
    );
    await olderTab.rememberReviewed(boat(), 1);
    assert.equal(
      rows.size,
      0,
      'The transactional epoch check rejects all pre-clear component entries',
    );
    assert.equal(olderTab.count, 0);
    assert.equal(olderTab.clearEpoch, 1);
    assert.ok(observedEpochs.includes(1));
    const reopened = new ComponentMemory();
    await reopened.ready;
    assert.equal(reopened.count, 0);
    assert.equal(reopened.clearEpoch, 1);
    reopened.dispose();
  } finally {
    first.dispose();
    olderTab.dispose();
  }
});

test('component memory remains bounded in both entry count and serialized bytes', async () => {
  const memory = new ComponentMemory();
  try {
    for (let index = 0; index < 35; index++) {
      await memory.rememberReviewed({ ...boat('boat-' + index), parts: [] }, 1);
    }
    assert.equal(memory.count, componentLimits.templates);
    await memory.clear();
    const longPath = 'M 0 0' + ' '.repeat(3900) + 'L 10 10';
    for (let index = 0; index < 8; index++) {
      const source = boat('large-' + index);
      source.parts = [];
      source.primitives = Array.from({ length: 35 }, (_, primitiveIndex) =>
        primitive('shape-' + primitiveIndex, 'path', { path: longPath }),
      );
      await memory.rememberReviewed(source, 1);
    }
    assert.ok(memory.count < 8);
    assert.ok(
      new TextEncoder().encode(JSON.stringify([...memory.snapshot().values()])).byteLength <
        componentLimits.bytes,
    );
  } finally {
    memory.dispose();
  }
});
