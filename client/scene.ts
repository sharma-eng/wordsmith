import type { Scene, SceneNode, SceneEdge, Layout, Point } from '../shared/scene.ts';
export const kinds = ['process', 'actor', 'database', 'queue', 'decision', 'note', 'code'];
export const layouts = ['flow', 'architecture', 'mindmap', 'cards'];
export const sceneSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: {
      type: 'string',
    },
    type: {
      type: 'string',
      enum: layouts,
    },
    nodes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: {
            type: 'string',
          },
          label: {
            type: 'string',
          },
          kind: {
            type: 'string',
            enum: kinds,
          },
          detail: {
            type: 'string',
          },
        },
        required: ['id', 'label', 'kind', 'detail'],
      },
    },
    edges: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          from: {
            type: 'string',
          },
          to: {
            type: 'string',
          },
          label: {
            type: 'string',
          },
        },
        required: ['from', 'to', 'label'],
      },
    },
  },
  required: ['title', 'type', 'nodes', 'edges'],
};

// Provider strings can contain control characters. Keep visible meaning while
// ensuring both DOM text and standalone SVG exports contain valid XML text.
export function sceneText(value: unknown) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
}
export function validateScene(value: Scene): Scene {
  if (
    !value ||
    !layouts.includes(value.type) ||
    !Array.isArray(value.nodes) ||
    !Array.isArray(value.edges)
  )
    throw Error('The model returned an incomplete diagram. Try again.');
  if (value.nodes.length > 16 || value.edges.length > 32)
    throw Error('The diagram exceeded the component limit. Ask for a smaller diagram.');
  const seen = new Set();
  const nodes = value.nodes.map((node) => {
    if (
      !node ||
      typeof node.id !== 'string' ||
      !/^[\w-]{1,80}$/.test(node.id) ||
      seen.has(node.id) ||
      typeof node.label !== 'string' ||
      !sceneText(node.label).trim()
    )
      throw Error('The model returned an invalid component.');
    seen.add(node.id);
    return {
      id: node.id,
      label: sceneText(node.label).trim().slice(0, 80),
      kind: kinds.includes(node.kind) ? node.kind : 'process',
      detail: sceneText(node.detail).slice(0, 200),
    };
  });
  const edgeIds = new Set();
  const edges: SceneEdge[] = [];
  for (const edge of value.edges) {
    if (!edge || !seen.has(edge.from) || !seen.has(edge.to) || edge.from === edge.to) continue;
    const label = sceneText(edge.label).slice(0, 40);
    const id = JSON.stringify([edge.from, edge.to, label]);
    if (edgeIds.has(id)) continue;
    edgeIds.add(id);
    edges.push({
      from: edge.from,
      to: edge.to,
      label,
    });
  }
  return {
    title: sceneText(value.title || 'Live diagram').slice(0, 100),
    type: value.type,
    nodes,
    edges,
  };
}

// Extract only complete JSON objects. Never evaluate model-generated code or SVG.
export function completeObjects<Result = Record<string, unknown>>(
  text: string,
  key: string,
): Result[] {
  const match = new RegExp('"' + key + '"\\s*:\\s*\\[').exec(text);
  if (!match) return [];
  const objects: Result[] = [];
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let start = -1;
  for (let i = match.index + match[0].length; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') {
      quoted = true;
      continue;
    }
    if (c === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0 && start >= 0) {
        try {
          objects.push(JSON.parse(text.slice(start, i + 1)));
        } catch {}
        start = -1;
      }
    } else if (c === ']' && depth === 0) break;
  }
  return objects;
}
export function partialScene(text: string, previous: Scene): Scene | null {
  const nodes = completeObjects<SceneNode>(text, 'nodes');
  if (!nodes.length) return null;
  function field(name: string, fallback: string): string {
    const match = new RegExp('"' + name + '"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")').exec(text);
    try {
      return match ? JSON.parse(match[1]) : fallback;
    } catch {
      return fallback;
    }
  }
  const merged = new Map(previous.nodes.map((n) => [n.id, n]));
  for (const node of nodes) merged.set(node.id, node);
  const nextNodes = [...merged.values()].slice(0, 16);
  const edges = [...previous.edges, ...completeObjects<SceneEdge>(text, 'edges')].slice(-32);
  return validateScene({
    title: field('title', previous.title),
    type: field('type', previous.type),
    nodes: nextNodes,
    edges,
  });
}

// Strongly connected components keep feedback loops from pushing ranks forever.
export function positionScene(scene: Scene, layout: string): Layout {
  const points = new Map<string, Point>();
  const { nodes, edges } = scene;
  if (layout === 'mindmap' && nodes.length > 9) {
    const rows = Math.ceil((nodes.length - 1) / 2);
    const height = Math.max(700, rows * 155 + 140);
    points.set(nodes[0].id, {
      x: 550,
      y: height / 2,
    });
    nodes.slice(1).forEach((node: SceneNode, i: number) => {
      const right = i < rows;
      const row = right ? i : i - rows;
      points.set(node.id, {
        x: right ? 915 : 185,
        y: 125 + row * 155,
      });
    });
    return {
      points,
      width: 1100,
      height,
    };
  }
  if (layout === 'mindmap') {
    nodes.forEach((node: SceneNode, i: number) => {
      const angle = ((i - 1) * 2 * Math.PI) / Math.max(1, nodes.length - 1) - Math.PI / 2;
      const ring = nodes.length > 9 ? 390 : 330;
      points.set(
        node.id,
        i
          ? {
              x: 550 + ring * Math.cos(angle),
              y: 345 + 255 * Math.sin(angle),
            }
          : {
              x: 550,
              y: 345,
            },
      );
    });
    return {
      points,
      width: 1100,
      height: 700,
    };
  }
  if (layout === 'cards' || !edges.length) {
    const cols = Math.min(3, Math.max(1, nodes.length));
    nodes.forEach((node, i) =>
      points.set(node.id, {
        x: 180 + (i % cols) * 290,
        y: 160 + Math.floor(i / cols) * 170,
      }),
    );
    return {
      points,
      width: Math.max(760, cols * 290 + 70),
      height: Math.max(620, Math.ceil(nodes.length / cols) * 170 + 130),
    };
  }
  const adj = new Map<string, string[]>(nodes.map((node) => [node.id, []]));
  edges.forEach((e) => adj.get(e.from)?.push(e.to));
  let nextIndex = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set();
  const components: string[][] = [];
  function visit(id: string) {
    index.set(id, nextIndex);
    low.set(id, nextIndex++);
    stack.push(id);
    onStack.add(id);
    for (const to of adj.get(id)!) {
      if (!index.has(to)) {
        visit(to);
        low.set(id, Math.min(low.get(id)!, low.get(to)!));
      } else if (onStack.has(to)) low.set(id, Math.min(low.get(id)!, index.get(to)!));
    }
    if (low.get(id)! === index.get(id)) {
      const component: string[] = [];
      let member;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== id);
      components.push(component);
    }
  }
  nodes.forEach((n) => {
    if (!index.has(n.id)) visit(n.id);
  });
  const group = new Map<string, number>();
  components.forEach((ids, i) => ids.forEach((id) => group.set(id, i)));
  const dag = components.map(() => new Set<number>());
  const incoming = components.map(() => 0);
  const ranks = components.map(() => 0);
  edges.forEach((e) => {
    const a = group.get(e.from)!;
    const b = group.get(e.to)!;
    if (a !== b && !dag[a].has(b)) {
      dag[a].add(b);
      incoming[b]++;
    }
  });
  const queue = incoming.flatMap((count, i) => (count ? [] : [i]));
  for (let i = 0; i < queue.length; i++)
    for (const to of dag[queue[i]]) {
      ranks[to] = Math.max(ranks[to], ranks[queue[i]] + 1);
      if (--incoming[to] === 0) queue.push(to);
    }
  const layers = new Map<number, SceneNode[]>();
  nodes.forEach((node) => {
    const rank = ranks[group.get(node.id)!];
    if (!layers.has(rank)) layers.set(rank, []);
    layers.get(rank)!.push(node);
  });
  const maxRows = Math.max(1, ...[...layers.values()].map((layer) => layer.length));
  const width = Math.max(1100, layers.size * 285 + 100);
  const height = Math.max(660, maxRows * 155 + 180);
  for (const [rank, layer] of layers)
    layer.forEach((node, i) =>
      points.set(node.id, {
        x: 165 + rank * 285,
        y: height / 2 + (i - (layer.length - 1) / 2) * 155,
      }),
    );
  return {
    points,
    width,
    height,
  };
}
