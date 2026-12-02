import type { Drawing, Primitive, Scene, Point } from '../shared/scene.ts';
import type { PainterId, PainterActivity } from '../shared/painters.ts';
import { painterNames } from '../shared/painters.ts';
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
interface CursorRecord {
  entry: CursorActivity;
  group: SVGGElement;
  glyph: SVGGElement;
  glow: SVGCircleElement[];
  ring: SVGCircleElement;
  leader: SVGPathElement;
  pointer: SVGPathElement;
  labelBackground: SVGRectElement;
  label: SVGTextElement;
  region: SVGRectElement;
  point: Point;
  opacity: number;
  pulseElapsedMs: number;
  styleKey: string;
}
interface CompletionRecord {
  painterId: PainterId;
  startedAt: number;
  group: SVGGElement;
  glow: SVGRectElement;
  outline: SVGRectElement;
  styleKey: string;
}
const activeCursorStates = new Set([
  'working',
  'progress',
  'composing',
  'drawing',
  'capturing',
  'repairing',
  'reviewing',
]);
function smoothPresence(progress: number) {
  const bounded = Math.max(0, Math.min(1, progress));
  return bounded * bounded * (3 - 2 * bounded);
}

export class CursorOverlay {
  readonly svg: SVGSVGElement;
  readonly host: HTMLElement;
  readonly camera: CanvasCamera;
  readonly entries = new Map<PainterId, CursorActivity>();
  scene: Scene | null = null;
  theme: string | undefined;
  private readonly cursors = new Map<PainterId, CursorRecord>();
  private readonly completions = new Map<string, CompletionRecord>();
  private readonly completionLayer = cursorSVG('g', { 'data-completion-layer': '' });
  private readonly regionLayer = cursorSVG('g', { 'data-cursor-regions': '' });
  private readonly cursorLayer = cursorSVG('g', { 'data-cursor-layer': '' });
  private readonly preference: MediaQueryList | null;
  private frameId: number | null = null;
  private lastFrameAt: number | null = null;
  private completionTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private isDisposed = false;
  private readonly handleMotionPreference = () => this.draw();
  private readonly handleVisibility = () => {
    this.cancelFrame();
    this.lastFrameAt = null;
    if (!document.hidden) this.draw();
  };

  constructor(svg: SVGSVGElement, host: HTMLElement, camera: CanvasCamera) {
    this.svg = svg;
    this.host = host;
    this.camera = camera;
    this.svg.append(this.completionLayer, this.regionLayer, this.cursorLayer);
    this.preference =
      typeof window === 'undefined'
        ? null
        : window.matchMedia?.('(prefers-reduced-motion: reduce)') || null;
    this.preference?.addEventListener?.('change', this.handleMotionPreference);
    document.addEventListener?.('visibilitychange', this.handleVisibility);
  }
  setScene(scene: Scene) {
    if (this.isDisposed) return;
    this.scene = scene;
    const present = new Set(scene.drawings?.map((drawing) => drawing.id));
    for (const [id, completion] of this.completions) {
      if (scene.type !== 'freeform' || !present.has(id)) {
        completion.group.remove();
        this.completions.delete(id);
      }
    }
    if (scene.type !== 'freeform') {
      this.clear();
      return;
    }
    this.draw();
  }
  activity(entry: CursorActivity) {
    if (this.isDisposed || !entry.id) return;
    if (activeCursorStates.has(entry.state)) {
      this.entries.set(entry.id, { ...this.entries.get(entry.id), ...entry });
    } else {
      this.entries.delete(entry.id);
    }
    this.draw();
  }
  complete(scopeIds: readonly string[], painterId: PainterId = 'main') {
    if (this.isDisposed || this.scene?.type !== 'freeform') return;
    for (const id of scopeIds) {
      if (!this.scene.drawings?.some((drawing) => drawing.id === id)) continue;
      // Duplicate completion events reuse one finite signal; they cannot stack
      // glows or keep an older drawing flashing throughout the conversation.
      const existing = this.completions.get(id);
      if (existing) {
        if (painterId === 'main') existing.painterId = painterId;
        continue;
      }
      const glow = cursorSVG('rect', { fill: 'none' });
      const outline = cursorSVG('rect', {});
      const group = cursorSVG('g', {
        'data-completed-drawing': id,
        'data-completed-by': painterId,
      });
      group.append(glow, outline);
      this.completionLayer.append(group);
      this.completions.set(id, {
        painterId,
        startedAt: this.now(),
        group,
        glow,
        outline,
        styleKey: '',
      });
    }
    this.draw();
  }
  forgetCompletions(scopeIds: readonly string[]) {
    for (const id of scopeIds) {
      this.completions.get(id)?.group.remove();
      this.completions.delete(id);
    }
    this.draw();
  }
  clear() {
    this.cancelFrame();
    this.cancelCompletionTimeout();
    this.entries.clear();
    this.cursors.clear();
    this.completions.clear();
    this.cursorLayer.replaceChildren();
    this.regionLayer.replaceChildren();
    this.completionLayer.replaceChildren();
    this.lastFrameAt = null;
    this.svg.setAttribute('hidden', '');
  }
  dispose() {
    if (this.isDisposed) return;
    this.clear();
    this.isDisposed = true;
    this.preference?.removeEventListener?.('change', this.handleMotionPreference);
    document.removeEventListener?.('visibilitychange', this.handleVisibility);
    this.completionLayer.remove();
    this.regionLayer.remove();
    this.cursorLayer.remove();
  }
  draw() {
    if (this.isDisposed) return;
    const now = this.now();
    const elapsedMs =
      this.lastFrameAt === null ? 16 : Math.max(0, Math.min(64, now - this.lastFrameAt));
    this.lastFrameAt = now;
    const canAnimate = this.canAnimate();
    const hasReducedMotion = this.preference?.matches === true;
    const shouldAnimate = canAnimate && !hasReducedMotion && !document.hidden;
    const box = this.camera.current;
    this.svg.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
    const rect = this.host.getBoundingClientRect?.();
    const scale = box.width / Math.max(1, rect?.width || 1200);
    const mode = this.theme || currentCanvasTheme();
    // The main painter is already working before the first drawing arrives.
    const canShowCursors = this.scene?.type === 'freeform' || !this.scene?.nodes.length;
    let hasMovingCursor = false;
    if (canShowCursors) {
      for (const [id, entry] of this.entries) {
        let record = this.cursors.get(id);
        if (!record) {
          record = this.createCursor(entry, shouldAnimate);
          this.cursors.set(id, record);
        }
        record.entry = entry;
      }
    }
    for (const [id, record] of this.cursors) {
      const isActive = this.entries.has(id) && canShowCursors;
      const drawing = this.scene?.drawings?.find((scope) => scope.id === record.entry.scopeId);
      const target = isActive ? record.entry.point || drawingCursorPoint(drawing) : record.point;
      const positionBlend = shouldAnimate
        ? 1 - Math.exp(-elapsedMs / (id === 'main' ? 70 : 90))
        : 1;
      const opacityBlend = shouldAnimate ? 1 - Math.exp(-elapsedMs / (isActive ? 100 : 85)) : 1;
      record.point.x += (target.x - record.point.x) * positionBlend;
      record.point.y += (target.y - record.point.y) * positionBlend;
      record.opacity += ((isActive ? 1 : 0) - record.opacity) * opacityBlend;
      if (isActive && shouldAnimate) record.pulseElapsedMs += elapsedMs;
      if (!isActive && record.opacity < 0.015) {
        record.group.remove();
        record.region.remove();
        this.cursors.delete(id);
        continue;
      }
      record.group.setAttribute('transform', `translate(${record.point.x} ${record.point.y})`);
      record.group.setAttribute('opacity', String(record.opacity));
      record.group.setAttribute('data-cursor-active', String(isActive));
      record.group.setAttribute('data-cursor-state', isActive ? record.entry.state : 'leaving');
      record.region.setAttribute('opacity', String(record.opacity));
      this.styleCursor(id, record, drawing, mode, scale);
      this.paintGlow(id, record, shouldAnimate);
      if (isActive || record.opacity > 0.015) hasMovingCursor = true;
    }
    const hasCompletion = this.paintCompletions(now, mode, scale, hasReducedMotion, shouldAnimate);
    const isVisible = (canShowCursors && this.cursors.size > 0) || hasCompletion;
    if (isVisible) this.svg.removeAttribute?.('hidden');
    else this.svg.setAttribute('hidden', '');
    if (shouldAnimate && (hasMovingCursor || hasCompletion)) this.requestFrame();
    else this.cancelFrame();
    this.scheduleCompletionExpiry(now, hasReducedMotion, shouldAnimate);
  }
  private createCursor(entry: CursorActivity, shouldAnimate: boolean): CursorRecord {
    const drawing = this.scene?.drawings?.find((scope) => scope.id === entry.scopeId);
    const point = entry.point || drawingCursorPoint(drawing);
    const group = cursorSVG('g', { 'data-drawing-cursor': entry.id! });
    const glyph = cursorSVG('g', {});
    const glow = [24, 16, 10].map((radius) =>
      cursorSVG('circle', { cx: 3, cy: 6, r: radius, 'data-cursor-glow': entry.id! }),
    );
    const ring = cursorSVG('circle', { cx: 3, cy: 6, fill: 'none', 'data-cursor-ring': entry.id! });
    const pointer = cursorSVG('path', {
      d: 'M 0 0 L 13 5 L 6 9 L 4 16 Z',
      'data-cursor-pointer': entry.id!,
    });
    const labelBackground = cursorSVG('rect', { x: 14, y: -14, height: 23, rx: 5 });
    const label = cursorSVG('text', {
      x: 21,
      y: 2,
      'font-family': 'DM Sans, sans-serif',
      'font-size': 12,
    });
    const leader = cursorSVG('path', { fill: 'none', 'stroke-linecap': 'round' });
    glyph.append(...glow, ring, leader, pointer, labelBackground, label);
    group.append(glyph);
    const region = cursorSVG('rect', { fill: 'none' });
    this.regionLayer.append(region);
    this.cursorLayer.append(group);
    // Reorder only at creation so the main chip keeps visual priority while
    // each retained cursor continues along its existing motion path.
    const mainCursor = this.cursors.get('main');
    if (entry.id !== 'main' && mainCursor) this.cursorLayer.append(mainCursor.group);
    return {
      entry,
      group,
      glyph,
      glow,
      ring,
      leader,
      pointer,
      labelBackground,
      label,
      region,
      point: { ...point },
      opacity: shouldAnimate ? 0 : 1,
      pulseElapsedMs: 0,
      styleKey: '',
    };
  }
  private styleCursor(
    id: PainterId,
    record: CursorRecord,
    drawing: Drawing | undefined,
    mode: string,
    scale: number,
  ) {
    const entry = record.entry;
    const styleKey = JSON.stringify([
      mode,
      scale,
      entry.scopeId,
      entry.state,
      drawing?.x,
      drawing?.y,
      drawing?.width,
      drawing?.height,
    ]);
    if (styleKey === record.styleKey) return;
    record.styleKey = styleKey;
    const color = adaptCanvasColor(cursorPalette[id], 'text', mode);
    const paper = canvasTheme(mode).background;
    const phase = (
      { capturing: 'capture', repairing: 'drawing', reviewing: 'review' } as Record<string, string>
    )[entry.state];
    let label = painterNames[id];
    if (id === 'main' && entry.state === 'composing') label += ' · composing';
    else if (phase) label += ' · ' + phase;
    record.group.setAttribute('data-cursor-scope', entry.scopeId || '');
    record.glyph.setAttribute('transform', `scale(${scale})`);
    for (const circle of record.glow) circle.setAttribute('fill', color);
    record.ring.setAttribute('stroke', color);
    record.ring.setAttribute('stroke-width', id === 'main' ? '0.9' : '0.65');
    // Stable screen-space lanes avoid chip collisions at a shared anchor;
    // appearing painters never make another painter's label jump away.
    const labelTop = id === 'main' ? -28 : id === 'refine-1' ? 18 : 44;
    const leaderEnd = id === 'main' ? labelTop + 23 : labelTop;
    record.leader.setAttribute('d', `M 8 9 L 20 ${leaderEnd}`);
    record.leader.setAttribute('stroke', color);
    record.leader.setAttribute('stroke-width', '0.75');
    record.leader.setAttribute('stroke-opacity', id === 'main' ? '0.28' : '0.18');
    record.pointer.setAttribute('fill', color);
    record.pointer.setAttribute('stroke', paper);
    record.pointer.setAttribute('stroke-width', '1');
    record.labelBackground.setAttribute('width', String(label.length * 7 + 14));
    record.labelBackground.setAttribute('y', String(labelTop));
    record.labelBackground.setAttribute('data-cursor-label', id);
    record.labelBackground.setAttribute('fill', paper);
    record.labelBackground.setAttribute('stroke', color);
    record.labelBackground.setAttribute('stroke-width', id === 'main' ? '0.7' : '0.55');
    record.label.textContent = label;
    record.label.setAttribute('y', String(labelTop + 16));
    record.label.setAttribute('fill', color);
    if (drawing && id !== 'main') {
      record.region.removeAttribute?.('display');
      record.region.setAttribute('data-refining-region', drawing.id);
      const bounds = {
        x: drawing.x - 7 * scale,
        y: drawing.y - 7 * scale,
        width: drawing.width + 14 * scale,
        height: drawing.height + 14 * scale,
        rx: 12 * scale,
        stroke: color,
        'stroke-width': scale,
        'stroke-opacity': 0.2,
        'stroke-dasharray': `${4 * scale} ${6 * scale}`,
      };
      for (const [name, value] of Object.entries(bounds))
        record.region.setAttribute(name, String(value));
    } else record.region.setAttribute('display', 'none');
  }
  private paintGlow(id: PainterId, record: CursorRecord, shouldAnimate: boolean) {
    const isMain = id === 'main';
    const wave = shouldAnimate
      ? (Math.sin((record.pulseElapsedMs * Math.PI * 2) / 2100) + 1) / 2
      : 0.5;
    const strength = isMain ? 0.72 + wave * 0.28 : 0.88 + wave * 0.12;
    const arrival = isMain ? 0 : 1 - smoothPresence(record.pulseElapsedMs / 1200);
    const opacity = isMain ? [0.045, 0.08, 0.15] : [0.022, 0.04, 0.08];
    const radii = isMain ? [24, 16, 10] : [18, 12, 7];
    record.glow.forEach((circle, index) => {
      circle.setAttribute('r', String(radii[index] * (0.96 + wave * (isMain ? 0.08 : 0.035))));
      circle.setAttribute('opacity', String(opacity[index] * strength * (1 + arrival * 0.3)));
    });
    record.ring.setAttribute('r', String((isMain ? 17 : 12) + wave * (isMain ? 3 : 1)));
    record.ring.setAttribute('opacity', String((isMain ? 0.2 : 0.1) * strength));
    record.group.setAttribute('data-cursor-pulse', String(wave));
  }
  private paintCompletions(
    now: number,
    mode: string,
    scale: number,
    hasReducedMotion: boolean,
    shouldAnimate: boolean,
  ) {
    const durationMs = hasReducedMotion ? 900 : 2000;
    for (const [id, completion] of this.completions) {
      const elapsedMs = now - completion.startedAt;
      const drawing = this.scene?.drawings?.find((scope) => scope.id === id);
      if (!drawing || elapsedMs >= durationMs) {
        completion.group.remove();
        this.completions.delete(id);
        continue;
      }
      const isMain = completion.painterId === 'main';
      const styleKey = JSON.stringify([
        completion.painterId,
        mode,
        scale,
        drawing.x,
        drawing.y,
        drawing.width,
        drawing.height,
      ]);
      if (styleKey !== completion.styleKey) {
        completion.styleKey = styleKey;
        completion.group.setAttribute('data-completed-by', completion.painterId);
        const color = adaptCanvasColor(cursorPalette[completion.painterId], 'text', mode);
        for (const element of [completion.glow, completion.outline]) {
          const bounds = {
            x: drawing.x - 10 * scale,
            y: drawing.y - 10 * scale,
            width: drawing.width + 20 * scale,
            height: drawing.height + 20 * scale,
            rx: 14 * scale,
            stroke: color,
          };
          for (const [name, value] of Object.entries(bounds))
            element.setAttribute(name, String(value));
        }
        completion.glow.setAttribute('stroke-width', String(8 * scale));
        completion.glow.setAttribute('stroke-opacity', isMain ? '0.095' : '0.055');
        completion.outline.setAttribute('fill', color);
        completion.outline.setAttribute('fill-opacity', isMain ? '0.035' : '0.018');
        completion.outline.setAttribute('stroke-width', String((isMain ? 1.6 : 1.1) * scale));
        completion.outline.setAttribute('stroke-opacity', isMain ? '0.6' : '0.4');
      }
      let opacity = 1;
      if (shouldAnimate)
        opacity =
          elapsedMs < 180
            ? smoothPresence(elapsedMs / 180)
            : 1 - smoothPresence((elapsedMs - 800) / 1200);
      completion.group.setAttribute('opacity', String(opacity));
    }
    return this.completions.size > 0;
  }
  private scheduleCompletionExpiry(now: number, hasReducedMotion: boolean, shouldAnimate: boolean) {
    this.cancelCompletionTimeout();
    if (!this.completions.size || shouldAnimate) return;
    const durationMs = hasReducedMotion ? 900 : 2000;
    const nextExpiry = Math.min(
      ...[...this.completions.values()].map((completion) => completion.startedAt + durationMs),
    );
    this.completionTimeoutId = setTimeout(
      () => {
        this.completionTimeoutId = null;
        this.draw();
      },
      Math.max(1, nextExpiry - now),
    );
  }
  private now() {
    if (typeof window !== 'undefined' && window.performance) return window.performance.now();
    return globalThis.performance?.now() ?? Date.now();
  }
  private canAnimate() {
    return typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function';
  }
  private requestFrame() {
    if (this.frameId !== null || document.hidden) return;
    this.frameId = window.requestAnimationFrame(() => {
      this.frameId = null;
      this.draw();
    });
  }
  private cancelFrame() {
    if (this.frameId === null) return;
    if (typeof window !== 'undefined') window.cancelAnimationFrame?.(this.frameId);
    this.frameId = null;
  }
  private cancelCompletionTimeout() {
    if (this.completionTimeoutId === null) return;
    clearTimeout(this.completionTimeoutId);
    this.completionTimeoutId = null;
  }
}
