import test from 'node:test';
import assert from 'node:assert/strict';
import { Graphics, GraphicsPath } from 'pixi.js';
import {
  freeformPrimitiveSchema,
  freeformLimits,
  freeformDrawingSchema,
  freeformDecisionSchema,
  freeformRefinementSchema,
  validateFreeformPrimitive,
  validateFreeformDrawing,
  validateFreeformScene,
  applyFreeformDecision,
  partialFreeformDecision,
  applyRefinementDrawing,
  freeformPositions,
  renderFreeformDrawing,
} from '../client/freeform.ts';
import { installVectorDOM, serializeVector } from './vector-dom.ts';

const mark = (id, kind, extras = {}) => ({
  id,
  kind,
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  path: '',
  text: '',
  fill: 'none',
  stroke: '#2c2b27',
  strokeWidth: 1.5,
  opacity: 1,
  fontSize: 18,
  fontFamily: 'sans',
  rotation: 0,
  motion: 'none',
  ...extras,
});
const mountain = () => ({
  id: 'mountain',
  label: 'An idea becoming a landscape',
  description: 'The mountain is the main idea. A sun sits above it.',
  x: 80,
  y: 120,
  width: 500,
  height: 300,
  primitives: [
    mark('sun', 'ellipse', {
      x: 390,
      y: 70,
      width: 65,
      height: 65,
      fill: '#dd9a4d',
      stroke: 'none',
      motion: 'pulse',
    }),
    mark('ridge', 'path', {
      path: 'M 20 240 L 150 75 L 240 190 Q 300 90 350 175 L 480 240 Z',
      fill: '#d9e5d6',
      stroke: '#709074',
    }),
    mark('caption', 'text', {
      x: 25,
      y: 280,
      width: 440,
      text: 'A mountain, not a predefined diagram',
      fontFamily: 'serif',
      fontSize: 24,
      fill: '#30362f',
      stroke: 'none',
    }),
  ],
});
const empty = () => validateFreeformScene({ title: '', type: 'freeform', drawings: [] });
const decision = (drawings) => ({
  action: 'update',
  title: 'A picture taking shape',
  drawings,
  remove_ids: [],
  focus_ids: drawings.map((d) => d.id),
});
const sceneWithMountain = () => applyFreeformDecision(decision([mountain()]), empty()).scene;

test('freeform strict schemas use required bounded declarative fields without executable content', () => {
  for (const schema of [
    freeformPrimitiveSchema,
    freeformDrawingSchema,
    freeformDecisionSchema,
    freeformRefinementSchema,
  ]) {
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(new Set(schema.required), new Set(Object.keys(schema.properties)));
  }
  assert.deepEqual(freeformPrimitiveSchema.properties.kind.enum, [
    'rect',
    'ellipse',
    'path',
    'text',
  ]);
  assert.deepEqual(Object.keys(freeformDrawingSchema.properties), [
    'id',
    'x',
    'y',
    'width',
    'height',
    'primitives',
    'label',
    'description',
  ]);
  assert.deepEqual(validateFreeformDrawing(mountain()), mountain());
  const scene = sceneWithMountain();
  assert.equal(scene.type, 'freeform');
  assert.equal(scene.nodes[0].id, 'mountain');
  assert.equal(scene.nodes[0].label, mountain().label);
  assert.deepEqual(scene.edges, []);
});

test('strict provider schemas require explicit plain colors while the validator keeps safe older-color compatibility', () => {
  for (const schema of [
    freeformDecisionSchema.properties.drawings.items.properties.primitives.items,
    freeformRefinementSchema.properties.primitives.items,
  ])
    for (const name of ['fill', 'stroke']) {
      const pattern = new RegExp(schema.properties[name].pattern);
      for (const color of ['none', '#123456', '#ABCdef'])
        assert.equal(pattern.test(color), true, color);
      for (const color of [
        '',
        '#abc',
        'black',
        'white',
        'transparent',
        'rgb(1,2,3)',
        'red',
        'url(x)',
      ])
        assert.equal(pattern.test(color), false, color);
    }
  assert.equal(
    validateFreeformPrimitive(
      mark('old-rgb', 'rect', { width: 20, height: 20, fill: 'rgb(1,2,3)' }),
    ).fill,
    '#010203',
  );
});

test('main updates merge changed scopes, preserve untouched objects and remove only explicit scope IDs', () => {
  const first = sceneWithMountain(),
    drawing = { ...mountain(), id: 'second-landscape', x: 700 };
  const second = applyFreeformDecision(decision([drawing]), first);
  assert.equal(second.scene.drawings.length, 2);
  assert.deepEqual(second.scene.drawings[0], first.drawings[0]);
  assert.deepEqual(second.changedIds, ['second-landscape']);
  const correction = {
    ...mountain(),
    primitives: mountain().primitives.map((p) => (p.id === 'sun' ? { ...p, fill: '#cb4b31' } : p)),
  };
  const third = applyFreeformDecision(decision([correction]), second.scene);
  assert.deepEqual(third.changedIds, ['mountain']);
  assert.equal(third.scene.drawings[1].id, 'second-landscape');
  const removed = applyFreeformDecision({ ...decision([]), remove_ids: ['mountain'] }, third.scene);
  assert.deepEqual(removed.changedIds, ['mountain']);
  assert.deepEqual(
    removed.scene.drawings.map((d) => d.id),
    ['second-landscape'],
  );
  assert.equal(
    applyFreeformDecision({ ...decision([]), action: 'hold' }, third.scene).action,
    'hold',
  );
  assert.deepEqual(
    applyFreeformDecision(
      { ...decision([]), action: 'focus', focus_ids: ['mountain', 'missing'] },
      third.scene,
    ),
    { action: 'focus', focusIds: ['mountain'], changedIds: [] },
  );
  assert.throws(() =>
    applyFreeformDecision({ ...decision([mountain()]), remove_ids: ['mountain'] }, first),
  );
});

test('the first complete primitive paints while its drawing array and whole response remain unclosed', () => {
  const serialized = JSON.stringify(decision([mountain()]));
  const first = JSON.stringify(mountain().primitives[0]),
    end = serialized.indexOf(first) + first.length;
  const prefix = serialized.slice(0, end);
  assert.throws(() => JSON.parse(prefix));
  assert.ok(prefix.endsWith('}'));
  assert.ok(!prefix.endsWith(']}'));
  assert.ok(!prefix.includes('"remove_ids"'));
  const next = partialFreeformDecision(prefix, empty());
  assert.equal(next.action, 'update');
  assert.equal(next.partial, true);
  assert.equal(next.scene.drawings.length, 1);
  assert.equal(next.scene.drawings[0].primitives.length, 1);
  assert.equal(next.scene.drawings[0].primitives[0].id, 'sun');
  const beforePrimitiveCloses = serialized.slice(0, end - 1);
  assert.equal(partialFreeformDecision(beforePrimitiveCloses, empty()), null);
});

test('geometry-first streaming paints before label and description without weakening final metadata validation', () => {
  const drawing = mountain(),
    geometryFirst = {
      id: drawing.id,
      x: drawing.x,
      y: drawing.y,
      width: drawing.width,
      height: drawing.height,
      primitives: drawing.primitives,
      label: drawing.label,
      description: drawing.description,
    };
  const serialized = JSON.stringify(decision([geometryFirst])),
    first = JSON.stringify(drawing.primitives[0]),
    end = serialized.indexOf(first) + first.length,
    prefix = serialized.slice(0, end);
  assert.equal(prefix.includes('"label"'), false);
  assert.equal(prefix.includes('"description"'), false);
  assert.throws(() => JSON.parse(prefix));
  const fresh = partialFreeformDecision(prefix, empty());
  assert.equal(fresh.scene.drawings[0].primitives.length, 1);
  assert.equal(fresh.scene.drawings[0].label, 'Drawing');
  assert.equal(fresh.scene.drawings[0].description, '');
  assert.equal(
    fresh.scene.drawings[0].primitives.some((p) => p.kind === 'text'),
    false,
    'Provisional scope metadata cannot fabricate visible words',
  );
  const changed = {
      ...geometryFirst,
      primitives: geometryFirst.primitives.map((p) =>
        p.id === 'sun' ? { ...p, fill: '#cb4b31' } : p,
      ),
    },
    changedText = JSON.stringify(decision([changed])),
    changedFirst = JSON.stringify(changed.primitives[0]);
  const prior = partialFreeformDecision(
    changedText.slice(0, changedText.indexOf(changedFirst) + changedFirst.length),
    sceneWithMountain(),
  );
  assert.equal(prior.scene.drawings[0].label, drawing.label);
  assert.equal(prior.scene.drawings[0].description, drawing.description);
  assert.equal(prior.scene.drawings[0].primitives.length, 3);
  assert.equal(prior.scene.drawings[0].primitives[0].fill, '#cb4b31');
  const incomplete = {
    id: drawing.id,
    x: drawing.x,
    y: drawing.y,
    width: drawing.width,
    height: drawing.height,
    primitives: drawing.primitives,
  };
  assert.throws(() => validateFreeformDrawing(incomplete));
  assert.throws(() =>
    validateFreeformScene({ title: '', type: 'freeform', drawings: [incomplete] }),
  );
  assert.throws(() => applyFreeformDecision(decision([incomplete]), empty()));
  assert.equal(
    partialFreeformDecision(JSON.stringify(decision([incomplete])), empty()),
    null,
    'A completed but invalid drawing is not accepted as a provisional prefix',
  );
  assert.deepEqual(
    applyFreeformDecision(decision([geometryFirst]), empty()).scene.drawings[0],
    drawing,
  );
});

test('fragmented JSON handles braces and escaped strings and does not erase unfinished past primitives', () => {
  const drawing = mountain();
  drawing.primitives[0] = mark('sun', 'text', {
    x: 20,
    y: 40,
    width: 450,
    fill: '#2c2b27',
    stroke: 'none',
    text: 'A quote: "drawings": [{ and a brace }',
  });
  const serialized = JSON.stringify(decision([drawing])),
    first = JSON.stringify(drawing.primitives[0]),
    end = serialized.indexOf(first) + first.length;
  const next = partialFreeformDecision(serialized.slice(0, end), empty());
  assert.equal(next.scene.drawings[0].primitives[0].text, drawing.primitives[0].text);
  const corrected = mountain();
  corrected.primitives[0].fill = '#cb4b31';
  const change = JSON.stringify(decision([corrected])),
    firstChange = JSON.stringify(corrected.primitives[0]),
    cut = change.indexOf(firstChange) + firstChange.length;
  const partial = partialFreeformDecision(change.slice(0, cut), sceneWithMountain());
  assert.equal(
    partial.scene.drawings[0].primitives.length,
    3,
    'Old facts remain until the complete main scope replacement is committed',
  );
  assert.equal(
    partial.scene.drawings[0].primitives.find((p) => p.id === 'caption').text,
    mountain().primitives[2].text,
  );
  assert.equal(
    partialFreeformDecision('{"action":"hold","title":"x","drawings":[', sceneWithMountain()),
    null,
  );
});

test('paths support actual freeform commands, relative geometry and arcs accepted by native Pixi', () => {
  const paths = [
    'M 20 20 H 100 V 100 L 20 100 z',
    'm 20 20 h 80 v 80 l -80 0 z',
    'M20 100 C40 20 100 20 120 100 S200 180 220 100 Q250 40 280 100 T340 100',
    'M 100 100 A 70 50 30 0 1 200 140',
    'M 100 100 a 40 40 0 1 0 80 0 a 40 40 0 1 0 -80 0',
    'M2e1 2E1 L1e2 100 20 100 Z',
  ];
  for (const path of paths) {
    const primitive = validateFreeformPrimitive(mark('free-path', 'path', { path }), {
      width: 500,
      height: 300,
    });
    const g = new Graphics();
    g.path(new GraphicsPath(primitive.path)).stroke({
      color: primitive.stroke,
      width: primitive.strokeWidth,
    });
    const b = g.getLocalBounds();
    assert.ok([b.x, b.y, b.width, b.height].every(Number.isFinite), path);
    g.destroy();
  }
  assert.equal(
    validateFreeformPrimitive(
      mark('color', 'rect', { x: 10, y: 10, width: 40, height: 20, fill: 'rgb(12, 34, 56)' }),
    ).fill,
    '#0c2238',
  );
});

test('unsafe commands, nonfinite numbers, oversized geometry and unbounded paths cannot enter a scope', () => {
  const paths = [
    'M0 0 L10',
    'M0 0 javascript:alert(1)',
    'M0 0 <script/>',
    'M0 0 L1e100 0',
    'M20 20 A20 20 0 2 0 30 30',
    'M0 0 L6000 6000',
    'M20 20 A20 1e-308 0 0 0 30 30',
  ];
  for (const path of paths)
    assert.throws(
      () => validateFreeformPrimitive(mark('bad', 'path', { path }), { width: 500, height: 300 }),
      path,
    );
  for (const color of [
    'url(https://example.test)',
    'red;filter:url(x)',
    'rgba(1,2,3,5)',
    '#1234567',
  ])
    assert.throws(() =>
      validateFreeformPrimitive(mark('bad', 'rect', { width: 30, height: 30, fill: color })),
    );
  assert.throws(() =>
    validateFreeformPrimitive(mark('bad', 'rect', { width: Infinity, height: 20 })),
  );
  assert.throws(() =>
    validateFreeformPrimitive(mark('bad', 'ellipse', { x: 10, y: 10, width: 5000, height: 5000 }), {
      width: 500,
      height: 300,
    }),
  );
  assert.throws(() => validateFreeformDrawing({ ...mountain(), x: freeformLimits.extent - 100 }));
  assert.throws(() =>
    validateFreeformDrawing({
      ...mountain(),
      primitives: [mountain().primitives[0], mountain().primitives[0]],
    }),
  );
  assert.throws(() =>
    validateFreeformScene({
      title: '',
      type: 'freeform',
      drawings: Array.from({ length: freeformLimits.scopes + 1 }, (_, index) => ({
        ...mountain(),
        id: `topic-${index}`,
      })),
    }),
  );
  assert.throws(() =>
    validateFreeformDrawing({
      ...mountain(),
      primitives: Array.from({ length: 81 }, (_, n) =>
        mark('p' + n, 'ellipse', { x: 40, y: 40, width: 10, height: 10 }),
      ),
    }),
  );
  assert.throws(() =>
    validateFreeformPrimitive(mark('bad', 'path', { path: 'M0 0' + ' l1 1'.repeat(700) })),
  );
});

test('a longer meeting can add a later topic while preserving earlier drawings', () => {
  const earlierDrawings = Array.from({ length: 17 }, (_, index) => ({
    ...mountain(),
    id: `topic-${index}`,
    y: index * 350,
  }));
  const previous = validateFreeformScene({
    title: 'Product design review',
    type: 'freeform',
    drawings: earlierDrawings,
  });
  const latestTopic = {
    ...mountain(),
    id: 'follow-up-tests',
    label: 'Follow-up tests',
    y: 6500,
  };
  const next = applyFreeformDecision(decision([latestTopic]), previous).scene;

  assert.equal(next.drawings.length, 18);
  assert.deepEqual(next.drawings.slice(0, 17), earlierDrawings);
  assert.deepEqual(next.drawings.at(-1), latestTopic);
});

test('background refinements edit real vector geometry but preserve facts and scope ownership', () => {
  const drawing = mountain(),
    refinement = {
      action: 'refine',
      scope_id: drawing.id,
      base_version: 4,
      primitives: [
        { ...drawing.primitives[2], x: 30, y: 278, fontSize: 22 },
        mark('snow', 'path', {
          path: 'M110 126 L150 75 L185 124 L160 115 L146 134 L129 115 Z',
          fill: '#fffcf7',
          stroke: 'none',
        }),
      ],
      remove_ids: [],
    };
  const next = applyRefinementDrawing(drawing, refinement);
  assert.equal(next.primitives.length, 4);
  assert.equal(next.primitives.at(-1).id, 'snow');
  assert.equal(next.primitives.find((p) => p.id === 'caption').text, drawing.primitives[2].text);
  for (const key of ['id', 'label', 'description', 'x', 'y', 'width', 'height'])
    assert.equal(next[key], drawing[key]);
  assert.throws(() => applyRefinementDrawing(drawing, { ...refinement, scope_id: 'other-scope' }));
  assert.throws(() =>
    applyRefinementDrawing(drawing, {
      ...refinement,
      primitives: [{ ...drawing.primitives[2], text: 'A changed factual statement' }],
    }),
  );
  assert.throws(() =>
    applyRefinementDrawing(drawing, { ...refinement, primitives: [], remove_ids: ['caption'] }),
  );
  assert.throws(() =>
    applyRefinementDrawing(drawing, {
      ...refinement,
      primitives: [{ ...drawing.primitives[2], id: 'new-fact' }],
    }),
  );
  assert.throws(() =>
    applyRefinementDrawing(drawing, {
      ...refinement,
      primitives: [mark('caption', 'rect', { width: 20, height: 20 })],
    }),
  );
  assert.throws(() => applyRefinementDrawing(drawing, { ...refinement, action: 'done' }));
  assert.deepEqual(
    applyRefinementDrawing(drawing, { ...refinement, action: 'done', primitives: [] }),
    drawing,
  );
  const removal = applyRefinementDrawing(drawing, {
    ...refinement,
    primitives: [],
    remove_ids: ['ridge'],
  });
  assert.equal(
    removal.primitives.some((p) => p.id === 'ridge'),
    false,
  );
  assert.equal(
    removal.primitives.some((p) => p.id === 'caption'),
    true,
  );
});

test('same-string background edits cannot hide labels with opacity, color, rotation, tiny fonts or opaque new geometry', () => {
  installVectorDOM();
  const drawing = mountain(),
    text = drawing.primitives.find((p) => p.kind === 'text');
  const patch = (primitive) => ({
    action: 'refine',
    scope_id: drawing.id,
    base_version: 7,
    primitives: [primitive],
    remove_ids: [],
  });
  for (const fields of [
    { opacity: 0 },
    { opacity: 0.5 },
    { fill: 'none' },
    { fill: '#f7f5f0' },
    { fontSize: 12 },
    { rotation: 180 },
    { stroke: '#f7f5f0', strokeWidth: 16 },
  ]) {
    assert.throws(
      () => applyRefinementDrawing(drawing, patch({ ...text, ...fields })),
      JSON.stringify(fields),
    );
  }
  const repositioned = applyRefinementDrawing(
    drawing,
    patch({ ...text, x: 35, y: 265, fontSize: 20, width: 420 }),
  );
  assert.equal(repositioned.primitives.find((p) => p.id === text.id).text, text.text);
  assert.equal(repositioned.primitives.find((p) => p.id === text.id).x, 35);
  const cover = mark('opaque-detail', 'rect', {
    x: 0,
    y: 0,
    width: drawing.width,
    height: drawing.height,
    fill: '#303b40',
    stroke: 'none',
  });
  const detailed = applyRefinementDrawing(drawing, patch(cover)),
    vector = renderFreeformDrawing(detailed);
  const primitiveIDs = vector.children[1].children.map((el) =>
    el.getAttribute('data-freeform-primitive'),
  );
  assert.ok(
    primitiveIDs.indexOf('opaque-detail') < primitiveIDs.indexOf('caption'),
    'A newly appended filled shape is drawn beneath factual text',
  );
  const smallerLabel = {
    ...drawing,
    primitives: drawing.primitives.map((p) => (p.kind === 'text' ? { ...p, fontSize: 14 } : p)),
  };
  assert.doesNotThrow(() =>
    applyRefinementDrawing(
      smallerLabel,
      patch({ ...smallerLabel.primitives[2], x: 30, fontSize: 14 }),
    ),
  );
});

test('SVG uses inert text and trusted primitives, with explicit scope bounds preserved for every viewport', () => {
  installVectorDOM();
  const drawing = mountain();
  drawing.primitives[2].text = '<script>alert("not code")</script>';
  drawing.primitives[2].fontFamily = 'mono';
  drawing.primitives[2].width = 440;
  const svg = renderFreeformDrawing(drawing),
    xml = serializeVector(svg),
    positions = freeformPositions({ title: 'Picture', type: 'freeform', drawings: [drawing] });
  assert.ok(xml.includes('&lt;script&gt;'));
  assert.equal(svg.querySelector('script'), null);
  assert.equal(svg.querySelectorAll('[data-freeform-primitive]').length, 3);
  assert.equal(
    svg.querySelector('[data-freeform-motion="pulse"]').getAttribute('data-freeform-primitive'),
    'sun',
  );
  assert.deepEqual(positions.points.get('mountain'), { x: 330, y: 270 });
  assert.equal(positions.width, 1300);
  assert.equal(positions.height, 800);
  function check(element) {
    assert.ok(['g', 'title', 'rect', 'ellipse', 'path', 'text'].includes(element.localName));
    for (const [key, value] of element.attributes) {
      assert.ok(!/^on/i.test(key));
      if (key === 'fill' || key === 'stroke') assert.ok(!value.includes('url'));
    }
    element.children.forEach(check);
  }
  check(svg);
  const original = JSON.stringify(drawing);
  renderFreeformDrawing(drawing);
  assert.equal(JSON.stringify(drawing), original);
});
