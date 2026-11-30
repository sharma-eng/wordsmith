import type {
  Scene,
  SceneNode,
  Drawing,
  SceneEdge,
  Point,
  Size,
  Layout,
  Region,
  Decoration,
  FreeformScene,
} from '../shared/scene.ts';
export interface NodeRecord {
  group: SVGGElement;
  halo: SVGElement;
  content: SVGGElement;
  point: Point;
  target: Point;
  origin?: Point;
  signature: string;
  semanticSignature: string;
  node: SceneNode;
  size?: Size | null;
  suppressHalo?: boolean;
  drawing?: Drawing;
}
export interface EdgeRecord {
  group: SVGGElement;
  path: SVGPathElement;
  current: SVGPathElement;
  label: SVGGElement;
  edge: SceneEdge;
}
interface RegionRecord {
  group: SVGGElement;
  rect: SVGRectElement;
  label: SVGTextElement;
  ordinal: SVGTextElement;
  rule: SVGPathElement;
  point: Region;
  origin?: Region;
  target?: Region;
}
interface MarkRecord {
  group: SVGGElement;
  shape: SVGElement;
  kind: string;
  nodeId: string;
  point: Decoration;
  origin?: Decoration;
  target?: Decoration;
}
import { createSvgElement as canvasElement } from './svg.ts';
import { positionScene } from './scene.ts';
import { richPositionScene } from './rich-scene.ts';
import { visualTextLines, visualPalette, renderRichNode } from './visual-components.ts';
import {
  explanationPositionScene,
  explanationNodeSize,
  renderExplanationNode,
  renderExplanationBackdrop,
  illustrationFor,
} from './explanation-components.ts';
import { freeformPositions, renderFreeformDrawing } from './freeform.ts';

function canvasLines(text: string, width: number, max = 2) {
  const result = [''];
  for (let word of text.split(/\s+/)) {
    while (word.length > width) {
      if (result.at(-1)) result.push('');
      result[result.length - 1] = word.slice(0, width);
      word = word.slice(width);
      result.push('');
    }
    if ((result.at(-1) + ' ' + word).trim().length > width) result.push(word);
    else result[result.length - 1] += (result.at(-1) ? ' ' : '') + word;
  }
  if (result.length > max) result[max - 1] = result[max - 1].slice(0, width - 1) + '…';
  return result.slice(0, max);
}
function canvasLayout(scene: Scene, layout: string, compact: boolean): Layout {
  if (Array.isArray(scene.groups)) {
    const positions =
      explanationPositionScene(scene, layout, compact) || richPositionScene(scene, layout, compact);
    const header = compact ? 120 : 100;
    for (const point of positions.points.values()) point.y += header;
    for (const region of positions.regions || []) region.y += header;
    for (const mark of positions.decorations || []) {
      mark.y += header;
      if (mark.y2 !== undefined) mark.y2 += header;
    }
    return {
      ...positions,
      height: positions.height + header,
    };
  }
  let positions = positionScene(scene, layout);
  if (compact && ['flow', 'architecture'].includes(layout) && scene.edges.length) {
    const layers = new Map<number, SceneNode[]>();
    for (const node of scene.nodes) {
      const rank = positions.points.get(node.id)!.x;
      if (!layers.has(rank)) layers.set(rank, []);
      layers.get(rank)!.push(node);
    }
    const ordered = [...layers.entries()].sort((a, b) => a[0] - b[0]);
    const width = Math.max(500, Math.max(...ordered.map(([, nodes]) => nodes.length)) * 245 + 65);
    const height = Math.max(620, ordered.length * 165 + 70);
    const points = new Map<string, Point>();
    ordered.forEach(([, nodes], rank) =>
      nodes.forEach((node, index) =>
        points.set(node.id, {
          x: width / 2 + (index - (nodes.length - 1) / 2) * 245,
          y: 85 + rank * 165,
        }),
      ),
    );
    positions = {
      points,
      width,
      height,
    };
  }
  return positions;
}
function canvasEdgeGeometry(
  a: Point,
  b: Point,
  compact: boolean,
  aSize?: Size | null,
  bSize?: Size | null,
) {
  if (aSize && bSize) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (Math.abs(dy) > Math.abs(dx) * 0.8 && Math.abs(dy) > 100) {
      if (dy > 0) {
        const ay = a.y + aSize.height / 2 + 7;
        const by = b.y - bSize.height / 2 - 13;
        const middle = (ay + by) / 2;
        return {
          d: `M ${a.x} ${ay} C ${a.x} ${middle} ${b.x} ${middle} ${b.x} ${by}`,
          x: (a.x + b.x) / 2 + (Math.abs(dx) < 50 ? 38 : 0),
          y: middle - 8,
        };
      }
      const right = Math.max(a.x + aSize.width / 2, b.x + bSize.width / 2) + 52;
      return {
        d: `M ${a.x + aSize.width / 2 + 5} ${a.y} C ${right} ${a.y} ${right} ${b.y} ${b.x + bSize.width / 2 + 13} ${b.y}`,
        x: right + 12,
        y: (a.y + b.y) / 2,
      };
    }
    if (dx < -80) {
      const bottom = Math.max(a.y + aSize.height / 2, b.y + bSize.height / 2) + 64;
      return {
        d: `M ${a.x} ${a.y + aSize.height / 2 + 5} C ${a.x} ${bottom} ${b.x} ${bottom} ${b.x} ${b.y + bSize.height / 2 + 13}`,
        x: (a.x + b.x) / 2,
        y: bottom + 8,
      };
    }
    const direction = Math.sign(dx) || 1;
    const ax = a.x + direction * (aSize.width / 2 + 6);
    const bx = b.x - direction * (bSize.width / 2 + 13);
    const mid = (ax + bx) / 2;
    return {
      d: `M ${ax} ${a.y} C ${mid} ${a.y} ${mid} ${b.y} ${bx} ${b.y}`,
      x: mid,
      y: (a.y + b.y) / 2 - 12,
    };
  }
  let d;
  let x;
  let y;
  if (compact && Math.abs(b.y - a.y) > 80) {
    const direction = Math.sign(b.y - a.y);
    const ay = a.y + direction * 56;
    const by = b.y - direction * 63;
    const mid = (ay + by) / 2;
    d = `M ${a.x} ${ay} C ${a.x} ${mid} ${b.x} ${mid} ${b.x} ${by}`;
    x = (a.x + b.x) / 2 + (Math.abs(a.x - b.x) < 40 ? 28 : 0);
    y = mid - 10;
  } else if (Math.abs(b.x - a.x) > 110) {
    const direction = Math.sign(b.x - a.x);
    const ax = a.x + direction * 105;
    const bx = b.x - direction * 112;
    if (direction > 0) {
      const mid = (ax + bx) / 2;
      d = `M ${ax} ${a.y} C ${mid} ${a.y} ${mid} ${b.y} ${bx} ${b.y}`;
      x = mid;
      y = (a.y + b.y) / 2 - 13;
    } else {
      const bottom = Math.max(a.y, b.y) + 110;
      d = `M ${a.x} ${a.y + 56} C ${a.x} ${bottom} ${b.x} ${bottom} ${b.x} ${b.y + 63}`;
      x = (a.x + b.x) / 2;
      y = bottom - 12;
    }
  } else {
    const direction = Math.sign(b.y - a.y) || 1;
    const ay = a.y + direction * 56;
    const by = b.y - direction * 63;
    d = `M ${a.x} ${ay} L ${b.x} ${by}`;
    x = (a.x + b.x) / 2 + 28;
    y = (ay + by) / 2;
  }
  return {
    d,
    x,
    y,
  };
}
export class CanvasRenderer {
  svg;
  onSize;
  declare nodes: Map<string, NodeRecord>;
  declare edges: Map<string, EdgeRecord>;
  declare regions: Map<string, RegionRecord>;
  declare marks: Map<string, MarkRecord>;
  declare focusIds: string[];
  size;
  declare frame: number | null;
  declare animations: Set<Animation>;
  declare scene: Scene | null;
  motionPreference;
  declare onDraw: (() => void) | undefined;
  declare title: SVGTitleElement;
  declare regionLayer: SVGGElement;
  declare markLayer: SVGGElement;
  declare explanationLayer: SVGGElement;
  declare heading: SVGGElement;
  declare edgeLayer: SVGGElement;
  declare nodeLayer: SVGGElement;
  declare compact: boolean;
  declare targetSize: Size;
  declare layout: string;

  constructor(svg: SVGSVGElement, onSize: (size: Size) => void) {
    this.svg = svg;
    this.onSize = onSize;
    this.nodes = new Map();
    this.edges = new Map();
    this.regions = new Map();
    this.marks = new Map();
    this.focusIds = [];
    this.size = {
      width: 1100,
      height: 660,
    };
    this.frame = null;
    this.animations = new Set();
    this.scene = null;
    this.motionPreference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    this.motionPreference?.addEventListener?.('change', () => {
      if (!this.motionPreference.matches) return;
      for (const animation of this.animations) animation.cancel();
      this.animations.clear();
      this.finish();
    });
  }
  get moving() {
    return !!window.requestAnimationFrame && !this.motionPreference?.matches;
  }
  animate(element: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
    if (!this.moving || !element.animate) return;
    const animation = element.animate(frames, options);
    this.animations.add(animation);
    animation.finished.then(
      () => this.animations.delete(animation),
      () => this.animations.delete(animation),
    );
    return animation;
  }
  cancelFrame() {
    if (this.frame !== null) window.cancelAnimationFrame?.(this.frame);
    this.frame = null;
  }
  clear() {
    this.cancelFrame();
    for (const animation of this.animations) animation.cancel();
    this.animations.clear();
    this.nodes.clear();
    this.edges.clear();
    this.regions.clear();
    this.marks.clear();
    this.focusIds = [];
    this.svg.replaceChildren();
    this.scene = null;
    this.size = {
      width: 1100,
      height: 660,
    };
    this.onSize(this.size);
    this.onDraw?.();
  }
  initialize(title: string) {
    this.title = canvasElement('title', {}, title);
    const marker = canvasElement('marker', {
      id: 'arrow',
      viewBox: '0 0 10 10',
      refX: 9,
      refY: 5,
      markerWidth: 6,
      markerHeight: 6,
      orient: 'auto',
    });
    marker.append(
      canvasElement('path', {
        d: 'M 0 0 L 10 5 L 0 10 z',
        fill: '#938d81',
      }),
    );
    const defs = canvasElement('defs');
    defs.append(marker);
    this.regionLayer = canvasElement('g', {
      class: 'canvas-regions',
    });
    this.markLayer = canvasElement('g', {
      class: 'canvas-story',
    });
    this.explanationLayer = canvasElement('g', {
      class: 'canvas-explanations',
    });
    this.heading = canvasElement('g', {
      class: 'canvas-heading',
    });
    this.edgeLayer = canvasElement('g', {
      class: 'canvas-connections',
    });
    this.nodeLayer = canvasElement('g', {
      class: 'canvas-concepts',
    });
    this.svg.append(
      this.title,
      defs,
      this.regionLayer,
      this.explanationLayer,
      this.markLayer,
      this.edgeLayer,
      this.nodeLayer,
      this.heading,
    );
  }
  nodeContent(node: SceneNode, compact: boolean, rich = false, scene: Scene | null = null) {
    if (rich)
      return (
        (scene && renderExplanationNode(node, scene, compact)) || renderRichNode(node, compact)
      );
    const group = canvasElement('g', {
      class: 'concept-content',
    });
    const color = '#fbfaf6';
    const proposed = /^Proposed\b/i.test(node.detail);
    const outline = proposed
      ? {
          'stroke-dasharray': '4 3',
        }
      : {};
    group.append(canvasElement('title', {}, node.label + (node.detail ? ': ' + node.detail : '')));
    if (node.kind === 'decision')
      group.append(
        canvasElement('path', {
          class: 'node-shell',
          d: 'M 0 -63 L 113 0 L 0 63 L -113 0 Z',
          fill: color,
          stroke: '#c9c3b6',
          'stroke-width': 1,
          ...outline,
        }),
      );
    else {
      if (node.kind === 'queue')
        group.append(
          canvasElement('rect', {
            x: -99,
            y: -62,
            width: 198,
            height: 107,
            rx: 10,
            fill: '#eeebe3',
            stroke: '#d6d0c4',
          }),
        );
      group.append(
        canvasElement('rect', {
          class: 'node-shell',
          x: -105,
          y: -55,
          width: 210,
          height: 110,
          rx: node.kind === 'database' ? 17 : 4,
          fill: color,
          stroke: '#cec8bd',
          'stroke-width': 1,
          ...outline,
        }),
      );
      if (node.kind === 'database')
        group.append(
          canvasElement('ellipse', {
            cx: 0,
            cy: -43,
            rx: 105,
            ry: 12,
            fill: '#f3f0e9',
            stroke: '#cec8bd',
          }),
        );
    }
    if (!compact || proposed)
      group.append(
        canvasElement(
          'text',
          {
            x: 0,
            y: node.kind === 'database' ? -18 : -32,
            'text-anchor': 'middle',
            fill: proposed ? '#cb4b31' : '#8d8679',
            'font-size': compact ? 10 : 8,
            'font-family': 'IBM Plex Mono, monospace',
            'letter-spacing': 1.1,
          },
          proposed ? 'PROPOSED' : node.kind.toUpperCase(),
        ),
      );
    const labelLines = canvasLines(node.label, compact ? 18 : node.kind === 'decision' ? 17 : 23);
    const base = (node.kind === 'database' ? 7 : 0) - (labelLines.length - 1) * 7;
    labelLines.forEach((line, i) =>
      group.append(
        canvasElement(
          'text',
          {
            x: 0,
            y: base + i * 17,
            'text-anchor': 'middle',
            fill: '#312e28',
            'font-size': compact ? 20 : 16,
            'font-family': node.kind === 'code' ? 'monospace' : 'DM Sans, sans-serif',
            'font-weight': 500,
          },
          line,
        ),
      ),
    );
    const detail = proposed ? node.detail.replace(/^Proposed\b[\s·:—-]*/i, '') : node.detail;
    if (!compact && detail && node.kind !== 'decision')
      group.append(
        canvasElement(
          'text',
          {
            x: 0,
            y: 34,
            'text-anchor': 'middle',
            fill: '#8b8376',
            'font-size': 10,
          },
          canvasLines(detail, 31, 1)[0],
        ),
      );
    return group;
  }
  compose(positions: Layout, next: Scene, layout: string, compact: boolean) {
    const regions = new Set();
    for (const region of positions.regions || []) {
      regions.add(region.id);
      let record = this.regions.get(region.id);
      if (!record) {
        const tone =
          next.nodes.find((node) => node.group === region.id && node.tone !== 'neutral')?.tone ||
          ['accent', 'positive', 'caution', 'neutral'][((region.ordinal || 0) - 1) % 4];
        const palette = visualPalette[tone] || visualPalette.neutral;
        const group = canvasElement('g', {
          'data-region': region.id,
        });
        const rect = canvasElement('rect', {
          rx: 12,
          fill: palette.wash,
          'fill-opacity': 0.65,
          stroke: palette.line,
          'stroke-opacity': 0.55,
          'stroke-width': 0.8,
        });
        const label = canvasElement('text', {
          x: 25,
          y: 40,
          'font-family': 'Instrument Serif, Georgia, serif',
          'font-size': 26,
          fill: '#394038',
        });
        const ordinal = canvasElement('text', {
          y: 34,
          'font-family': 'IBM Plex Mono, monospace',
          'font-size': 9,
          fill: palette.ink,
        });
        const rule = canvasElement('path', {
          fill: 'none',
          stroke: palette.line,
          'stroke-width': 0.8,
        });
        group.append(rect, label, ordinal, rule);
        this.regionLayer.append(group);
        record = {
          group,
          rect,
          label,
          ordinal,
          rule,
          point: {
            ...region,
          },
        };
        this.regions.set(region.id, record);
        this.animate(
          group,
          [
            {
              opacity: 0,
            },
            {
              opacity: 1,
            },
          ],
          {
            duration: 400,
          },
        );
      }
      record.label.textContent = region.label || '';
      record.ordinal.textContent = String(region.ordinal).padStart(2, '0');
      record.origin = {
        ...record.point,
      };
      record.target = {
        ...region,
      };
    }
    for (const [id, record] of this.regions)
      if (!regions.has(id)) {
        record.group.remove();
        this.regions.delete(id);
      }
    const marks = new Set();
    for (const mark of positions.decorations || []) {
      const id = mark.kind + '-' + mark.id;
      marks.add(id);
      let record = this.marks.get(id);
      if (!record) {
        const group = canvasElement('g', {
          'data-story-mark': mark.id,
        });
        const shape =
          mark.kind === 'line'
            ? canvasElement('path', {
                fill: 'none',
                stroke: '#bcc9c8',
                'stroke-width': 1.4,
                pathLength: 1,
              })
            : canvasElement('circle', {
                r: 6,
                fill: '#f7f5f0',
                stroke: '#5f837a',
                'stroke-width': 1.5,
              });
        group.append(shape);
        if (mark.kind === 'stop')
          group.append(
            canvasElement(
              'text',
              {
                x: 0,
                y: -22,
                'text-anchor': 'middle',
                'font-size': 10,
                'font-family': 'IBM Plex Mono, monospace',
                fill: '#7a847a',
              },
              String(mark.ordinal).padStart(2, '0'),
            ),
          );
        this.markLayer.append(group);
        record = {
          group,
          shape,
          kind: mark.kind,
          nodeId: mark.id,
          point: {
            ...mark,
          },
        };
        this.marks.set(id, record);
        this.animate(
          group,
          [
            {
              opacity: 0,
            },
            {
              opacity: 1,
            },
          ],
          {
            duration: 420,
          },
        );
      }
      record.origin = {
        ...record.point,
      };
      record.target = {
        ...mark,
      };
    }
    for (const [id, record] of this.marks)
      if (!marks.has(id)) {
        record.group.remove();
        this.marks.delete(id);
      }
    this.heading.replaceChildren();
    if (Array.isArray(next.groups)) {
      const label = {
        flow: 'THE FLOW OF AN IDEA',
        architecture: 'A SYSTEM, TAKING SHAPE',
        mindmap: 'CONNECTED THINKING',
        cards: 'THE ESSENTIAL IDEAS',
        timeline: 'A STORY IN SEQUENCE',
        comparison: 'OPTIONS AND TRADEOFFS',
        layers: 'HOW THE PIECES FIT',
        journey: 'THROUGH SOMEONE’S EYES',
        causal: 'ONE THING LEADS TO ANOTHER',
        transformation: 'FROM HERE TO WHAT COMES NEXT',
        algorithm: 'A THOUGHT, STEP BY STEP',
        chart: 'THE NUMBERS YOU DESCRIBED',
        funnel: 'FROM POSSIBILITIES TO A CHOICE',
        balance: 'HOLDING TWO IDEAS IN BALANCE',
      }[layout];
      this.heading.append(
        canvasElement(
          'text',
          {
            x: 40,
            y: 22,
            'font-family': 'IBM Plex Mono, monospace',
            'font-size': 9,
            'letter-spacing': 1.5,
            fill: '#7a8277',
          },
          label,
        ),
      );
      const font = compact ? 29 : 40;
      const width = Math.max(18, Math.floor((positions.width - 80) / (font * 0.48)));
      visualTextLines(next.title, width, 2).forEach((line, index) =>
        this.heading.append(
          canvasElement(
            'text',
            {
              x: 40,
              y: 64 + index * (font + 2),
              'font-family': 'Instrument Serif, Georgia, serif',
              'font-size': font,
              fill: '#30362f',
            },
            line,
          ),
        ),
      );
    }
  }
  paint(
    next: Scene,
    {
      layout = next.type,
      compact = false,
      focusIds = [],
      partial = false,
    }: { layout?: string; compact?: boolean; focusIds?: string[]; partial?: boolean } = {},
  ) {
    if (next.type === 'freeform') {
      this.paintFreeform(next as FreeformScene, {
        compact,
        focusIds,
        partial,
      });
      return;
    }
    if (this.scene?.type === 'freeform') this.clear();
    if (!next.nodes.length) {
      this.clear();
      return;
    }
    this.cancelFrame();
    if (!this.scene) this.initialize(next.title);
    const wasEmpty = !this.scene;
    const previousSize = {
      ...this.size,
    };
    const positions = canvasLayout(next, layout, compact);
    const added: string[] = [];
    const changed = [];
    const rich = Array.isArray(next.groups);
    this.svg.setAttribute('data-composition', String(layout));
    this.svg.setAttribute('data-rich', String(rich));
    this.compose(positions, next, layout, compact);
    this.title.textContent = next.title;
    this.compact = compact;
    const nextIds = new Set(next.nodes.map((node) => node.id));
    for (const [id, record] of this.nodes)
      if (!nextIds.has(id)) {
        this.nodes.delete(id);
        const animation = this.animate(
          record.group,
          [
            {
              opacity: 1,
            },
            {
              opacity: 0,
            },
          ],
          {
            duration: 180,
            fill: 'forwards',
          },
        );
        if (animation)
          animation.finished.then(
            () => record.group.remove(),
            () => record.group.remove(),
          );
        else record.group.remove();
      }
    for (const node of next.nodes) {
      const target = positions.points.get(node.id)!;
      const semanticSignature = JSON.stringify(node);
      const signature = JSON.stringify([
        semanticSignature,
        compact,
        rich,
        illustrationFor(next, node),
        next.type === 'chart' ? next.nodes.map((n) => [n.id, n.value]) : null,
      ]);
      const size = rich
        ? explanationNodeSize(node, next, compact)
        : {
            width: 210,
            height: 110,
          };
      let record = this.nodes.get(node.id);
      if (!record) {
        const group = canvasElement('g', {
          'data-node': node.id,
          class: 'canvas-concept',
        });
        const halo = canvasElement('rect', {
          class: 'concept-halo',
          x: -115,
          y: -66,
          width: 230,
          height: 132,
          rx: 16,
          fill: '#cb4b31',
          'fill-opacity': 0.045,
          stroke: '#cb4b31',
          'stroke-width': 0.9,
          'stroke-opacity': 0.28,
          opacity: 0,
          'pointer-events': 'none',
        });
        const content = this.nodeContent(node, compact, rich, next);
        group.append(halo, content);
        this.nodeLayer.append(group);
        // New thoughts unfold near their destination, keeping established ideas
        // anchored instead of flying across the canvas.
        record = {
          node,
          group,
          halo,
          content,
          point: {
            x: target.x,
            y: target.y + (this.moving ? 16 : 0),
          },
          signature,
          semanticSignature,
          target,
        };
        this.nodes.set(node.id, record);
        added.push(node.id);
        this.animate(
          content,
          [
            {
              opacity: 0,
            },
            {
              opacity: 1,
            },
          ],
          {
            duration: rich ? 520 : 430,
            delay: rich ? Math.min(3, added.length - 1) * 45 : 0,
            fill: 'backwards',
            easing: 'ease-out',
          },
        );
      } else if (record.signature !== signature) {
        const content = this.nodeContent(node, compact, rich, next);
        record.content.replaceChildren(...Array.from(content.children));
        record.signature = signature;
        if (record.semanticSignature !== semanticSignature) changed.push(node.id);
        record.semanticSignature = semanticSignature;
        this.animate(
          record.content,
          [
            {
              opacity: 0.45,
            },
            {
              opacity: 1,
            },
          ],
          {
            duration: 280,
            easing: 'ease-out',
          },
        );
      }
      record.group.setAttribute('data-rich', String(rich));
      record.group.setAttribute('data-state', String(node.state || 'normal'));
      record.node = node;
      const illustration = illustrationFor(next, node);
      const roundHalo = ['journey', 'cause', 'concept'].includes(illustration?.kind || '');
      record.suppressHalo = ['chart', 'funnel', 'balance'].includes(illustration?.kind || '');
      if (record.halo.localName && record.halo.localName !== (roundHalo ? 'circle' : 'rect')) {
        record.halo = canvasElement(roundHalo ? 'circle' : 'rect', {
          class: 'concept-halo',
          fill: '#cb4b31',
          'fill-opacity': 0.035,
          stroke: '#cb4b31',
          'stroke-width': 0.9,
          'stroke-opacity': 0.28,
          opacity: 0,
        });
        record.group.replaceChildren(record.halo, record.content);
      }
      if (roundHalo) {
        record.halo.setAttribute('cx', String(0));
        record.halo.setAttribute('cy', String(-25));
        record.halo.setAttribute(
          'r',
          String(illustration?.kind === 'cause' ? 87 : node.emphasis === 'hero' ? 91 : 73),
        );
      }
      record.content.setAttribute('data-kind', String(node.kind));
      if (rich && (added.includes(node.id) || changed.includes(node.id))) {
        const meter = record.content.querySelector?.('[data-meter]');
        if (meter)
          this.animate(
            meter,
            [
              {
                strokeDasharray: '0 100',
              },
              {
                strokeDasharray: meter.getAttribute('stroke-dasharray'),
              },
            ],
            {
              duration: 850,
              easing: 'ease-out',
            },
          );
      }
      record.size = rich ? size : null;
      record.halo.setAttribute('x', String(-size.width / 2 - 11));
      record.halo.setAttribute('y', String(-size.height / 2 - 11));
      record.halo.setAttribute('width', String(size.width + 22));
      record.halo.setAttribute('height', String(size.height + 22));
      record.origin = {
        ...record.point,
      };
      record.target = target;
    }
    const nextEdges = new Set();
    for (const edge of next.edges) {
      const key = JSON.stringify([edge.from, edge.to, edge.label]);
      nextEdges.add(key);
      let record = this.edges.get(key);
      if (!record) {
        const group = canvasElement('g', {
          'data-edge': key,
          class: 'canvas-connection',
        });
        const path = canvasElement('path', {
          fill: 'none',
          stroke: '#aaa397',
          'stroke-width': 1.2,
          'marker-end': 'url(#arrow)',
          pathLength: 1,
        });
        const current = canvasElement('path', {
          class: 'connection-current',
          fill: 'none',
          stroke: '#cb4b31',
          'stroke-width': 2,
          pathLength: 1,
          opacity: 0,
          'pointer-events': 'none',
        });
        const label = canvasElement('g', {
          class: 'connection-label',
        });
        if (edge.label) {
          const width = Math.min(155, edge.label.length * 5.8 + 14);
          label.append(
            canvasElement('rect', {
              x: -width / 2,
              y: -11,
              width,
              height: 21,
              rx: 2,
              fill: '#f7f5f0',
              stroke: '#f7f5f0',
            }),
            canvasElement(
              'text',
              {
                x: 0,
                y: 3,
                'text-anchor': 'middle',
                fill: '#7c7569',
                'font-size': 10,
              },
              edge.label,
            ),
          );
        }
        group.append(path, current, label);
        this.edgeLayer.append(group);
        record = {
          group,
          path,
          current,
          label,
          edge,
        };
        this.edges.set(key, record);
        this.animate(
          path,
          [
            {
              strokeDasharray: '1 1',
              strokeDashoffset: 1,
              stroke: '#cb4b31',
              opacity: 0.3,
            },
            {
              strokeDasharray: '1 1',
              strokeDashoffset: 0,
              stroke: '#aaa397',
              opacity: 1,
            },
          ],
          {
            duration: 650,
            easing: 'cubic-bezier(.2,.65,.25,1)',
          },
        );
        this.animate(
          label,
          [
            {
              opacity: 0,
            },
            {
              opacity: 1,
            },
          ],
          {
            duration: 380,
            delay: 180,
            fill: 'backwards',
          },
        );
      }
    }
    for (const [key, record] of this.edges)
      if (!nextEdges.has(key)) {
        this.edges.delete(key);
        const animation = this.animate(
          record.group,
          [
            {
              opacity: 1,
            },
            {
              opacity: 0,
            },
          ],
          {
            duration: 160,
            fill: 'forwards',
          },
        );
        if (animation)
          animation.finished.then(
            () => record.group.remove(),
            () => record.group.remove(),
          );
        else record.group.remove();
      }
    this.scene = next;
    this.targetSize = {
      width: positions.width,
      height: positions.height,
    };
    const attention = focusIds.length ? focusIds : [...added, ...changed].slice(-3);
    if (attention.length) this.focus(attention);
    else if (!partial)
      this.focus(
        this.focusIds.filter((id) => nextIds.has(id)),
        false,
      );
    const duration = 580;
    if (!this.moving) {
      this.finish();
      return;
    }
    const start = performance.now();
    const frame = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / duration));
      const eased = 1 - Math.pow(1 - progress, 3);
      for (const record of this.nodes.values())
        record.point = {
          x: record.origin!.x + (record.target.x - record.origin!.x) * eased,
          y: record.origin!.y + (record.target.y - record.origin!.y) * eased,
        };
      for (const record of [...this.regions.values(), ...this.marks.values()]) {
        const target = record.target!;
        const origin = record.origin!;
        const point = { ...target };
        for (const key of ['x', 'y', 'width', 'height', 'x2', 'y2'] as const)
          if (typeof target[key] === 'number')
            point[key] = origin[key]! + (target[key]! - origin[key]!) * eased;
        record.point = point;
      }
      this.size = wasEmpty
        ? this.targetSize
        : {
            width: previousSize.width + (this.targetSize.width - previousSize.width) * eased,
            height: previousSize.height + (this.targetSize.height - previousSize.height) * eased,
          };
      this.draw();
      this.frame = progress < 1 ? window.requestAnimationFrame(frame) : null;
    };
    frame(start);
  }
  paintFreeform(
    next: FreeformScene,
    {
      compact = false,
      focusIds = [],
      partial = false,
    }: { compact?: boolean; focusIds?: string[]; partial?: boolean } = {},
  ) {
    if (!next.drawings.length) {
      this.clear();
      return;
    }
    if (this.scene && this.scene.type !== 'freeform') this.clear();
    this.cancelFrame();
    if (!this.scene) this.initialize(next.title);
    this.scene = next;
    this.compact = compact;
    this.layout = 'freeform';
    this.title.textContent = next.title;
    this.svg.setAttribute('data-composition', 'freeform');
    this.svg.setAttribute('data-rich', 'true');
    const positions = freeformPositions(next);
    const present = new Set(next.drawings.map((d) => d.id));
    for (const [id, record] of this.nodes)
      if (!present.has(id)) {
        record.group.remove();
        this.nodes.delete(id);
      }
    for (const drawing of next.drawings) {
      const signature = JSON.stringify(drawing);
      const point = positions.points.get(drawing.id)!;
      const node = next.nodes.find((n) => n.id === drawing.id)!;
      let record = this.nodes.get(drawing.id);
      if (!record) {
        const group = canvasElement('g', {
          'data-node': drawing.id,
          class: 'canvas-concept',
          'data-freeform-scope': drawing.id,
        });
        const halo = canvasElement('rect', {
          class: 'concept-halo',
          fill: 'none',
          stroke: '#cb6545',
          'stroke-width': 1,
          'stroke-opacity': 0.22,
          rx: 12,
          opacity: 0,
          'pointer-events': 'none',
        });
        const content = renderFreeformDrawing(drawing);
        group.append(halo, content);
        this.nodeLayer.append(group);
        record = {
          node,
          group,
          halo,
          content,
          point: {
            ...point,
          },
          target: point,
          signature,
          semanticSignature: signature,
          suppressHalo: true,
        };
        this.nodes.set(drawing.id, record);
      } else if (record.signature !== signature) {
        const content = renderFreeformDrawing(drawing);
        record.content.replaceChildren(...Array.from(content.children));
        record.signature = record.semanticSignature = signature;
      }
      record.node = node;
      record.drawing = drawing;
      record.size = {
        width: drawing.width,
        height: drawing.height,
      };
      record.point = {
        ...point,
      };
      record.target = point;
      record.origin = point;
      record.halo.setAttribute('x', String(-drawing.width / 2 - 8));
      record.halo.setAttribute('y', String(-drawing.height / 2 - 8));
      record.halo.setAttribute('width', String(drawing.width + 16));
      record.halo.setAttribute('height', String(drawing.height + 16));
    }
    this.targetSize = this.size = {
      width: positions.width,
      height: positions.height,
    };
    if (focusIds.length) this.focus(focusIds, false);
    else if (!partial)
      this.focus(
        this.focusIds.filter((id) => present.has(id)),
        false,
      );
    this.draw();
  }
  draw() {
    for (const record of this.regions.values()) {
      const p = record.point;
      record.group.setAttribute('transform', `translate(${p.x} ${p.y})`);
      record.rect.setAttribute('width', String(p.width));
      record.rect.setAttribute('height', String(p.height));
      record.ordinal.setAttribute('x', String(p.width - 42));
      record.rule.setAttribute('d', `M 25 62 H ${p.width - 25}`);
    }
    for (const record of this.marks.values()) {
      const p = record.point;
      if (record.kind === 'line')
        record.shape.setAttribute('d', `M ${p.x} ${p.y} L ${p.x2} ${p.y2}`);
      else record.group.setAttribute('transform', `translate(${p.x} ${p.y})`);
    }
    for (const record of this.nodes.values())
      record.group.setAttribute('transform', `translate(${record.point.x} ${record.point.y})`);
    if (this.explanationLayer)
      this.explanationLayer.replaceChildren(
        ...Array.from(
          renderExplanationBackdrop(
            this.scene || {
              title: '',
              type: 'flow',
              edges: [],
              nodes: [],
              illustrations: [],
            },
            this.nodes,
            this.compact,
          ).children,
        ),
      );
    for (const record of this.edges.values()) {
      const a = this.nodes.get(record.edge.from)?.point;
      const b = this.nodes.get(record.edge.to)?.point;
      if (!a || !b) continue;
      const geometry = canvasEdgeGeometry(
        a,
        b,
        this.compact,
        this.nodes.get(record.edge.from)?.size,
        this.nodes.get(record.edge.to)?.size,
      );
      record.path.setAttribute('d', String(geometry.d));
      record.current.setAttribute('d', String(geometry.d));
      record.label.setAttribute('transform', `translate(${geometry.x} ${geometry.y})`);
    }
    this.onSize(this.size);
    this.onDraw?.();
  }
  finish() {
    this.cancelFrame();
    if (!this.scene) return;
    for (const record of this.nodes.values())
      record.point = {
        ...record.target!,
      };
    for (const record of [...this.regions.values(), ...this.marks.values()])
      record.point = {
        ...record.target!,
      };
    this.size = {
      ...this.targetSize,
    };
    this.draw();
  }
  focus(ids: string[], pulse = true) {
    const next = [...new Set(ids)].filter((id) => this.nodes.has(id)).slice(0, 3);
    const changed = JSON.stringify(next) !== JSON.stringify(this.focusIds);
    this.focusIds = next;
    for (const [id, record] of this.nodes) {
      const active = next.includes(id);
      record.group.setAttribute('data-focused', String(active));
      record.halo.setAttribute('opacity', String(active && !record.suppressHalo ? 1 : 0));
      if (active && changed && pulse)
        this.animate(
          record.halo,
          [
            {
              opacity: 0.1,
            },
            {
              opacity: 1,
              offset: 0.35,
            },
            {
              opacity: 0.7,
            },
            {
              opacity: 1,
            },
          ],
          {
            duration: 1050,
            easing: 'ease-out',
          },
        );
    }
    for (const record of this.edges.values())
      record.group.setAttribute(
        'data-focused',
        String(next.includes(record.edge.from) && next.includes(record.edge.to)),
      );
    for (const record of this.marks.values())
      if (record.kind === 'stop')
        record.shape.setAttribute(
          'fill',
          String(next.includes(record.nodeId) ? '#cb4b31' : '#f7f5f0'),
        );
    for (const [id, record] of this.regions)
      record.rect.setAttribute(
        'fill-opacity',
        String(
          this.scene?.nodes.some((node) => node.group === id && next.includes(node.id))
            ? 0.9
            : 0.55,
        ),
      );
    this.onDraw?.();
  }
}
