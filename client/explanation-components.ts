import type { Scene, SceneNode, Layout, Point, Size, Decoration, Region } from '../shared/scene.ts';
import type { SvgAttributes } from './svg.ts';
import { visualElement, visualIcon, visualTextLines, visualPalette } from './visual-components.ts';
import { richNodeSize, richPositionScene } from './rich-scene.ts';
import { chartDomain, illustrationKindByForm } from './explanations.ts';
const explanationForms = [
  'journey',
  'causal',
  'transformation',
  'algorithm',
  'chart',
  'funnel',
  'balance',
];
export const explanationKindForLayout = illustrationKindByForm;
export function illustrationFor(scene: Scene, node: SceneNode) {
  return scene.illustrations?.find((i) => i.node_ids.includes(node.id));
}
export function explanationNodeSize(node: SceneNode, scene: Scene, compact = false) {
  const item = illustrationFor(scene, node);
  if (!item) return richNodeSize(node);
  if (item.kind === 'algorithm' && item.node_ids[0] === node.id)
    return {
      width: compact ? 366 : 660,
      height:
        item.variant === 'stack'
          ? Math.max(390, Math.max(0, ...item.steps.map((s) => s.values.length)) * 32 + 160)
          : 390,
    };
  if (item.kind === 'chart')
    return {
      width: compact ? 350 : 180,
      height: compact ? 120 : 340,
    };
  if (item.kind === 'cause' || item.kind === 'concept' || item.kind === 'journey')
    return {
      width: 270,
      height: 230,
    };
  if (item.kind === 'funnel')
    return {
      width: compact ? 350 : 480,
      height: 140,
    };
  if (item.kind === 'balance')
    return {
      width: 300,
      height: 150,
    };
  return richNodeSize(node);
}
export function explanationPositionScene(
  scene: Scene,
  layout: string,
  compact: boolean,
): Layout | null {
  const primary = scene.illustrations?.find((i) => i.kind === explanationKindForLayout[layout]);
  if (primary) {
    const ordered = primary.node_ids
      .map((id) => scene.nodes.find((n) => n.id === id))
      .filter((value): value is NonNullable<typeof value> => !!value);
    scene = {
      ...scene,
      nodes: [...ordered, ...scene.nodes.filter((n) => !primary.node_ids.includes(n.id))],
    };
  }
  if (layout === 'timeline' && primary) return richPositionScene(scene, layout, compact);
  if (layout === 'mindmap' && scene.illustrations?.some((i) => i.kind === 'concept')) {
    const base = richPositionScene(scene, layout, compact);
    for (const p of base.points.values()) p.y *= 1.2;
    return {
      ...base,
      height: base.height * 1.2,
    };
  }
  if (!explanationForms.includes(layout)) return null;
  const points = new Map<string, Point>();
  const regions: Region[] = [];
  const decorations: Decoration[] = [];
  const nodes = scene.nodes;
  if (layout === 'transformation') return richPositionScene(scene, 'comparison', compact);
  if (layout === 'chart') {
    const series = primary ? nodes.filter((n) => primary.node_ids.includes(n.id)) : nodes;
    const extra = nodes.filter((n) => !series.includes(n));
    const width = compact ? 440 : Math.max(extra.length ? 1080 : 880, series.length * 200 + 160);
    series.forEach((node, i) =>
      points.set(
        node.id,
        compact
          ? {
              x: 220,
              y: 150 + i * 160,
            }
          : {
              x: 170 + i * 200,
              y: 260,
            },
      ),
    );
    extra.forEach((node, i) =>
      points.set(
        node.id,
        compact
          ? {
              x: 220,
              y: series.length * 160 + 220 + i * 210,
            }
          : {
              x: (width / 4) * ((i % 3) + 1),
              y: 620 + Math.floor(i / 3) * 210,
            },
      ),
    );
    return {
      points,
      regions,
      decorations,
      width,
      height: compact
        ? Math.max(650, series.length * 160 + extra.length * 210 + 180)
        : 650 + Math.ceil(extra.length / 3) * 210,
    };
  }
  if (layout === 'algorithm') {
    const width = compact ? 440 : 900;
    const panel = explanationNodeSize(nodes[0], scene, compact).height;
    nodes.forEach((node, i) =>
      points.set(node.id, {
        x: width / 2,
        y: i ? panel + 300 + (i - 1) * 220 : panel / 2 + 110,
      }),
    );
    return {
      points,
      regions,
      decorations,
      width,
      height: Math.max(680, panel + 350 + Math.max(0, nodes.length - 1) * 220),
    };
  }
  if (layout === 'funnel') {
    const width = compact ? 440 : 720;
    nodes.forEach((node, i) =>
      points.set(node.id, {
        x: width / 2,
        y: 150 + i * 185,
      }),
    );
    return {
      points,
      regions,
      decorations,
      width,
      height: Math.max(650, nodes.length * 185 + 100),
    };
  }
  if (layout === 'balance') {
    const width = compact ? 850 : 1160;
    const split = (scene.groups || [])[0]?.id;
    const counts = [0, 0];
    nodes.forEach((node, i) => {
      const side = split ? Number(node.group !== split) : Number(i >= Math.ceil(nodes.length / 2));
      points.set(node.id, {
        x: side ? width - 205 : 205,
        y: 320 + counts[side]++ * 170,
      });
    });
    return {
      points,
      regions,
      decorations,
      width,
      height: Math.max(760, Math.max(...counts) * 170 + 440),
    };
  }
  if (layout === 'causal') {
    const base = richPositionScene(scene, 'flow', compact);
    for (const p of base.points.values()) p.y *= 1.2;
    return {
      ...base,
      regions: [],
      height: base.height * 1.2,
    };
  }
  const columns = compact ? 1 : Math.min(4, nodes.length);
  const width = compact ? 440 : Math.max(920, columns * 330 + 80);
  nodes.forEach((node, i) =>
    points.set(node.id, {
      x: compact ? width / 2 : 205 + (i % columns) * 330,
      y: 200 + Math.floor(i / columns) * 310,
    }),
  );
  return {
    points,
    regions,
    decorations,
    width,
    height: Math.max(680, Math.ceil(nodes.length / columns) * 310 + 100),
  };
}
function explanationText(
  group: SVGGElement,
  content: string | number,
  x: number,
  y: number,
  attrs: SvgAttributes = {},
) {
  group.append(
    visualElement(
      'text',
      {
        x,
        y,
        fill: '#30362f',
        'font-family': 'DM Sans, sans-serif',
        'font-size': 16,
        ...attrs,
      },
      content,
    ),
  );
}
function explanationLabel(
  group: SVGGElement,
  node: SceneNode,
  x: number,
  y: number,
  centered = true,
  color = '#30362f',
) {
  visualTextLines(node.label, 22, 2).forEach((line, i) =>
    explanationText(group, line, x, y + i * 24, {
      'text-anchor': centered ? 'middle' : 'start',
      'font-family': 'Instrument Serif, Georgia, serif',
      'font-size': 27,
      fill: color,
    }),
  );
}
function explanationDetail(
  group: SVGGElement,
  node: SceneNode,
  x: number,
  y: number,
  centered = true,
  color = '#697169',
) {
  visualTextLines(node.detail.replace(/^Proposed:\s*/i, ''), 32, 2).forEach((line, i) => {
    if (line)
      explanationText(group, line, x, y + i * 18, {
        'text-anchor': centered ? 'middle' : 'start',
        'font-size': 14,
        fill: color,
      });
  });
}
export function renderExplanationNode(
  node: SceneNode,
  scene: Scene,
  compact: boolean,
  frameIndex = 0,
) {
  const item = illustrationFor(scene, node);
  if (!item) return null;
  const group = visualElement('g', {
    class: 'concept-content',
    'data-explanation': item.kind,
    'data-kind': node.kind,
  });
  group.append(visualElement('title', {}, node.label + ': ' + node.detail));
  const palette = visualPalette[node.tone || 'accent'] || visualPalette.accent;
  const size = explanationNodeSize(node, scene, compact);
  const proposed = node.state === 'proposed' || item.state === 'proposed';
  const dash = proposed
    ? {
        'stroke-dasharray': '5 4',
      }
    : {};
  if (['journey', 'cause', 'concept'].includes(item.kind)) {
    const radius =
      item.kind === 'concept' && node.emphasis === 'hero' ? 78 : item.kind === 'cause' ? 67 : 58;
    if (item.kind === 'cause')
      group.append(
        visualElement('circle', {
          cy: -25,
          r: radius + 12,
          fill: 'none',
          stroke: palette.line,
          'stroke-opacity': 0.45,
          ...dash,
        }),
      );
    group.append(
      visualElement('circle', {
        cy: -25,
        r: radius,
        fill: palette.wash,
        stroke: palette.line,
        ...dash,
      }),
    );
    group.append(
      visualIcon(
        node.icon === 'none' ? (item.kind === 'journey' ? 'person' : 'idea') : node.icon || 'none',
        -22,
        -47,
        44,
        palette.ink,
      ),
    );
    explanationLabel(group, node, 0, 73);
    explanationDetail(group, node, 0, 124);
    if (proposed || node.state === 'blocked')
      explanationText(group, proposed ? 'Proposed' : 'Friction', 0, -105, {
        'text-anchor': 'middle',
        'font-size': 14,
        fill: '#b9583c',
      });
    return group;
  }
  if (item.kind === 'algorithm' && item.node_ids[0] === node.id) {
    const w = size.width;
    const step = item.steps[frameIndex] || null;
    const left = -w / 2;
    const top = -size.height / 2 + 10;
    const bottom = size.height / 2 - 10;
    group.append(
      visualElement('rect', {
        x: left,
        y: top,
        width: w,
        height: size.height - 20,
        rx: 18,
        fill: '#303b40',
        stroke: '#52696b',
        ...dash,
      }),
    );
    explanationText(
      group,
      visualTextLines(node.label, compact ? 25 : 48, 1)[0],
      left + 24,
      top + 40,
      {
        'font-family': 'Instrument Serif, Georgia, serif',
        'font-size': 29,
        fill: '#f5f3eb',
      },
    );
    explanationText(
      group,
      item.variant === 'stack'
        ? 'CALL STACK'
        : item.variant === 'pointers'
          ? 'REFERENCES'
          : 'ARRAY',
      left + 24,
      top + 69,
      {
        'font-family': 'IBM Plex Mono, monospace',
        'font-size': 12,
        fill: '#abc4c5',
        'letter-spacing': 1,
      },
    );
    if (!step) {
      explanationText(group, 'Describe an input to step through it.', left + 24, 0, {
        'font-size': 16,
        fill: '#d2ddda',
      });
      explanationDetail(group, node, left + 24, 65, false, '#d2ddda');
      return group;
    }
    group.setAttribute('data-frame', String(frameIndex));
    const stack = item.variant === 'stack';
    const columns = stack ? 1 : Math.min(compact ? 4 : 8, step.values.length);

    const cellW = stack ? w - 68 : Math.min(66, (w - 58) / columns);
    const cellH = stack ? 28 : compact ? 44 : 52;
    step.values.forEach((value, index) => {
      const row = Math.floor(index / columns);
      const col = index % columns;
      const x = stack ? left + 34 : (-columns * cellW) / 2 + col * cellW;
      const y = stack ? bottom - 100 - row * 32 : (compact ? -67 : -47) + row * (compact ? 62 : 80);
      const active = step.active_indices.includes(index);
      group.append(
        visualElement('rect', {
          x,
          y,
          width: cellW - (stack ? 0 : 5),
          height: cellH,
          rx: 6,
          fill: active ? '#d77a50' : '#40545a',
          stroke: active ? '#ecae77' : '#60797c',
        }),
      );
      const font = Math.max(12, Math.min(22, ((cellW - 12) / Math.max(1, value.length)) * 1.5));
      const display = visualTextLines(
        value,
        Math.max(2, Math.floor((cellW - 14) / (font * 0.65))),
        1,
      )[0];
      explanationText(group, display, x + (cellW - (stack ? 0 : 5)) / 2, y + cellH / 2 + 7, {
        'text-anchor': 'middle',
        'font-family': 'IBM Plex Mono, monospace',
        'font-size': font,
        fill: '#f8f5eb',
      });
      if (!stack)
        explanationText(group, String(index), x + (cellW - 5) / 2, y + cellH + 19, {
          'text-anchor': 'middle',
          'font-size': 12,
          fill: '#adc1bf',
        });
      if (step.pointer === index)
        group.append(
          visualElement('path', {
            d: `M ${x + cellW / 2} ${y - 9} l -5 -8 h 10 Z`,
            fill: '#e9ba7d',
          }),
        );
    });
    explanationText(group, `${frameIndex + 1} / ${item.steps.length}`, w / 2 - 24, top + 69, {
      'text-anchor': 'end',
      'font-size': 14,
      fill: '#abc4c5',
    });
    visualTextLines(step.label, compact ? 34 : 67, 2).forEach((line, i) =>
      explanationText(group, line, left + 24, bottom - 45 + i * 20, {
        fill: '#e4e9e0',
        'font-size': 15,
      }),
    );
    return group;
  }
  if (item.kind === 'chart') {
    const domain = chartDomain(scene, item);
    const index = domain?.nodes.findIndex((n) => n.id === node.id) ?? -1;
    if (!domain || index < 0) return null;
    const amount = domain.values[index]!.number;
    const zero = (0 - domain.min) / domain.span;
    const position = (amount - domain.min) / domain.span;
    if (compact) {
      const x0 = -145 + zero * 290;
      const x = -145 + position * 290;
      explanationText(group, visualTextLines(node.label, 29, 1)[0], -150, -36, {
        'font-size': 17,
      });
      group.append(
        visualElement('path', {
          d: 'M -145 0 H 145',
          stroke: '#dce1d7',
          'stroke-width': 1,
        }),
      );
      if (item.variant === 'line')
        group.append(
          visualElement('circle', {
            cx: x,
            cy: 0,
            r: 6,
            fill: palette.ink,
          }),
        );
      else
        group.append(
          visualElement('rect', {
            'data-measured-value': node.value || '',
            x: Math.min(x0, x),
            y: -13,
            width: Math.abs(x - x0),
            height: 26,
            rx: 3,
            fill: palette.ink,
            ...dash,
          }),
        );
      explanationText(group, node.value || '', -150, 44, {
        'font-family': 'Instrument Serif, Georgia, serif',
        'font-size': 26,
        fill: palette.ink,
      });
    } else {
      const y0 = 90 - zero * 220;
      const y = 90 - position * 220;
      if (item.variant === 'line')
        group.append(
          visualElement('circle', {
            cx: 0,
            cy: y,
            r: 7,
            fill: palette.ink,
            stroke: '#f7f5f0',
            'stroke-width': 3,
          }),
        );
      else
        group.append(
          visualElement('rect', {
            'data-measured-value': node.value || '',
            x: -39,
            y: Math.min(y0, y),
            width: 78,
            height: Math.abs(y - y0),
            rx: 4,
            fill: palette.ink,
            ...dash,
          }),
        );
      explanationText(group, node.value || '', 0, y + (amount < 0 ? 27 : -15), {
        'text-anchor': 'middle',
        'font-family': 'Instrument Serif, Georgia, serif',
        'font-size': 29,
        fill: palette.ink,
      });
      visualTextLines(node.label, 15, 2).forEach((line, i) =>
        explanationText(group, line, 0, 131 + i * 19, {
          'text-anchor': 'middle',
          'font-size': 15,
        }),
      );
    }
    return group;
  }
  if (item.kind === 'funnel') {
    const index = item.node_ids.indexOf(node.id);
    const total = item.node_ids.length;
    const top = (compact ? 350 : 480) - (index / Math.max(1, total - 1)) * (compact ? 140 : 220);
    const bottom = top - 28;
    group.append(
      visualElement('path', {
        d: `M ${-top / 2} -65 H ${top / 2} L ${bottom / 2} 65 H ${-bottom / 2} Z`,
        fill: palette.wash,
        stroke: palette.line,
        ...dash,
      }),
    );
    const mainLines = visualTextLines(
      node.value || '' || node.label,
      Math.max(12, Math.floor((bottom - 24) / 14)),
      2,
    );
    mainLines.forEach((line, i) =>
      explanationText(group, line, 0, (mainLines.length === 2 ? -17 : -7) + i * 28, {
        'text-anchor': 'middle',
        'font-family': 'Instrument Serif, Georgia, serif',
        'font-size': 27,
        fill: palette.ink,
      }),
    );
    const detail = node.value || '' ? node.label : node.detail;
    visualTextLines(detail, Math.max(18, Math.floor(bottom / 8)), 2).forEach((line, i) =>
      explanationText(group, line, 0, (mainLines.length === 2 ? 36 : 22) + i * 18, {
        'text-anchor': 'middle',
        'font-size': 14,
      }),
    );
    return group;
  }
  if (item.kind === 'balance') {
    group.append(
      visualElement('circle', {
        cx: -110,
        cy: -10,
        r: 25,
        fill: palette.wash,
        stroke: palette.line,
        ...dash,
      }),
      visualIcon(node.icon === 'none' ? 'idea' : node.icon || 'none', -124, -24, 28, palette.ink),
    );
    visualTextLines(node.label, 19, 2).forEach((line, i) =>
      explanationText(group, line, -72, -18 + i * 24, {
        'font-family': 'Instrument Serif, Georgia, serif',
        'font-size': 25,
      }),
    );
    visualTextLines(node.value || '' || node.detail, 30, 2).forEach((line, i) =>
      explanationText(group, line, -140, 44 + i * 18, {
        'font-size': 14,
        fill: '#687166',
      }),
    );
    return group;
  }
  if (item.kind === 'transform') {
    const before = node.group === (scene.groups || [])[0]?.id;
    group.append(
      visualElement('path', {
        d: 'M -130 -56 H 130 V 56 H -130 Z',
        fill: before ? 'none' : palette.wash,
        stroke: palette.line,
        ...(before || proposed
          ? {
              'stroke-dasharray': '5 4',
            }
          : {}),
      }),
    );
    group.append(visualIcon(node.icon || 'none', -115, -42, 21, palette.ink));
    explanationLabel(group, node, -80, -18, false, before ? '#737b70' : palette.ink);
    explanationDetail(group, node, -112, 30, false);
    return group;
  }
  return null;
}
export function renderExplanationBackdrop(
  scene: Scene,
  records: Map<string, { point: Point; size?: Size | null }>,
  compact: boolean,
) {
  const group = visualElement('g', {
    'data-explanation-scenery': scene.type,
  });
  for (const item of scene.illustrations || []) {
    const points = item.node_ids
      .map((id) => records.get(id)?.point)
      .filter((value): value is NonNullable<typeof value> => !!value);
    if (!points.length) continue;
    if (item.kind === 'journey') {
      const d = points.map((p, i) => `${i ? 'L' : 'M'} ${p.x} ${p.y - 25}`).join(' ');
      group.append(
        visualElement('path', {
          d,
          fill: 'none',
          stroke: '#c4d1c2',
          'stroke-width': 3,
          'stroke-dasharray': '4 7',
        }),
      );
    }
    if (item.kind === 'chart') {
      const domain = chartDomain(scene, item);
      if (!domain) continue;
      const zero = (0 - domain.min) / domain.span;
      if (!compact)
        group.append(
          visualElement('path', {
            d: `M ${points[0].x - 75} ${points[0].y + 90 - zero * 220} H ${points.at(-1)!.x + 75}`,
            stroke: '#bbc7bb',
            'stroke-width': 1,
          }),
        );
      if (item.variant === 'line') {
        const d = points
          .map((p, i) => {
            const ratio = (domain.values[i]!.number - domain.min) / domain.span;
            return `${i ? 'L' : 'M'} ${p.x + (compact ? -145 + ratio * 290 : 0)} ${p.y + (compact ? 0 : 90 - ratio * 220)}`;
          })
          .join(' ');
        group.append(
          visualElement('path', {
            d,
            stroke: '#638b7e',
            'stroke-width': 3,
            fill: 'none',
          }),
        );
      }
    }
    if (item.kind === 'balance') {
      const xs = points.map((p) => p.x);
      const left = Math.min(...xs);
      const right = Math.max(...xs);
      const center = (left + right) / 2;
      const top = Math.min(...points.map((p) => p.y)) - 165;
      const bottom = Math.max(...points.map((p) => p.y)) + 90;
      group.append(
        visualElement('path', {
          d: `M ${left} ${top + 30} L ${center} ${top} L ${right} ${top + 30} M ${center} ${top} V ${bottom + 50} M ${center - 60} ${bottom + 50} H ${center + 60}`,
          fill: 'none',
          stroke: '#819383',
          'stroke-width': 3,
        }),
      );
      for (const x of [left, right])
        group.append(
          visualElement('path', {
            d: `M ${x - 160} ${bottom - 20} Q ${x} ${bottom + 50} ${x + 160} ${bottom - 20} M ${x - 160} ${bottom - 20} L ${x} ${top + 30} L ${x + 160} ${bottom - 20}`,
            fill: 'none',
            stroke: '#b9c7b7',
            'stroke-width': 1.5,
          }),
        );
      (scene.groups || []).slice(0, 2).forEach((g, i) =>
        explanationText(group, g.label, i ? right : left, top - 20, {
          'text-anchor': 'middle',
          'font-family': 'Instrument Serif, Georgia, serif',
          'font-size': 27,
        }),
      );
    }
  }
  return group;
}
