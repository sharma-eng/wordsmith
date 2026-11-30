import type { Drawing, Primitive, Scene, Point } from '../shared/scene.ts';
import type { PainterId, PainterActivity } from '../shared/painters.ts';
import type { CanvasCamera } from './camera.ts';
interface CursorActivity extends PainterActivity {
  point?: Point;
}
import { createSvgElement as cursorSVG } from './svg.ts';
import { currentCanvasTheme, canvasTheme, adaptCanvasColor } from './theme.ts';
const cursorPalette = {
  main: '#cb6545',
  'refine-1': '#608e7b',
  'refine-2': '#6385a6',
};

export function drawingCursorPoint(
  drawing: Drawing | undefined,
  primitive: Primitive | undefined = drawing?.primitives?.at(-1),
) {
  if (!drawing)
    return {
      x: 70,
      y: 100,
    };
  let x = drawing.width / 2;
  let y = drawing.height / 2;
  if (primitive) {
    x = primitive.x;
    y = primitive.y;
    if (primitive.kind === 'rect') {
      x += primitive.width;
      y += primitive.height;
    }
    if (primitive.kind === 'ellipse') x += primitive.width / 2;
    if (primitive.kind === 'text')
      x += Math.min(
        primitive.width || drawing.width,
        primitive.text.length * primitive.fontSize * 0.5,
      );
    if (primitive.kind === 'path') {
      const values = primitive.path.match(/[+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?/gi)?.map(Number);
      if (values && values.length >= 2) {
        x += values.at(-2)!;
        y += values.at(-1)!;
      }
    }
  }
  return {
    x: drawing.x + Math.max(0, Math.min(drawing.width, x)),
    y: drawing.y + Math.max(0, Math.min(drawing.height, y)),
  };
}
export class CursorOverlay {
  svg;
  host;
  camera;
  entries: Map<PainterId, CursorActivity>;
  scene: Scene | null;
  declare theme: string | undefined;

  constructor(svg: SVGSVGElement, host: HTMLElement, camera: CanvasCamera) {
    this.svg = svg;
    this.host = host;
    this.camera = camera;
    this.entries = new Map();
    this.scene = null;
  }
  setScene(scene: Scene) {
    this.scene = scene;
    this.draw();
  }
  activity(entry: CursorActivity) {
    if (!entry.id) return;
    if (
      [
        'working',
        'progress',
        'composing',
        'drawing',
        'capturing',
        'repairing',
        'reviewing',
      ].includes(entry.state)
    )
      this.entries.set(entry.id, {
        ...this.entries.get(entry.id),
        ...entry,
      });
    else this.entries.delete(entry.id);
    this.draw();
  }
  clear() {
    this.entries.clear();
    this.draw();
  }
  draw() {
    if (!this.svg) return;
    this.svg.replaceChildren();
    const hidden = !this.entries.size || this.scene?.type !== 'freeform';
    if (hidden) this.svg.setAttribute('hidden', '');
    else this.svg.removeAttribute?.('hidden');

    const b = this.camera.current;
    this.svg.setAttribute('viewBox', `${b.x} ${b.y} ${b.width} ${b.height}`);
    const rect = this.host.getBoundingClientRect?.();
    const scale = b.width / Math.max(1, rect?.width || 1200);
    for (const [id, entry] of this.entries) {
      const mode = this.theme || currentCanvasTheme();
      const paper = canvasTheme(mode).background;
      const drawing = this.scene?.drawings?.find((d) => d.id === entry.scopeId);
      const point = entry.point || drawingCursorPoint(drawing);
      const color = adaptCanvasColor(cursorPalette[id] || cursorPalette.main, 'text', mode);
      const group = cursorSVG('g', {
        'data-drawing-cursor': id,
        'data-cursor-scope': entry.scopeId || '',
        transform: `translate(${point.x} ${point.y})`,
      });
      const phase = (
        {
          capturing: 'capture',
          repairing: 'drawing',
          reviewing: 'review',
        } as Record<string, string>
      )[entry.state];
      const label =
        id === 'main'
          ? entry.state === 'composing'
            ? 'Main · composing'
            : 'Main'
          : `Refine ${id.endsWith('1') ? '1' : '2'}${phase ? ' · ' + phase : ''}`;
      group.append(
        cursorSVG('path', {
          d: `M 0 0 L ${13 * scale} ${5 * scale} L ${6 * scale} ${9 * scale} L ${4 * scale} ${16 * scale} Z`,
          fill: color,
          stroke: paper,
          'stroke-width': scale,
        }),
      );
      group.append(
        cursorSVG('rect', {
          x: 14 * scale,
          y: -14 * scale,
          width: (label.length * 7 + 14) * scale,
          height: 23 * scale,
          rx: 5 * scale,
          fill: paper,
          stroke: color,
          'stroke-width': 0.7 * scale,
        }),
      );
      group.append(
        cursorSVG(
          'text',
          {
            x: 21 * scale,
            y: 2 * scale,
            fill: color,
            'font-family': 'DM Sans, sans-serif',
            'font-size': 12 * scale,
          },
          label,
        ),
      );
      this.svg.append(group);
      if (drawing && id !== 'main')
        this.svg.append(
          cursorSVG('rect', {
            'data-refining-region': drawing.id,
            x: drawing.x - 7,
            y: drawing.y - 7,
            width: drawing.width + 14,
            height: drawing.height + 14,
            rx: 12,
            fill: 'none',
            stroke: color,
            'stroke-width': scale,
            'stroke-opacity': 0.3,
            'stroke-dasharray': `${4 * scale} ${6 * scale}`,
          }),
        );
    }
  }
}
