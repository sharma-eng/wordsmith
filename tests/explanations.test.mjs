import test from 'node:test';
import assert from 'node:assert/strict';
import { explanationExamples } from '../client/explanation-examples.mjs';
import {
  validateExplanationScene,
  chartDomain,
  numericValue,
  ExplanationWorld,
  illustrationKinds,
  transformationPair,
} from '../client/explanations.mjs';
import {
  explanationPositionScene,
  explanationNodeSize,
  renderExplanationNode,
} from '../client/explanation-components.mjs';
import { richPositionScene } from '../client/rich-scene.mjs';
import { readVisualDecision, partialVisualDecision, sameScene } from '../client/understanding.mjs';
import { CanvasRenderer } from '../client/canvas.mjs';
import { PixiStage } from '../client/pixi-stage.mjs';
import { Graphics, Container } from 'pixi.js';
import { handleRequest } from '../worker/index.mjs';
import { installVectorDOM, VectorElement, serializeVector } from './vector-dom.mjs';

const example = (type) => explanationExamples.find((e) => e.scene.type === type).scene;
const advanceExplanation = (world, seconds) => {
  for (let i = 0; i < seconds * 20; i++) world.step(0.05);
};

test('the catalog covers every promised explanation and rejects arbitrary commands and references', () => {
  assert.deepEqual(
    new Set(explanationExamples.map((e) => e.scene.illustrations[0].kind)),
    new Set(illustrationKinds),
  );
  for (const { scene } of explanationExamples)
    assert.deepEqual(validateExplanationScene(scene), scene);
  const scene = example('journey');
  assert.equal(
    validateExplanationScene({
      ...scene,
      illustrations: [{ ...scene.illustrations[0], kind: 'execute' }],
    }).illustrations.length,
    0,
  );
  assert.equal(
    validateExplanationScene({
      ...scene,
      illustrations: [{ ...scene.illustrations[0], node_ids: ['missing'] }],
    }).illustrations.length,
    0,
  );
  assert.throws(() =>
    validateExplanationScene({ ...scene, illustrations: Array(4).fill(scene.illustrations[0]) }),
  );
});

test('a model-selected form renders intrinsically when a redundant plan is omitted without inventing facts', () => {
  for (const { scene } of explanationExamples) {
    const next = validateExplanationScene({ ...scene, illustrations: [] });
    assert.equal(next.illustrations.length, 1);
    assert.deepEqual(next.nodes, scene.nodes);
    assert.deepEqual(next.edges, scene.edges);
    assert.equal(
      next.illustrations[0].steps.length,
      0,
      'A missing trace must not fabricate execution states',
    );
  }
  const scene = example('chart');
  assert.equal(
    validateExplanationScene({
      ...scene,
      nodes: scene.nodes.map((n) => ({ ...n, value: '' })),
      illustrations: [],
    }).type,
    'cards',
  );
});

test('charts preserve signed values, zero, units and spoken order without making incompatible comparisons', () => {
  const scene = example('chart'),
    item = scene.illustrations[0];
  assert.deepEqual(
    chartDomain(scene, item).values.map((v) => v.number),
    [80, 120, 60],
  );
  assert.deepEqual(numericValue('$1,200.50'), { number: 1200.5, unit: '$' });
  assert.deepEqual(numericValue('-12 ms'), { number: -12, unit: 'ms' });
  assert.equal(numericValue('about twenty'), null);
  const corrected = {
    ...scene,
    nodes: scene.nodes.map((n, i) => ({
      ...n,
      value: i === 0 ? '-10 ms' : i === 1 ? '0 ms' : '20 ms',
    })),
  };
  assert.equal(chartDomain(corrected, item).min, -10);
  assert.equal(chartDomain(corrected, item).max, 20);
  const mismatched = {
    ...scene,
    nodes: scene.nodes.map((n, i) => (i === 1 ? { ...n, value: '120%' } : n)),
  };
  assert.equal(chartDomain(mismatched, item), null);
  assert.equal(validateExplanationScene(mismatched).type, 'cards');
  assert.equal(validateExplanationScene(mismatched).nodes[1].value, '120%');
  assert.equal(sameScene(scene, { ...scene, nodes: [...scene.nodes].reverse() }), true);
  const reordered = {
    ...scene,
    illustrations: [{ ...item, node_ids: [...item.node_ids].reverse() }],
  };
  assert.equal(sameScene(scene, reordered), false);
  const layout = explanationPositionScene(reordered, 'chart', false);
  assert.ok(layout.points.get('profile').x < layout.points.get('search').x);
});

test('algorithm traces persist across focus, pause, explicit stepping and replay without running code', () => {
  const scene = example('algorithm'),
    item = scene.illustrations[0],
    world = new ExplanationWorld();
  world.reconcile(scene);
  advanceExplanation(world, 1.7);
  assert.equal(world.frame(item), 1);
  world.reconcile(structuredClone(scene));
  assert.equal(world.frame(item), 1);
  world.paused = true;
  advanceExplanation(world, 3);
  assert.equal(world.frame(item), 1);
  world.next();
  assert.equal(world.frame(item), 2);
  world.replay();
  assert.equal(world.frame(item), 0);
  advanceExplanation(world, 12);
  assert.equal(world.frame(item), 3);
  assert.equal(world.moving, false);
  const proposed = { ...scene, illustrations: [{ ...item, state: 'proposed' }] };
  world.reconcile({ ...proposed, illustrations: [] });
  world.reconcile(proposed);
  advanceExplanation(world, 4);
  assert.equal(world.frame(item), 0);
  const dirty = validateExplanationScene({
    ...scene,
    illustrations: [
      {
        ...item,
        steps: [{ label: 'x', values: ['3', '1'], active_indices: [-1, 0, 900], pointer: 900 }],
      },
    ],
  });
  assert.deepEqual(dirty.illustrations[0].steps[0].active_indices, [0]);
  assert.equal(dirty.illustrations[0].steps[0].pointer, null);
});

test('a journey keeps its running identity when the speaker adds another stage', () => {
  const scene = example('journey'),
    world = new ExplanationWorld();
  world.reconcile(scene);
  advanceExplanation(world, 3);
  const record = world.records.get(scene.illustrations[0].id),
    elapsed = record.elapsed;
  world.reconcile({
    ...scene,
    illustrations: [
      { ...scene.illustrations[0], node_ids: [...scene.illustrations[0].node_ids, 'new-stage'] },
    ],
  });
  assert.equal(world.records.get(scene.illustrations[0].id), record);
  assert.equal(record.elapsed, elapsed);
});

test('before/after motion matches a unique shared identity without adding factual relationships', () => {
  const scene = { ...example('transformation'), edges: [] },
    ids = scene.nodes.map((n) => n.id);
  assert.deepEqual(transformationPair(scene, ids), { from: 'api-before', to: 'api-after' });
  assert.deepEqual(scene.edges, []);
  const ambiguous = { ...scene, nodes: [...scene.nodes, { ...scene.nodes[1], id: 'other-api' }] };
  assert.equal(
    transformationPair(
      ambiguous,
      ambiguous.nodes.map((n) => n.id),
    ),
    null,
  );
});

test('new forms fit all their components on desktop and phones without overlaps', () => {
  for (const { scene } of explanationExamples)
    for (const compact of [false, true]) {
      const p =
        explanationPositionScene(scene, scene.type, compact) ||
        richPositionScene(scene, scene.type, compact);
      for (const node of scene.nodes) {
        const point = p.points.get(node.id),
          size = explanationNodeSize(node, scene, compact);
        assert.ok(
          point.x - size.width / 2 >= 0 && point.x + size.width / 2 <= p.width,
          scene.type + ' horizontal bounds',
        );
        assert.ok(
          point.y - size.height / 2 >= 0 && point.y + size.height / 2 <= p.height,
          scene.type + ' vertical bounds',
        );
      }
      for (let i = 0; i < scene.nodes.length; i++)
        for (let j = i + 1; j < scene.nodes.length; j++) {
          const a = p.points.get(scene.nodes[i].id),
            b = p.points.get(scene.nodes[j].id),
            as = explanationNodeSize(scene.nodes[i], scene, compact),
            bs = explanationNodeSize(scene.nodes[j], scene, compact);
          assert.ok(
            Math.abs(a.x - b.x) >= (as.width + bs.width) / 2 ||
              Math.abs(a.y - b.y) >= (as.height + bs.height) / 2,
            scene.type + ' separation',
          );
        }
    }
});

test('trusted SVG components render every form, keep provider text inert, and snapshot algorithm frames', () => {
  installVectorDOM();
  const allowed = new Set([
    'svg',
    'g',
    'title',
    'defs',
    'marker',
    'rect',
    'circle',
    'ellipse',
    'path',
    'text',
  ]);
  for (const { scene } of explanationExamples)
    for (const compact of [false, true]) {
      const svg = new VectorElement('svg'),
        renderer = new CanvasRenderer(svg, () => {});
      renderer.paint(scene, { layout: scene.type, compact });
      assert.equal(renderer.nodes.size, scene.nodes.length);
      assert.ok(serializeVector(svg).includes(scene.title.replaceAll('&', '&amp;')));
      function check(el) {
        assert.ok(allowed.has(el.localName), el.localName);
        for (const [attr] of el.attributes) assert.ok(!/^on/i.test(attr));
        el.children.forEach(check);
      }
      check(svg);
    }
  const scene = example('algorithm'),
    last = renderExplanationNode(scene.nodes[0], scene, false, 3);
  assert.equal(last.getAttribute('data-frame'), '3');
  assert.ok(last.textContent.includes('The array is sorted'));
  const unsafe = { ...scene, nodes: [{ ...scene.nodes[0], label: '<script>alert(1)</script>' }] };
  assert.ok(
    serializeVector(renderExplanationNode(unsafe.nodes[0], unsafe, false)).includes(
      '&lt;script&gt;',
    ),
  );
});

test('streamed explanations and normalized IDs preserve the selected visual vocabulary', () => {
  const scene = example('chart'),
    text = JSON.stringify({ action: 'update', focus_ids: [], scene });
  assert.deepEqual(
    partialVisualDecision(text, { title: '', type: 'flow', nodes: [], edges: [] }, 4).scene
      .illustrations,
    scene.illustrations,
  );
  const incoming = {
    ...scene,
    nodes: scene.nodes.map((n, i) => (i ? n : { ...n, id: 'new-search-id', value: '90 ms' })),
    illustrations: [
      {
        ...scene.illustrations[0],
        node_ids: ['new-search-id', ...scene.illustrations[0].node_ids.slice(1)],
      },
    ],
  };
  const next = readVisualDecision(
    { action: 'update', focus_ids: ['new-search-id'], scene: incoming },
    scene,
  );
  assert.equal(next.scene.nodes[0].id, 'search');
  assert.equal(next.scene.illustrations[0].node_ids[0], 'search');
  assert.deepEqual(next.focusIds, ['search']);
});

test('new animation plans produce finite native Pixi geometry and correctly anchored measured bars', () => {
  installVectorDOM();
  for (const { scene } of explanationExamples)
    for (const compact of [false, true]) {
      const renderer = new CanvasRenderer(new VectorElement('svg'), () => {});
      renderer.paint(scene, { layout: scene.type, compact });
      for (const edge of renderer.edges.values()) {
        const a = renderer.nodes.get(edge.edge.from).point,
          b = renderer.nodes.get(edge.edge.to).point;
        edge.path.getTotalLength = () => Math.hypot(b.x - a.x, b.y - a.y);
        edge.path.getPointAtLength = (at) => {
          const t = at / Math.max(1, edge.path.getTotalLength());
          return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
        };
      }
      const stage = Object.create(PixiStage.prototype);
      stage.geometry = renderer;
      stage.surface = { dataset: {} };
      stage.explanationWorld = new ExplanationWorld();
      stage.explanationWorld.reconcile(scene);
      stage.nodes = new Map();
      for (const node of scene.nodes) {
        const content = new Container(),
          inner = new Container(),
          bar = new Graphics();
        bar.label = 'measured-bar';
        inner.addChild(bar);
        content.addChild(inner);
        stage.nodes.set(node.id, { content });
      }
      for (const elapsed of [0, 1, 3, 7]) {
        advanceExplanation(stage.explanationWorld, elapsed);
        const g = new Graphics();
        stage.drawExplanationEffects(g, false);
        const bounds = g.getLocalBounds();
        assert.ok(
          [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite),
          scene.type,
        );
        if (scene.type === 'chart')
          for (const { content } of stage.nodes.values()) {
            const bar = content.children[0].children[0];
            assert.ok(bar.scale.x >= 0 && bar.scale.x <= 1 && bar.scale.y >= 0 && bar.scale.y <= 1);
          }
        g.destroy();
      }
      for (const record of stage.nodes.values()) record.content.destroy({ children: true });
    }
});

test('protocol 4 forwards the full persistent scene and the extended strict model catalog', async () => {
  let payload;
  const previous = example('algorithm');
  const response = await handleRequest(
    new Request('https://canvas.test/api/scene', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visualProtocol: 4,
        previous,
        transcript: 'Now compare the next pair.',
      }),
    }),
    { OPENAI_API_KEY: 'fixture' },
    async (_, options) => {
      payload = JSON.parse(options.body);
      return new Response('');
    },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(payload.input[0].content).previous_scene, previous);
  const schema = payload.text.format.schema.properties.scene.anyOf[0];
  assert.ok(schema.required.includes('illustrations'));
  assert.ok(schema.properties.type.enum.includes('journey'));
  assert.equal(payload.store, false);
});
