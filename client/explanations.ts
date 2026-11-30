import type { Scene, Illustration, ExplanationScene } from '../shared/scene.ts';
import { richLayouts } from './rich-scene.ts';
import { behaviorSceneSchema, validateBehaviorScene, partialBehaviorScene } from './behaviors.ts';
import { sceneText, completeObjects } from './scene.ts';
export const illustrationKinds = [
  'journey',
  'cause',
  'transform',
  'algorithm',
  'chart',
  'funnel',
  'balance',
  'timeline',
  'concept',
];
export const illustrationKindByForm: Record<string, string> = {
  journey: 'journey',
  causal: 'cause',
  transformation: 'transform',
  algorithm: 'algorithm',
  chart: 'chart',
  funnel: 'funnel',
  balance: 'balance',
  timeline: 'timeline',
  mindmap: 'concept',
};
export const illustrationSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: {
      type: 'string',
    },
    kind: {
      type: 'string',
      enum: illustrationKinds,
    },
    node_ids: {
      type: 'array',
      items: {
        type: 'string',
      },
    },
    label: {
      type: 'string',
    },
    state: {
      type: 'string',
      enum: ['running', 'paused', 'proposed'],
    },
    variant: {
      type: 'string',
      enum: ['default', 'bars', 'line', 'array', 'stack', 'pointers'],
    },
    steps: {
      type: 'array',
      description:
        'Algorithm trace only. Derive steps from the explicitly supplied input and described operation; never run generated code. Empty for other kinds.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          label: {
            type: 'string',
          },
          values: {
            type: 'array',
            items: {
              type: 'string',
            },
          },
          active_indices: {
            type: 'array',
            items: {
              type: 'integer',
            },
          },
          pointer: {
            anyOf: [
              {
                type: 'integer',
              },
              {
                type: 'null',
              },
            ],
          },
        },
        required: ['label', 'values', 'active_indices', 'pointer'],
      },
    },
  },
  required: ['id', 'kind', 'node_ids', 'label', 'state', 'variant', 'steps'],
};
export const explanationSceneSchema = {
  ...behaviorSceneSchema,
  properties: {
    ...behaviorSceneSchema.properties,
    type: {
      type: 'string',
      enum: richLayouts,
    },
    illustrations: {
      type: 'array',
      description:
        'Select the visual explanation that acts out the stated meaning. Up to three. A customer journey needs journey; causality needs cause; before/after needs transform; a supplied algorithm trace needs algorithm; comparable spoken numbers need chart; narrowing choices needs funnel; trade-offs on a balance need balance; a roadmap needs timeline; branching ideas need concept. Use [] for an ordinary diagram.',
      items: illustrationSchema,
    },
  },
  required: [...behaviorSceneSchema.required, 'illustrations'],
};
export function numericValue(value: unknown) {
  const match = /^\s*([$€£]?)\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*([^\d]*)\s*$/.exec(
    String(value),
  );
  if (!match) return null;
  const number = Number(match[2].replaceAll(',', ''));
  if (!Number.isFinite(number) || Math.abs(number) > 1e12) return null;
  const unit = (match[1] + match[3].trim().toLowerCase())
    .replace(/\bmilliseconds?\b/g, 'ms')
    .replace(/\bseconds?\b/g, 's')
    .replace(/\bpercent\b/g, '%')
    .replace(/\bdollars?\b/g, '$');
  return {
    number,
    unit,
  };
}
export function chartDomain(scene: Scene, illustration: Illustration) {
  const nodes = illustration.node_ids
    .map((id) => scene.nodes.find((n) => n.id === id))
    .filter((node): node is NonNullable<typeof node> => !!node);
  const values = nodes.map((node) => numericValue(node.value));
  if (
    nodes.length < 2 ||
    values.some((v, i) => !v || nodes[i].kind !== 'metric' || v.unit !== values[0]!.unit)
  )
    return null;
  const min = Math.min(0, ...values.map((v) => v!.number));
  const max = Math.max(0, ...values.map((v) => v!.number));
  return {
    nodes,
    values,
    min,
    max,
    span: max - min || 1,
    unit: values[0]!.unit,
  };
}
export function transformationPair(scene: Scene, nodeIds: string[]) {
  const before = scene.groups?.[0]?.id;
  const after = scene.groups?.[1]?.id;
  const nodes = scene.nodes.filter((n) => nodeIds.includes(n.id));
  if (!before || !after) return null;
  const edge = scene.edges.find(
    (e) =>
      nodes.find((n) => n.id === e.from)?.group === before &&
      nodes.find((n) => n.id === e.to)?.group === after,
  );
  if (edge)
    return {
      from: edge.from,
      to: edge.to,
    };
  // A visual identity match is not a new causal edge. Only pair uniquely named
  // instances of the same kind across the explicitly supplied Before/After.
  const name = (n: Scene['nodes'][number]) => n.label.trim().replace(/\s+/g, ' ').toLowerCase();
  for (const node of nodes.filter((n) => n.group === before)) {
    const matches = nodes.filter(
      (n) => n.group === after && n.kind === node.kind && name(n) === name(node),
    );
    if (
      matches.length === 1 &&
      nodes.filter((n) => n.group === before && n.kind === node.kind && name(n) === name(node))
        .length === 1
    )
      return {
        from: node.id,
        to: matches[0].id,
      };
  }
  return null;
}
export function validateExplanationScene(value: Scene): ExplanationScene {
  const scene = validateBehaviorScene(value);
  if (!Array.isArray(value.illustrations) || value.illustrations.length > 3)
    throw Error('The model returned an invalid visual explanation.');
  const ids = new Set(scene.nodes.map((n) => n.id));
  const used = new Set();
  const illustrations: Illustration[] = [];
  for (const raw of value.illustrations) {
    if (
      !raw ||
      !/^[\w-]{1,80}$/.test(raw.id || '') ||
      used.has(raw.id) ||
      !illustrationKinds.includes(raw.kind)
    )
      continue;
    const node_ids = [
      ...new Set((Array.isArray(raw.node_ids) ? raw.node_ids : []).filter((id) => ids.has(id))),
    ].slice(0, 16);
    if (!node_ids.length) continue;
    const steps =
      raw.kind === 'algorithm'
        ? (Array.isArray(raw.steps) ? raw.steps : [])
            .slice(0, 12)
            .map((step) => {
              const values = (Array.isArray(step.values) ? step.values : [])
                .slice(0, 12)
                .map((v) => sceneText(v).slice(0, 32));
              return {
                label: sceneText(step.label).slice(0, 100),
                values,
                active_indices: [
                  ...new Set(
                    (Array.isArray(step.active_indices) ? step.active_indices : []).filter(
                      (n) => Number.isInteger(n) && n >= 0 && n < values.length,
                    ),
                  ),
                ],
                pointer:
                  typeof step.pointer === 'number' &&
                  Number.isInteger(step.pointer) &&
                  step.pointer >= 0 &&
                  step.pointer < values.length
                    ? step.pointer
                    : null,
              };
            })
            .filter((step) => step.values.length)
        : [];
    const proposed = node_ids.some(
      (id) => scene.nodes.find((n) => n.id === id)?.state === 'proposed',
    );
    const item = {
      id: raw.id,
      kind: raw.kind,
      node_ids,
      label: sceneText(raw.label).slice(0, 100),
      state: proposed
        ? 'proposed'
        : ['running', 'paused', 'proposed'].includes(raw.state)
          ? raw.state
          : 'running',
      variant: ['default', 'bars', 'line', 'array', 'stack', 'pointers'].includes(raw.variant)
        ? raw.variant
        : 'default',
      steps,
    };
    if (item.kind === 'chart' && !chartDomain(scene, item)) continue;
    used.add(item.id);
    illustrations.push(item);
  }
  // The model's chosen form already carries semantic meaning. Its intrinsic
  // renderer needs no extra facts or generated data while a redundant plan is
  // omitted or still streaming. Never infer algorithm steps or measurements.
  const intrinsic = illustrationKindByForm[scene.type];
  if (!value.illustrations.length && intrinsic && scene.nodes.length) {
    const item = {
      id: 'form-' + scene.type,
      kind: intrinsic,
      node_ids: scene.nodes
        .filter((n) => intrinsic !== 'chart' || n.kind === 'metric')
        .map((n) => n.id),
      label: '',
      state: scene.nodes.some((n) => n.state === 'proposed') ? 'proposed' : 'running',
      variant: intrinsic === 'chart' ? 'bars' : 'default',
      steps: [],
    };
    if (intrinsic !== 'chart' || chartDomain(scene, item)) illustrations.push(item);
  }
  const fallback =
    scene.type === 'chart' && !illustrations.some((i) => i.kind === 'chart') ? 'cards' : scene.type;
  return {
    ...scene,
    type: fallback,
    illustrations,
  };
}
export function partialExplanationScene(text: string, previous: Scene): ExplanationScene | null {
  const next = partialBehaviorScene(text, previous);
  if (!next) return null;
  const merged = new Map((previous.illustrations || []).map((i) => [i.id, i]));
  for (const item of completeObjects<Illustration>(text, 'illustrations'))
    merged.set(item.id, item);
  // Chart components may arrive before their specification. Keep their metric
  // values visible while waiting for the complete, validated chart plan.
  return validateExplanationScene({
    ...next,
    illustrations: [...merged.values()].slice(0, 3),
  });
}
export class ExplanationWorld {
  records: Map<string, { signature: string; elapsed: number; item?: Illustration }>;
  paused;

  constructor() {
    this.records = new Map();
    this.paused = false;
  }
  reconcile(scene: Scene) {
    const present = new Set();
    for (const item of scene.illustrations || []) {
      present.add(item.id);
      const signature = JSON.stringify([
        item.kind,
        item.steps,
        ['chart', 'transform'].includes(item.kind)
          ? item.node_ids.map((id) => {
              const n = scene.nodes.find((n) => n.id === id);
              return [id, n?.value, item.kind === 'transform' ? n?.detail : null];
            })
          : null,
      ]);
      let record = this.records.get(item.id);
      if (!record || record.signature !== signature) {
        record = {
          elapsed: 0,
          signature,
        };
        this.records.set(item.id, record);
      }
      record.item = item;
    }
    for (const id of this.records.keys()) if (!present.has(id)) this.records.delete(id);
  }
  step(dt: number) {
    if (!this.paused)
      for (const r of this.records.values())
        if (r.item!.state === 'running') r.elapsed += Math.max(0, Math.min(0.1, dt));
  }
  frame(item: Illustration) {
    const r = this.records.get(item.id);
    return Math.min(Math.max(0, item.steps.length - 1), Math.floor((r?.elapsed || 0) / 1.5));
  }
  next() {
    this.paused = true;
    for (const r of this.records.values())
      if (r.item!.kind === 'algorithm')
        r.elapsed =
          Math.min(Math.max(0, r.item!.steps.length - 1), Math.floor(r.elapsed / 1.5) + 1) * 1.5;
  }
  replay() {
    for (const r of this.records.values()) r.elapsed = 0;
    this.paused = false;
  }
  get moving() {
    return (
      !this.paused &&
      [...this.records.values()].some(
        (r) =>
          r.item!.state === 'running' &&
          (r.item!.kind === 'algorithm'
            ? this.frame(r.item!) < r.item!.steps.length - 1
            : r.item!.kind === 'chart'
              ? r.elapsed < 0.8
              : r.item!.kind === 'transform'
                ? r.elapsed < 2.6
                : r.item!.kind === 'balance'
                  ? false
                  : true),
      )
    );
  }
}
