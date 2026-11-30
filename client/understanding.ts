import type { Scene, SceneDecision } from '../shared/scene.ts';
import { sceneSchema, validateScene, partialScene } from './scene.ts';
import { richSceneSchema, validateRichScene, partialRichScene } from './rich-scene.ts';
import { behaviorSceneSchema, validateBehaviorScene, partialBehaviorScene } from './behaviors.ts';
import {
  explanationSceneSchema,
  validateExplanationScene,
  partialExplanationScene,
} from './explanations.ts';

// A quiet canvas is a valid model response. References can direct attention
// without producing a replacement diagram or a new undo entry.
export const visualDecisionSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['update', 'focus', 'hold'],
    },
    focus_ids: {
      type: 'array',
      items: {
        type: 'string',
      },
    },
    scene: {
      anyOf: [
        sceneSchema,
        {
          type: 'null',
        },
      ],
    },
  },
  required: ['action', 'focus_ids', 'scene'],
};
export const richDecisionSchema = {
  ...visualDecisionSchema,
  properties: {
    ...visualDecisionSchema.properties,
    scene: {
      anyOf: [
        richSceneSchema,
        {
          type: 'null',
        },
      ],
    },
  },
};
export const behaviorDecisionSchema = {
  ...visualDecisionSchema,
  properties: {
    ...visualDecisionSchema.properties,
    scene: {
      anyOf: [
        behaviorSceneSchema,
        {
          type: 'null',
        },
      ],
    },
  },
};
export const explanationDecisionSchema = {
  ...visualDecisionSchema,
  properties: {
    ...visualDecisionSchema.properties,
    scene: {
      anyOf: [
        explanationSceneSchema,
        {
          type: 'null',
        },
      ],
    },
  },
};
export function speechChange(previous: string, current: string) {
  if (previous === current) return null;
  let start = 0;
  while (start < previous.length && start < current.length && previous[start] === current[start])
    start++;
  const type = start === previous.length ? 'addition' : 'revision';
  // Interim recognition often replaces the last word. Include that whole word.
  while (
    start > 0 &&
    start < current.length &&
    !/\s/.test(current[start]) &&
    !/\s/.test(current[start - 1])
  )
    start--;
  return {
    start,
    type,
    text: current.slice(start),
  };
}
export function onlyVocalFillers(text: string) {
  // Deliberately narrow. "No", "if", "well", numbers, and technical acronyms
  // still reach the model; removing stopwords would erase meaning.
  const words = text.toLowerCase().match(/[\p{L}\p{N}+#]+/gu) || [];
  return !words.length || words.every((word) => /^(?:u+h+|u+m+|e+r+m+)$/.test(word));
}
const semanticText = (value: unknown) => String(value).trim().replace(/\s+/g, ' ');
export function sameScene(a: Scene, b: Scene) {
  if (!a || !b) return false;
  const signature = (value: Scene) =>
    JSON.stringify({
      title: semanticText(value.title),
      type: value.type,
      anchor: value.type === 'mindmap' ? value.nodes[0]?.id : null,
      groups: value.groups,
      behaviors: value.behaviors,
      illustrations: value.illustrations,
      drawings: value.drawings,
      sequence:
        !value.illustrations?.length &&
        ['timeline', 'journey', 'chart', 'funnel', 'algorithm'].includes(value.type)
          ? value.nodes.map((n) => n.id)
          : null,
      nodes: value.nodes
        .map((n) => [
          n.id,
          semanticText(n.label),
          n.kind,
          semanticText(n.detail),
          n.group,
          n.icon,
          n.tone,
          n.state,
          n.value,
          n.emphasis,
        ])
        .sort((x, y) => (x[0] || '').localeCompare(y[0] || '')),
      edges: value.edges
        .map((e) => [e.from, e.to, semanticText(e.label)])
        .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))),
    });
  return signature(a) === signature(b);
}
export function readVisualDecision(
  value: Scene & { action?: string; scene?: Scene; focus_ids?: string[] },
  previous: Scene,
): SceneDecision {
  // Old deployments/tabs used plain scenes. Keep that format compatible.
  const action = value?.action || 'update';
  if (!['update', 'focus', 'hold'].includes(action))
    throw Error('The model returned an invalid visual update.');
  const supplied = (value?.action ? value.scene : value) as Scene;
  let next =
    action === 'update'
      ? Array.isArray(supplied?.illustrations)
        ? validateExplanationScene(supplied)
        : Array.isArray(supplied?.behaviors)
          ? validateBehaviorScene(supplied)
          : Array.isArray(supplied?.groups)
            ? validateRichScene(supplied)
            : validateScene(supplied)
      : previous;
  const remap = new Map();
  const occupied = new Set(); // Preserve a component even if a model changes only its ID. Never guess
  // between two equally named concepts or overwrite another component's ID.
  const incomingIds = new Set(next.nodes.map((n) => n.id));
  next = {
    ...next,
    nodes: next.nodes.map((node) => {
      let id = node.id;
      if (!previous.nodes.some((old) => old.id === id)) {
        const matches = previous.nodes.filter(
          (old) => old.kind === node.kind && semanticText(old.label) === semanticText(node.label),
        );
        if (matches.length === 1 && !incomingIds.has(matches[0].id) && !occupied.has(matches[0].id))
          id = matches[0].id;
      }
      occupied.add(id);
      remap.set(node.id, id);
      return {
        ...node,
        id,
      };
    }),
    edges: next.edges.map((edge) => ({
      ...edge,
    })),
  };
  next.edges = next.edges.map((edge) => ({
    ...edge,
    from: remap.get(edge.from),
    to: remap.get(edge.to),
  }));
  if (next.behaviors) {
    const remapped = {
      ...next,
      behaviors: next.behaviors.map((b) => ({
        ...b,
        sources: b.sources.map((id) => remap.get(id) || id),
        targets: b.targets.map((id) => remap.get(id) || id),
        via: remap.get(b.via) || b.via,
      })),
    };
    next = next.illustrations
      ? validateExplanationScene({
          ...remapped,
          illustrations: next.illustrations.map((i) => ({
            ...i,
            node_ids: i.node_ids.map((id) => remap.get(id) || id),
          })),
        })
      : validateBehaviorScene(remapped);
  }
  const ids = new Set(next.nodes.map((n) => n.id));
  const focusIds = [
    ...new Set(
      (Array.isArray(value?.focus_ids) ? value.focus_ids : [])
        .map((id) => remap.get(id) || id)
        .filter((id) => ids.has(id)),
    ),
  ].slice(0, 3);
  if (action === 'hold')
    return {
      action: 'hold',
    };
  if (action === 'focus' || sameScene(next, previous))
    return focusIds.length
      ? {
          action: 'focus',
          focusIds,
        }
      : {
          action: 'hold',
        };
  return {
    action: 'update',
    scene: next,
    focusIds,
  };
}
export function partialVisualDecision(
  text: string,
  previous: Scene,
  protocol = 2,
): SceneDecision | null {
  const action = /^\s*\{\s*"action"\s*:\s*"(\w+)"/.exec(text)?.[1];
  if (action && action !== 'update') return null;
  // An envelope must announce update before it may paint anything.
  if (!action && !/^\s*\{\s*"title"\s*:/.test(text)) return null;
  const next = /"groups"\s*:\s*\[/.test(text)
    ? protocol >= 4
      ? partialExplanationScene(text, previous)
      : protocol === 3
        ? partialBehaviorScene(text, previous)
        : partialRichScene(text, previous)
    : partialScene(text, previous);
  if (!next || sameScene(next, previous)) return null;
  return {
    action: 'update',
    scene: next,
    focusIds: [],
  };
}
