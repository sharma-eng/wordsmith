import type {
  Scene,
  RichScene,
  RichNode,
  SceneGroup,
  Point,
  Layout,
  Region,
  Decoration,
  SceneEdge,
} from '../shared/scene.ts';
import { sceneSchema, validateScene, sceneText, completeObjects, positionScene } from './scene.ts';
export const classicRichLayouts = [
  'flow',
  'architecture',
  'mindmap',
  'cards',
  'timeline',
  'comparison',
  'layers',
];
export const richLayouts = [
  ...classicRichLayouts,
  'journey',
  'causal',
  'transformation',
  'algorithm',
  'chart',
  'funnel',
  'balance',
];
export const richKinds = [
  'process',
  'actor',
  'database',
  'queue',
  'decision',
  'note',
  'code',
  'metric',
  'quote',
  'milestone',
];
export const richIcons = [
  'none',
  'person',
  'app',
  'server',
  'database',
  'queue',
  'cloud',
  'shield',
  'code',
  'idea',
  'clock',
  'target',
  'chart',
];
export const richTones = ['neutral', 'accent', 'positive', 'caution'];
export const richStates = ['normal', 'proposed', 'blocked', 'open'];
export const richSceneSchema = {
  ...sceneSchema,
  properties: {
    title: {
      type: 'string',
    },
    type: {
      type: 'string',
      enum: classicRichLayouts,
    },
    groups: {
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
        },
        required: ['id', 'label'],
      },
    },
    nodes: {
      type: 'array',
      items: {
        ...sceneSchema.properties.nodes.items,
        properties: {
          ...sceneSchema.properties.nodes.items.properties,
          kind: {
            type: 'string',
            enum: richKinds,
          },
          group: {
            type: 'string',
          },
          icon: {
            type: 'string',
            enum: richIcons,
          },
          tone: {
            type: 'string',
            enum: richTones,
          },
          emphasis: {
            type: 'string',
            enum: ['hero', 'normal', 'supporting'],
          },
          state: {
            type: 'string',
            enum: richStates,
          },
          value: {
            type: 'string',
          },
        },
        required: [
          'id',
          'label',
          'kind',
          'detail',
          'group',
          'icon',
          'tone',
          'emphasis',
          'state',
          'value',
        ],
      },
    },
    edges: sceneSchema.properties.edges,
  },
  required: ['title', 'type', 'groups', 'nodes', 'edges'],
};
export function validateRichScene(value: Scene): RichScene {
  if (
    !value ||
    !richLayouts.includes(value.type) ||
    !Array.isArray(value.groups) ||
    value.groups.length > 4
  )
    throw Error('The model returned an invalid visual composition.');
  const groupIds = new Set();
  const groups = value.groups.map((group) => {
    if (
      !group ||
      typeof group.id !== 'string' ||
      !/^[\w-]{1,80}$/.test(group.id) ||
      groupIds.has(group.id) ||
      typeof group.label !== 'string' ||
      !sceneText(group.label).trim()
    )
      throw Error('The model returned an invalid visual group.');
    groupIds.add(group.id);
    return {
      id: group.id,
      label: sceneText(group.label).trim().slice(0, 50),
    };
  });
  const base = validateScene({
    ...value,
    type: 'flow',
  });
  const originals = new Map(value.nodes.map((node) => [node.id, node]));
  return {
    title: base.title,
    type: value.type,
    groups,
    nodes: base.nodes.map((node) => {
      const supplied = originals.get(node.id)!;
      return {
        ...node,
        kind:
          supplied.kind === 'metric' && !sceneText(supplied.value).trim()
            ? 'note'
            : richKinds.includes(supplied.kind)
              ? supplied.kind
              : node.kind,
        group: groupIds.has(supplied.group || '') ? supplied.group! : '',
        icon: richIcons.includes(supplied.icon || '') ? supplied.icon! : 'none',
        tone: richTones.includes(supplied.tone || '') ? supplied.tone! : 'neutral',
        emphasis: ['hero', 'normal', 'supporting'].includes(supplied.emphasis || '')
          ? supplied.emphasis!
          : 'normal',
        state: richStates.includes(supplied.state || '')
          ? supplied.state!
          : /^Proposed\b/i.test(node.detail)
            ? 'proposed'
            : 'normal',
        value: sceneText(supplied.value).trim().slice(0, 32),
      };
    }),
    edges: base.edges,
  };
}
export function upgradeScene(value: Scene): RichScene {
  return validateRichScene({
    ...value,
    groups: value.groups || [],
    nodes: value.nodes.map((node) => ({
      ...node,
      group: node.group || '',
      icon:
        node.icon ||
        {
          actor: 'person',
          process: 'server',
          database: 'database',
          queue: 'queue',
          code: 'code',
          note: 'idea',
          decision: 'target',
        }[node.kind] ||
        'none',
      emphasis: node.emphasis || 'normal',
      tone: node.tone || 'neutral',
      value: node.value || '',
      state: node.state || (/^Proposed\b/i.test(node.detail) ? 'proposed' : 'normal'),
    })),
  });
}
export function partialRichScene(text: string, previous: Scene): RichScene | null {
  const nodes = completeObjects<RichNode>(text, 'nodes');
  if (!nodes.length) return null;
  const field = (name: string, fallback: string) => {
    const match = new RegExp('"' + name + '"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")').exec(text);
    try {
      return match ? JSON.parse(match[1]) : fallback;
    } catch {
      return fallback;
    }
  };
  const merged = new Map(previous.nodes.map((node) => [node.id, node]));
  for (const node of nodes) merged.set(node.id, node);
  const groups = /"groups"\s*:\s*\[/.test(text)
    ? completeObjects<SceneGroup>(text, 'groups')
    : previous.groups || [];
  return validateRichScene({
    title: field('title', previous.title),
    type: field('type', previous.type),
    groups,
    nodes: [...merged.values()].slice(0, 16),
    edges: [...previous.edges, ...completeObjects<SceneEdge>(text, 'edges')].slice(-32),
  });
}
export function richNodeSize(node: Scene['nodes'][number]) {
  if (node.kind === 'actor')
    return {
      width: 240,
      height: 160,
    };
  if (node.kind === 'quote')
    return {
      width: node.emphasis === 'hero' ? 350 : 290,
      height: 154,
    };
  if (node.kind === 'metric')
    return {
      width: node.emphasis === 'hero' ? 300 : 260,
      height: 156,
    };
  if (node.emphasis === 'hero')
    return {
      width: 300,
      height: 150,
    };
  if (node.emphasis === 'supporting')
    return {
      width: 250,
      height: 120,
    };
  return {
    width: 270,
    height: 132,
  };
}
export function richPositionScene(scene: Scene, layout: string, compact: boolean): Layout {
  const points = new Map<string, Point>();
  const regions: Region[] = [];
  const decorations: Decoration[] = [];
  const nodes = scene.nodes;
  const rowGap = 208;
  const columnGap = 380;
  if (layout === 'comparison' || layout === 'layers') {
    let groups = (scene.groups || []).map((group) => ({
      ...group,
      nodes: nodes.filter((node) => node.group === group.id),
    }));
    const ungrouped = nodes.filter(
      (node) => !(scene.groups || []).some((group) => group.id === node.group),
    );
    if (ungrouped.length)
      groups.push({
        id: '_ungrouped',
        label: '',
        nodes: ungrouped,
      });
    if (!groups.length)
      groups = [
        {
          id: '_all',
          label: '',
          nodes,
        },
      ];
    if (layout === 'comparison' && !compact) {
      const width = Math.max(820, groups.length * 388 + 80);
      const height = Math.max(650, Math.max(...groups.map((g) => g.nodes.length)) * rowGap + 230);
      groups.forEach((group, index) => {
        const x = 40 + index * 388;
        const y = 72;
        regions.push({
          id: group.id,
          label: group.label,
          x,
          y,
          width: 368,
          height: height - 125,
          ordinal: index + 1,
        });
        group.nodes.forEach((node, n) =>
          points.set(node.id, {
            x: x + 184,
            y: 225 + n * rowGap,
          }),
        );
      });
      return {
        points,
        regions,
        decorations,
        width,
        height,
      };
    }
    const columns = compact
      ? 1
      : Math.min(3, Math.max(1, ...groups.map((group) => group.nodes.length)));
    const width = compact ? 430 : columns * columnGap + 80;
    let y = 54;
    groups.forEach((group, index) => {
      const rows = Math.max(1, Math.ceil(group.nodes.length / columns));
      const height = rows * rowGap + 96;
      regions.push({
        id: group.id,
        label: group.label,
        x: 25,
        y,
        width: width - 50,
        height,
        ordinal: index + 1,
      });
      group.nodes.forEach((node, n) =>
        points.set(node.id, {
          x: compact ? width / 2 : 230 + (n % columns) * columnGap,
          y: y + 160 + Math.floor(n / columns) * rowGap,
        }),
      );
      y += height + 35;
    });
    return {
      points,
      regions,
      decorations,
      width,
      height: Math.max(650, y + 20),
    };
  }
  if (layout === 'timeline') {
    if (compact) {
      const width = 460;
      const height = Math.max(650, nodes.length * 218 + 150);
      nodes.forEach((node, index) => {
        const y = 150 + index * 218;
        points.set(node.id, {
          x: 265,
          y,
        });
        decorations.push({
          id: node.id,
          kind: 'stop',
          x: 65,
          y,
          ordinal: index + 1,
        });
      });
      decorations.unshift({
        id: 'spine',
        kind: 'line',
        x: 65,
        y: 150,
        x2: 65,
        y2: 150 + Math.max(0, nodes.length - 1) * 218,
      });
      return {
        points,
        regions,
        decorations,
        width,
        height,
      };
    }
    const columns = Math.min(4, nodes.length);
    const rows = Math.ceil(nodes.length / columns);
    const width = Math.max(850, columns * columnGap + 80);
    const height = Math.max(650, rows * 360 + 100);
    for (let row = 0; row < rows; row++) {
      const count = Math.min(columns, nodes.length - row * columns);
      const y = 125 + row * 360;
      decorations.push({
        id: 'spine-' + row,
        kind: 'line',
        x: 230,
        y,
        x2: 230 + (count - 1) * columnGap,
        y2: y,
      });
      for (let col = 0; col < count; col++) {
        const node = nodes[row * columns + col];
        const x = 230 + col * columnGap;
        points.set(node.id, {
          x,
          y: y + 130,
        });
        decorations.push({
          id: node.id,
          kind: 'stop',
          x,
          y,
          ordinal: row * columns + col + 1,
        });
      }
    }
    return {
      points,
      regions,
      decorations,
      width,
      height,
    };
  }
  if (layout === 'mindmap') {
    if (compact || nodes.length > 9) {
      const columns = compact ? 1 : 2;
      const width = compact ? 460 : 1120;
      points.set(nodes[0].id, {
        x: width / 2,
        y: compact ? 145 : 210,
      });
      nodes.slice(1).forEach((node, index) =>
        points.set(node.id, {
          x: compact ? 230 : 280 + (index % 2) * 560,
          y: 410 + Math.floor(index / columns) * 215,
        }),
      );
      return {
        points,
        regions,
        decorations,
        width,
        height: Math.max(700, 430 + Math.ceil((nodes.length - 1) / columns) * 215),
      };
    }
    const width = 1360;
    const height = 940;
    nodes.forEach((node, index) => {
      const angle = ((index - 1) * 2 * Math.PI) / Math.max(1, nodes.length - 1) - Math.PI / 2;
      points.set(
        node.id,
        index
          ? {
              x: width / 2 + 480 * Math.cos(angle),
              y: height / 2 + 350 * Math.sin(angle),
            }
          : {
              x: width / 2,
              y: height / 2,
            },
      );
    });
    return {
      points,
      regions,
      decorations,
      width,
      height,
    };
  }
  if (layout === 'cards' || !scene.edges.length) {
    const columns = compact ? 1 : Math.min(3, Math.max(1, nodes.length));
    const width = compact ? 440 : columns * columnGap + 80;
    nodes.forEach((node, index) =>
      points.set(node.id, {
        x: compact ? width / 2 : 230 + (index % columns) * columnGap,
        y: 160 + Math.floor(index / columns) * 225,
      }),
    );
    return {
      points,
      regions,
      decorations,
      width,
      height: Math.max(620, Math.ceil(nodes.length / columns) * 225 + 150),
    };
  }
  const base = positionScene(scene, layout);
  const ranks = [...new Set([...base.points.values()].map((point) => point.x))].sort(
    (a, b) => a - b,
  );
  const layers = ranks.map((x) => nodes.filter((node) => base.points.get(node.id)!.x === x));
  const maxRows = Math.max(...layers.map((layer) => layer.length));
  const width = compact
    ? Math.max(460, maxRows * 340 + 80)
    : Math.max(1080, layers.length * columnGap + 100);
  const height = compact
    ? Math.max(650, layers.length * 240 + 80)
    : Math.max(720, maxRows * 220 + 220);
  layers.forEach((layer, rank) =>
    layer.forEach((node, index) =>
      points.set(
        node.id,
        compact
          ? {
              x: width / 2 + (index - (layer.length - 1) / 2) * 340,
              y: 150 + rank * 240,
            }
          : {
              x: 225 + rank * columnGap,
              y: height / 2 + (index - (layer.length - 1) / 2) * 220,
            },
      ),
    ),
  );
  for (const group of scene.groups || []) {
    const members = nodes
      .filter((node) => node.group === group.id)
      .map((node) => ({
        point: points.get(node.id)!,
        size: richNodeSize(node),
      }));
    if (!members.length) continue;
    const left = Math.min(...members.map(({ point, size }) => point.x - size.width / 2)) - 28;
    const top = Math.min(...members.map(({ point, size }) => point.y - size.height / 2)) - 67;
    regions.push({
      id: group.id,
      label: group.label,
      x: left,
      y: top,
      width: Math.max(...members.map(({ point, size }) => point.x + size.width / 2)) + 28 - left,
      height: Math.max(...members.map(({ point, size }) => point.y + size.height / 2)) + 28 - top,
      ordinal: regions.length + 1,
    });
  }
  return {
    points,
    regions,
    decorations,
    width,
    height,
  };
}
