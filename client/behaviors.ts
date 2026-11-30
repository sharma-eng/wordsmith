export interface MovingToken {
  id: number;
  progress: number;
  source?: string;
  target?: string;
  lane: number;
}
export interface Flow {
  descriptor: Behavior;
  incoming: MovingToken[];
  outgoing: MovingToken[];
  backlog: { id: number }[];
  emission: number;
  processing: number;
  processed: number;
  emitted: number;
}
interface Pile {
  descriptor: Behavior;
  backlog: { id: number }[];
  credit: number;
}
import type { Scene, Behavior, BehaviorScene } from '../shared/scene.ts';
import { richSceneSchema, validateRichScene, partialRichScene } from './rich-scene.ts';
import { completeObjects, sceneText } from './scene.ts';
export const behaviorKinds = ['flow', 'accumulate', 'parallel', 'wrap'];
export const behaviorStates = ['running', 'congested', 'paused', 'proposed'];
export const behaviorSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: {
      type: 'string',
    },
    kind: {
      type: 'string',
      enum: behaviorKinds,
    },
    sources: {
      type: 'array',
      items: {
        type: 'string',
      },
    },
    targets: {
      type: 'array',
      items: {
        type: 'string',
      },
    },
    via: {
      type: 'string',
    },
    state: {
      type: 'string',
      enum: behaviorStates,
    },
    quantity: {
      anyOf: [
        {
          type: 'integer',
        },
        {
          type: 'null',
        },
      ],
    },
    label: {
      type: 'string',
    },
  },
  required: ['id', 'kind', 'sources', 'targets', 'via', 'state', 'quantity', 'label'],
};
export const behaviorSceneSchema = {
  ...richSceneSchema,
  properties: {
    ...richSceneSchema.properties,
    behaviors: {
      type: 'array',
      description:
        'Semantic visual behaviors for the stated meaning: flow for active requests or messages, accumulate for overload, parallel for a worker pool, and wrap for a decorator or scope enclosing a handler. Include wrap for an explicitly described decorator, even in a coding-pattern explanation. Use an empty array only when no behavior applies.',
      items: behaviorSchema,
    },
  },
  required: [...richSceneSchema.required, 'behaviors'],
};
export function behaviorPath(
  scene: Pick<Scene, 'edges'>,
  from: string,
  to: string,
): string[] | null {
  if (from === to) return [from];
  const queue = [[from]];
  const seen = new Set([from]);
  for (let i = 0; i < queue.length; i++)
    for (const edge of scene.edges)
      if (edge.from === queue[i].at(-1) && !seen.has(edge.to)) {
        const path = [...queue[i], edge.to];
        if (edge.to === to) return path;
        seen.add(edge.to);
        queue.push(path);
      }
  return null;
}
export function validateBehaviorScene(value: Scene): BehaviorScene {
  const scene = validateRichScene(value);
  if (!Array.isArray(value.behaviors) || value.behaviors.length > 8)
    throw Error('The model returned an invalid animation plan.');
  const ids = new Set(scene.nodes.map((n) => n.id));
  const seen = new Set();
  const behaviors: Behavior[] = [];
  for (const raw of value.behaviors) {
    if (
      !raw ||
      typeof raw.id !== 'string' ||
      !/^[\w-]{1,80}$/.test(raw.id) ||
      seen.has(raw.id) ||
      !behaviorKinds.includes(raw.kind)
    )
      continue;
    const sources = [
      ...new Set((Array.isArray(raw.sources) ? raw.sources : []).filter((id) => ids.has(id))),
    ].slice(0, 4);
    const targets = [
      ...new Set((Array.isArray(raw.targets) ? raw.targets : []).filter((id) => ids.has(id))),
    ].slice(0, 6);
    const via = ids.has(raw.via) ? raw.via : '';
    if (!targets.length || (['flow', 'parallel'].includes(raw.kind) && !sources.length)) continue;
    if (
      raw.kind === 'flow' &&
      !targets.every((target) =>
        sources.some(
          (source) =>
            source !== target &&
            behaviorPath(scene, source, via || target) &&
            (!via || behaviorPath(scene, via, target)),
        ),
      )
    )
      continue;
    if (
      raw.kind === 'parallel' &&
      !targets.every((target) =>
        sources.some((source) => source !== target && behaviorPath(scene, source, target)),
      )
    )
      continue;
    seen.add(raw.id);
    const proposed = [...sources, ...targets, ...(via ? [via] : [])].some(
      (id) => scene.nodes.find((n) => n.id === id)?.state === 'proposed',
    );
    behaviors.push({
      id: raw.id,
      kind: raw.kind,
      sources,
      targets,
      via,
      state: proposed ? 'proposed' : behaviorStates.includes(raw.state) ? raw.state : 'running',
      quantity:
        typeof raw.quantity === 'number' &&
        Number.isInteger(raw.quantity) &&
        raw.quantity >= 1 &&
        raw.quantity <= 1000
          ? raw.quantity
          : null,
      label: sceneText(raw.label).trim().slice(0, 80),
    });
  }
  return {
    ...scene,
    behaviors,
  };
}
export function partialBehaviorScene(text: string, previous: Scene): BehaviorScene | null {
  const next = partialRichScene(text, previous);
  if (!next) return null;
  const merged = new Map((previous.behaviors || []).map((b) => [b.id, b]));
  for (const behavior of completeObjects<Behavior>(text, 'behaviors'))
    merged.set(behavior.id, behavior);
  return validateBehaviorScene({
    ...next,
    behaviors: [...merged.values()].slice(0, 8),
  });
}

// The model describes meaning. This bounded local runtime supplies illustrative
// motion; none of its internal rates or token counts are shown as measurements.
export class BehaviorWorld {
  flows: Map<string, Flow>;
  piles: Map<string, Pile>;
  scene: Pick<Scene, 'nodes' | 'edges' | 'behaviors'>;
  time;
  nextToken;

  constructor() {
    this.flows = new Map();
    this.piles = new Map();
    this.scene = {
      nodes: [],
      edges: [],
      behaviors: [],
    };
    this.time = 0;
    this.nextToken = 0;
  }
  clear() {
    this.flows.clear();
    this.piles.clear();
    this.scene = {
      nodes: [],
      edges: [],
      behaviors: [],
    };
    this.time = 0;
  }
  reconcile(scene: Scene) {
    this.scene = scene;
    const active = new Set();
    for (const descriptor of scene.behaviors || [])
      if (descriptor.kind === 'flow') {
        active.add(descriptor.id);
        let flow = this.flows.get(descriptor.id);
        if (!flow) {
          flow = {
            descriptor,
            incoming: [],
            outgoing: [],
            backlog: [],
            emission: 0,
            processing: 0,
            processed: 0,
            emitted: 0,
          };
          this.flows.set(descriptor.id, flow);
          if (descriptor.state === 'congested')
            for (let i = 0; i < 3; i++)
              flow.backlog.push({
                id: ++this.nextToken,
              });
        }
        flow.descriptor = descriptor;
        if (!this.settings(flow).buffered) {
          flow.backlog = [];
          flow.outgoing = [];
        }
      }
    for (const id of this.flows.keys()) if (!active.has(id)) this.flows.delete(id);
    const piles = new Set();
    for (const descriptor of scene.behaviors || [])
      if (
        descriptor.kind === 'accumulate' &&
        ![...this.flows.values()].some(
          (flow) => this.settings(flow).buffer === descriptor.targets[0],
        )
      ) {
        piles.add(descriptor.id);
        let pile = this.piles.get(descriptor.id);
        if (!pile) {
          pile = {
            descriptor,
            backlog: [],
            credit: 0,
          };
          this.piles.set(descriptor.id, pile);
          if (descriptor.state === 'congested')
            for (let i = 0; i < 3; i++)
              pile.backlog.push({
                id: ++this.nextToken,
              });
        }
        pile.descriptor = descriptor;
      }
    for (const id of this.piles.keys()) if (!piles.has(id)) this.piles.delete(id);
  }
  settings(flow: Flow) {
    const d = flow.descriptor;
    const buffer = d.via || d.targets[0];
    const accumulation = this.scene.behaviors?.find(
      (b) => b.kind === 'accumulate' && b.targets.includes(buffer),
    );
    const parallel = this.scene.behaviors?.find(
      (b) => b.kind === 'parallel' && b.targets.some((id) => d.targets.includes(id)),
    );
    const state = ['proposed', 'paused'].includes(d.state)
      ? d.state
      : accumulation?.state || d.state;
    return {
      buffer,
      buffered: !!d.via || !!accumulation,
      state,
      parallel,
    };
  }
  step(seconds: number) {
    const dt = Math.min(0.1, Math.max(0, seconds));
    this.time += dt;
    for (const pile of this.piles.values())
      if (!['paused', 'proposed'].includes(pile.descriptor.state)) {
        pile.credit += dt * (pile.descriptor.state === 'congested' ? 2.2 : 3);
        while (pile.credit >= 1) {
          pile.credit--;
          if (pile.descriptor.state === 'congested') {
            if (pile.backlog.length < 24)
              pile.backlog.push({
                id: ++this.nextToken,
              });
          } else pile.backlog.shift();
        }
      }
    for (const flow of this.flows.values()) {
      const settings = this.settings(flow);
      const d = flow.descriptor;
      if (['paused', 'proposed'].includes(settings.state)) continue;
      flow.emission += dt * (settings.state === 'congested' ? 2.8 : 2.2);
      while (flow.emission >= 1) {
        flow.emission--;
        if (flow.incoming.length < 12) {
          flow.incoming.push({
            id: ++this.nextToken,
            progress: 0,
            source: d.sources[flow.emitted % d.sources.length],
            target: d.targets[flow.emitted % d.targets.length],
            lane: flow.emitted % 4,
          });
          flow.emitted++;
        }
      }
      for (const token of flow.incoming) token.progress += dt / 1.3;
      const arrived = flow.incoming.filter((token) => token.progress >= 1);
      flow.incoming = flow.incoming.filter((token) => token.progress < 1);
      if (settings.buffered) {
        for (const token of arrived) if (flow.backlog.length < 24) flow.backlog.push(token);
        flow.processing +=
          dt * (settings.state === 'congested' ? 0.45 : settings.parallel ? 6 : 2.2);
        while (flow.processing >= 1) {
          flow.processing--;
          const token = flow.backlog.shift();
          if (token)
            flow.outgoing.push({
              ...token,
              progress: 0,
              target: d.targets[flow.processed % d.targets.length],
              lane: flow.processed++ % Math.min(4, settings.parallel?.quantity || 2),
            });
        }
      } else flow.processed += arrived.length;
      for (const token of flow.outgoing) token.progress += dt / 1.25;
      flow.outgoing = flow.outgoing.filter((token) => token.progress < 1).slice(-16);
    }
  }
  get moving() {
    return (this.scene.behaviors || []).some((b) => !['paused', 'proposed'].includes(b.state));
  }
  snapshot() {
    return [...this.flows.values()]
      .map((flow) => ({
        id: flow.descriptor.id,
        incoming: flow.incoming.length,
        waiting: flow.backlog.length,
        outgoing: flow.outgoing.length,
        processed: flow.processed,
      }))
      .concat(
        [...this.piles.values()].map((pile) => ({
          id: pile.descriptor.id,
          incoming: 0,
          waiting: pile.backlog.length,
          outgoing: 0,
          processed: 0,
        })),
      );
  }
}
