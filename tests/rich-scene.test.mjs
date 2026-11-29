import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateRichScene,
  partialRichScene,
  richPositionScene,
  richNodeSize,
} from '../client/rich-scene.mjs';
import { readVisualDecision, sameScene } from '../client/understanding.mjs';
import { handleRequest } from '../worker/index.mjs';
import { comparisonFixture, timelineFixture, layersFixture, visualNode } from './rich-fixtures.mjs';

test('rich scene validation preserves visual meaning and bounds provider-controlled fields', () => {
  assert.deepEqual(validateRichScene(comparisonFixture), comparisonFixture);
  const dirty = validateRichScene({
    ...comparisonFixture,
    nodes: [
      visualNode('bad', '<script>alert(1)</script>', {
        icon: '<svg/onload=alert(1)>',
        tone: 'magenta',
        state: 'execute',
        group: 'missing',
        value: '\u0000' + 'x'.repeat(100),
      }),
    ],
  });
  assert.equal(dirty.nodes[0].icon, 'none');
  assert.equal(dirty.nodes[0].tone, 'neutral');
  assert.equal(dirty.nodes[0].state, 'normal');
  assert.equal(dirty.nodes[0].group, '');
  assert.equal(dirty.nodes[0].value.length, 32);
  assert.equal(dirty.nodes[0].label, '<script>alert(1)</script>');
  assert.throws(() =>
    validateRichScene({
      ...comparisonFixture,
      groups: [...comparisonFixture.groups, comparisonFixture.groups[0]],
    }),
  );
  assert.throws(() =>
    validateRichScene({ ...comparisonFixture, groups: [{ id: 3, label: 'Invalid' }] }),
  );
  assert.throws(() => validateRichScene({ ...comparisonFixture, type: 'arbitrary-js' }));
  const missingMetric = validateRichScene({
    ...comparisonFixture,
    nodes: [visualNode('metric', 'Unknown latency', { kind: 'metric' })],
  });
  assert.equal(
    missingMetric.nodes[0].kind,
    'note',
    'Do not display an invented or empty numeric metric',
  );
});

test('groups, status, numeric values and timeline order are meaningful updates; focus retains the full composition', () => {
  const decision = readVisualDecision(
    { action: 'focus', focus_ids: ['latency'], scene: null },
    comparisonFixture,
  );
  assert.deepEqual(decision, { action: 'focus', focusIds: ['latency'] });
  assert.equal(
    sameScene(timelineFixture, { ...timelineFixture, nodes: [...timelineFixture.nodes].reverse() }),
    false,
  );
  for (const field of [
    { state: 'proposed' },
    { tone: 'caution' },
    { emphasis: 'hero' },
    { value: '90 ms' },
    { group: 'async' },
  ]) {
    assert.equal(
      sameScene(comparisonFixture, {
        ...comparisonFixture,
        nodes: comparisonFixture.nodes.map((n) => (n.id === 'latency' ? { ...n, ...field } : n)),
      }),
      false,
    );
  }
  assert.equal(
    sameScene(comparisonFixture, {
      ...comparisonFixture,
      groups: [...comparisonFixture.groups].reverse(),
    }),
    false,
  );
});

test('streamed rich components retain groups, kinds and values before the scene JSON closes', () => {
  const text = JSON.stringify({
    action: 'update',
    focus_ids: ['latency'],
    scene: comparisonFixture,
  });
  const cut = text.indexOf('],"edges"') + 1;
  const partial = partialRichScene(text.slice(0, cut), {
    title: '',
    type: 'flow',
    nodes: [],
    edges: [],
  });
  assert.deepEqual(partial.groups, comparisonFixture.groups);
  assert.equal(partial.type, 'comparison');
  assert.equal(partial.nodes.find((n) => n.id === 'latency').value, '80 ms');
  assert.equal(partial.nodes.find((n) => n.id === 'later').kind, 'quote');
});

test('every rich layout gives bounded, non-overlapping positions on desktop and phones', () => {
  const fixtures = [
    comparisonFixture,
    timelineFixture,
    layersFixture,
    { ...layersFixture, type: 'architecture' },
    { ...layersFixture, type: 'flow' },
    { ...comparisonFixture, type: 'cards' },
    { ...comparisonFixture, type: 'mindmap' },
  ];
  for (const compact of [false, true])
    for (const scene of fixtures) {
      const result = richPositionScene(scene, scene.type, compact);
      assert.equal(result.points.size, scene.nodes.length, scene.type);
      for (const node of scene.nodes) {
        const p = result.points.get(node.id),
          size = richNodeSize(node);
        assert.ok(
          p.x - size.width / 2 >= 0 && p.x + size.width / 2 <= result.width,
          scene.type + ' horizontal bounds',
        );
        assert.ok(
          p.y - size.height / 2 >= 0 && p.y + size.height / 2 <= result.height,
          scene.type + ' vertical bounds',
        );
      }
      for (let i = 0; i < scene.nodes.length; i++)
        for (let j = i + 1; j < scene.nodes.length; j++) {
          const a = result.points.get(scene.nodes[i].id),
            b = result.points.get(scene.nodes[j].id);
          const as = richNodeSize(scene.nodes[i]),
            bs = richNodeSize(scene.nodes[j]);
          assert.ok(
            Math.abs(a.x - b.x) >= (as.width + bs.width) / 2 + 8 ||
              Math.abs(a.y - b.y) >= (as.height + bs.height) / 2 + 8,
            scene.type + ' node separation',
          );
        }
    }
});

test('large timelines wrap and grouped layouts retain all 16 supported components', () => {
  const nodes = Array.from({ length: 16 }, (_, i) =>
    visualNode('n' + i, 'Stage ' + i, { kind: 'milestone', group: i % 2 ? 'sync' : 'async' }),
  );
  for (const type of ['timeline', 'comparison', 'layers', 'mindmap'])
    for (const compact of [false, true]) {
      const result = richPositionScene({ ...comparisonFixture, type, nodes }, type, compact);
      assert.equal(result.points.size, 16);
      assert.ok(Number.isFinite(result.width) && Number.isFinite(result.height));
    }
});

test('protocol 2 supplies the rich schema and preserves rich previous scenes in one streaming model call', async () => {
  let captured;
  const request = new Request('https://canvas.test/api/scene', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      visualProtocol: 2,
      previous: comparisonFixture,
      transcript: 'Now show the roadmap.',
      layout: 'timeline',
      changeType: 'presentation',
    }),
  });
  const result = await handleRequest(
    request,
    { OPENAI_API_KEY: 'fixture-secret' },
    async (_, options) => {
      captured = JSON.parse(options.body);
      return new Response('data: [DONE]\n\n');
    },
  );
  assert.equal(result.status, 200);
  assert.equal(captured.stream, true);
  assert.equal(captured.store, false);
  assert.ok(
    captured.text.format.schema.properties.scene.anyOf[0].properties.type.enum.includes(
      'comparison',
    ),
  );
  assert.ok(
    captured.text.format.schema.properties.scene.anyOf[0].properties.nodes.items.required.includes(
      'state',
    ),
  );
  const input = JSON.parse(captured.input[0].content);
  assert.equal(input.requested_layout, 'timeline');
  assert.deepEqual(input.previous_scene, comparisonFixture);
  assert.ok(!JSON.stringify(captured).includes('fixture-secret'));
});
