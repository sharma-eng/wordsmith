import { createSvgElement } from './svg.ts';
import { getErrorMessage } from '../shared/errors.ts';
import type { Application, Container, Graphics, Text, TextStyleOptions } from 'pixi.js';
import type { Drawing, Behavior, Point, Size, Bounds, Primitive } from '../shared/scene.ts';
import {
  easeDrawing,
  drawingTransition,
  drawingTransitionFrame,
  pointAlongDrawing,
  sampleDrawingPath,
  drawingArrivalFrame,
  drawingArrivalMs,
  drawingEditMs,
  shouldCrossfadeDrawing,
  drawingFlowContours,
  drawingFlowOpacity,
} from './freeform-motion.ts';
import type { DrawingPathPoint, DrawingFlowContour } from './freeform-motion.ts';
import type { CanvasRenderer, EdgeRecord, NodeRecord } from './canvas.ts';
import type { PaintStyle } from './theme.ts';
interface MotionObject extends Container {
  freeformMotion?: {
    id: string;
    kind: string;
    x: number;
    y: number;
    alpha: number;
    scaleX: number;
    scaleY: number;
    elapsedMs: number;
    transitionMs: number;
    arrivalMs: number;
    isEntering: boolean;
    isText: boolean;
    isCrossfading: boolean;
    transition?: ReturnType<typeof drawingTransition>;
    points?: DrawingPathPoint[];
    contours?: DrawingFlowContour[];
    particles?: Graphics[];
    stroke?: {
      graphics: Graphics;
      color: string;
      width: number;
      alpha: number;
      source: Element;
      isComplete: boolean;
    };
  };
}
interface PixiNode {
  container: Container;
  halo: Graphics;
  content: Container;
  pool: Container;
  signature: string;
  born: number;
  frameKey?: string;
  freeformMotion?: MotionObject[];
  drawing?: Drawing;
  poolSignature?: string | null;
  outgoing?: { container: Container; elapsedMs: number; originPoint: Point }[];
  targetPoint?: Point;
  positionTransition?: { from: Point; to: Point; elapsedMs: number };
}
interface RetiringNode {
  container: Container;
  elapsedMs: number;
  alpha: number;
}
interface PixiEdge {
  container: Container;
  line: Graphics;
  arrow: Graphics;
  label: Container;
  signature: string;
  born: number;
  model: EdgeRecord;
}
interface PoolPlan extends Bounds {
  id: string;
  rows: (Bounds & { label: string })[];
  label: string;
  state: string;
}
interface EffectsPlan {
  pools: PoolPlan[];
  tokens: (Point & { id: number; color: string; alpha: number })[];
  buffers: (Point & {
    id: string;
    target: string;
    size: Size;
    congested: boolean;
    label: string;
  })[];
  wraps: (Bounds & { id: string; label: string; state: string })[];
}
import { BehaviorWorld, behaviorPath } from './behaviors.ts';
import { ExplanationWorld, chartDomain, transformationPair } from './explanations.ts';
import { renderExplanationNode } from './explanation-components.ts';
import { rasterizeDrawing, waitForQualityCapture, QualityCaptureError } from './quality-capture.ts';
import {
  currentCanvasTheme,
  canvasPaintContext,
  canvasElementContext,
  canvasChildContext,
  canvasElementPaint,
  adaptCanvasColor,
} from './theme.ts';
const pixiStyleKeys = [
  'fill',
  'stroke',
  'stroke-width',
  'fill-opacity',
  'stroke-opacity',
  'font-family',
  'font-size',
  'font-weight',
  'letter-spacing',
  'text-anchor',
  'stroke-linecap',
  'stroke-linejoin',
];
const pixiNumber = (element: Element, name: string, fallback = 0) =>
  Number(element.getAttribute(name) ?? fallback);

// The trusted component builders remain the source of vector geometry and SVG
// export. Pixi owns the visible, retained display objects and animation loop.
export class PixiStage {
  svg;
  host;
  geometry;
  declare P: typeof import('pixi.js');
  theme;
  declare nodes: Map<string, PixiNode>;
  declare edges: Map<string, PixiEdge>;
  declare regions: Map<string, { container: Container; signature: string }>;
  declare marks: Map<string, Container>;
  declare tokens: Map<number, Graphics>;
  declare wrapLabels: Map<string, Text>;
  world;
  explanationWorld;
  motionPaused;
  ready;
  isDisposed;
  dirty;
  age;
  preference;
  handleMotionPreferenceChange;
  declare initializing: Promise<void> | undefined;
  declare app: Application;
  declare surface: HTMLCanvasElement;
  declare root: Container;
  declare regionLayer: Container;
  declare markLayer: Container;
  declare edgeLayer: Container;
  declare nodeLayer: Container;
  declare effectLayer: Container;
  declare headingLayer: Container;
  declare effectGraphics: Graphics;
  declare observer: ResizeObserver;
  declare handleVisibilityChange: (() => void) | undefined;
  declare handleContextLoss: ((event: Event) => void) | undefined;
  declare frameListeners: Set<(canvas: HTMLCanvasElement) => void> | undefined;
  declare explanationLayer: Container;
  declare markSignature: string | null;
  declare headingSignature: string | null;
  declare explanationSignature: string | null;
  private retiringNodes: RetiringNode[] = [];
  private isChangingTheme = false;

  constructor(svg: SVGSVGElement, host: HTMLElement, geometry: CanvasRenderer) {
    this.svg = svg;
    this.host = host;
    this.geometry = geometry;
    this.P = window.PIXI;
    this.theme = currentCanvasTheme();
    this.nodes = new Map();
    this.edges = new Map();
    this.regions = new Map();
    this.marks = new Map();
    this.tokens = new Map();
    this.wrapLabels = new Map();
    this.world = new BehaviorWorld();
    this.explanationWorld = new ExplanationWorld();
    this.motionPaused = false;
    this.ready = false;
    this.isDisposed = false;
    this.dirty = true;
    this.age = 0;
    this.preference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    this.handleMotionPreferenceChange = () => {
      if (this.preference?.matches) this.update(0);
      this.invalidate();
    };
    this.preference?.addEventListener?.('change', this.handleMotionPreferenceChange);
    if (this.P && typeof host?.insertBefore === 'function') this.initializing = this.initialize();
  }
  async initialize() {
    try {
      await document.fonts?.ready;
      if (this.isDisposed) return;
      const P = this.P;
      this.app = new P.Application();
      await this.app.init({
        backgroundAlpha: 0,
        antialias: true,
        autoDensity: true,
        resolution: Math.min(2, window.devicePixelRatio || 1),
        preference: 'webgl',
        powerPreference: 'low-power',
        autoStart: false,
      });
      if (this.isDisposed) {
        this.app.destroy(
          { removeView: true },
          { children: true, texture: false, textureSource: false },
        );
        return;
      }
      this.surface = this.app.canvas;
      this.surface.id = 'paint';
      this.surface.setAttribute('aria-hidden', 'true');
      this.surface.dataset.engine = 'pixi';
      this.surface.dataset.version = P.VERSION;
      this.host.insertBefore(this.surface, this.svg);
      this.root = new P.Container();
      this.app.stage.addChild(this.root);
      this.regionLayer = new P.Container();
      this.markLayer = new P.Container();
      this.edgeLayer = new P.Container();
      this.nodeLayer = new P.Container();
      this.effectLayer = new P.Container();
      this.headingLayer = new P.Container();
      this.root.addChild(
        this.regionLayer,
        this.markLayer,
        this.edgeLayer,
        this.nodeLayer,
        this.effectLayer,
        this.headingLayer,
      );
      this.effectGraphics = new P.Graphics();
      this.effectLayer.addChild(this.effectGraphics);
      this.ready = true;
      this.resize();
      this.sync();
      this.update(0);
      if (!this.ready) return;
      document.body.dataset.renderer = 'pixi';
      this.app.ticker.maxFPS = 60;
      this.app.ticker.add((ticker) => this.update(Math.min(0.05, ticker.deltaMS / 1000)));
      this.observer = new ResizeObserver(() => {
        this.resize();
        this.invalidate();
      });
      this.observer.observe(this.host);
      this.observer.observe(this.svg);
      this.handleVisibilityChange = () => {
        if (document.hidden) this.app.ticker.stop();
        else this.invalidate();
      };
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
      this.handleContextLoss = (event) => {
        event.preventDefault();
        this.fallback();
      };
      this.surface.addEventListener('webglcontextlost', this.handleContextLoss);
      this.invalidate();
    } catch (error) {
      if (this.isDisposed) return;
      this.fallback(error);
    }
  }
  dispose() {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.ready = false;
    this.observer?.disconnect();
    this.preference?.removeEventListener?.('change', this.handleMotionPreferenceChange);
    if (this.handleVisibilityChange)
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    if (this.handleContextLoss)
      this.surface?.removeEventListener('webglcontextlost', this.handleContextLoss);
    this.frameListeners?.clear();
    this.clearRetiringNodes();
    this.app?.ticker?.stop();
    if (this.app?.renderer)
      this.app.destroy(
        { removeView: true },
        { children: true, texture: false, textureSource: false },
      );
  }
  fallback(error?: unknown) {
    this.ready = false;
    this.app?.ticker?.stop();
    this.surface?.remove();
    this.host.dataset.graphicsError = String(
      error ? getErrorMessage(error) : 'Graphics context unavailable',
    ).slice(0, 200);
    document.body.dataset.renderer = 'svg';
  }
  resize() {
    if (!this.ready) return;
    const rect = this.svg.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    if (
      Math.abs(width - this.app.screen.width) > 0.5 ||
      Math.abs(height - this.app.screen.height) > 0.5
    )
      this.app.renderer.resize(width, height);
  }
  invalidate() {
    this.dirty = true;
    if (this.ready && !document.hidden) this.app.ticker.start();
  }
  color(value: string, role = 'stroke') {
    return adaptCanvasColor(value, role, this.theme);
  }
  setTheme(mode: string) {
    if (mode === this.theme) return;
    this.theme = mode;
    if (!this.ready) return;
    // Rebuild only the display tree. Geometry, camera, undo, animation worlds
    // and the ownership of in-flight drawing/refinement requests stay intact.
    this.clearRetiringNodes();
    for (const layer of [
      this.regionLayer,
      this.markLayer,
      this.edgeLayer,
      this.nodeLayer,
      this.effectLayer,
      this.headingLayer,
      this.explanationLayer,
    ])
      if (layer) this.clearChildren(layer);
    this.nodes.clear();
    this.edges.clear();
    this.regions.clear();
    this.marks.clear();
    this.tokens.clear();
    this.wrapLabels.clear();
    this.markSignature = this.headingSignature = this.explanationSignature = null;
    this.effectGraphics = new this.P.Graphics();
    this.effectLayer.addChild(this.effectGraphics);
    this.isChangingTheme = true;
    try {
      this.sync();
    } finally {
      this.isChangingTheme = false;
    }
    this.update(0);
    this.invalidate();
  }
  async captureDrawing(
    drawing: Drawing,
    { signal, theme = this.theme }: { signal?: AbortSignal; theme?: string } = {},
  ) {
    await waitForQualityCapture(this.initializing, signal);
    if (!this.ready || !this.P || !this.app?.renderer)
      throw new QualityCaptureError('Scoped GPU image capture is unavailable.');
    return rasterizeDrawing({
      drawing,
      PIXI: this.P,
      renderer: this.app.renderer,
      convert: (element: Element) => this.convert(element, {}, canvasPaintContext(theme)),
      signal,
      theme,
    });
  }
  subscribeFrame(callback: (canvas: HTMLCanvasElement) => void) {
    this.frameListeners ||= new Set();
    this.frameListeners.add(callback);
    return () => this.frameListeners?.delete(callback);
  }
  clearChildren(container: Container) {
    for (const child of container.removeChildren())
      child.destroy({
        children: true,
      });
  }
  transform(element: Element, object: Container) {
    const source = element.getAttribute('transform');
    if (!source) return;
    const matrix = new DOMMatrix();
    for (const match of source.matchAll(/(translate|scale|rotate)\(([^)]+)\)/g)) {
      const n = match[2]
        .split(/[ ,]+/)
        .filter((value): value is NonNullable<typeof value> => !!value)
        .map(Number);
      if (match[1] === 'translate') matrix.translateSelf(n[0], n[1] || 0);
      if (match[1] === 'scale') matrix.scaleSelf(n[0], n[1] ?? n[0]);
      if (match[1] === 'rotate') {
        if (n.length === 3) matrix.translateSelf(n[1], n[2]);
        matrix.rotateSelf(n[0]);
        if (n.length === 3) matrix.translateSelf(-n[1], -n[2]);
      }
    }
    object.setFromMatrix(
      new this.P.Matrix(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f),
    );
  }
  shapePath(graphics: Graphics, element: Element) {
    const tag = element.localName;
    if (tag === 'rect')
      graphics.roundRect(
        pixiNumber(element, 'x'),
        pixiNumber(element, 'y'),
        Math.max(0, pixiNumber(element, 'width')),
        Math.max(0, pixiNumber(element, 'height')),
        pixiNumber(element, 'rx'),
      );
    else if (tag === 'circle')
      graphics.circle(
        pixiNumber(element, 'cx'),
        pixiNumber(element, 'cy'),
        Math.max(0, pixiNumber(element, 'r')),
      );
    else if (tag === 'ellipse')
      graphics.ellipse(
        pixiNumber(element, 'cx'),
        pixiNumber(element, 'cy'),
        Math.max(0, pixiNumber(element, 'rx')),
        Math.max(0, pixiNumber(element, 'ry')),
      );
    else if (tag === 'path')
      graphics.path(new this.P.GraphicsPath(element.getAttribute('d') || ''));
  }
  dashed(graphics: Graphics, element: SVGGeometryElement, pattern: number[]) {
    const length = element.getTotalLength();
    const scale = element.getAttribute('pathLength')
      ? length / Number(element.getAttribute('pathLength'))
      : 1;
    const dash = Math.max(0.1, pattern[0] * scale);
    const gap = Math.max(0.1, (pattern[1] ?? pattern[0]) * scale);
    for (let start = 0; start < length; start += dash + gap) {
      const end = Math.min(length, start + dash);
      const point = element.getPointAtLength(start);
      graphics.moveTo(point.x, point.y);
      for (let at = start + 3; at < end; at += 3) {
        const p = element.getPointAtLength(at);
        graphics.lineTo(p.x, p.y);
      }
      const last = element.getPointAtLength(end);
      graphics.lineTo(last.x, last.y);
    }
  }
  convert(
    element: Element,
    inherited: PaintStyle = {},
    context = canvasPaintContext(this.theme),
  ): MotionObject | null {
    const P = this.P;
    const style = {
      ...inherited,
    };
    for (const key of pixiStyleKeys)
      if (element.hasAttribute(key)) style[key] = element.getAttribute(key);
    context = canvasElementContext(element, context);
    const paint = canvasElementPaint(element, style, context);
    if (['title', 'defs', 'marker'].includes(element.localName)) return null;
    let object: (Graphics | Text | Container) & MotionObject;
    if (element.localName === 'text') {
      const fontSize = Number(style['font-size'] || 16);
      const textStyle = new P.TextStyle({
        fontFamily: (style['font-family'] || 'DM Sans, sans-serif').split(',').map((s) => s.trim()),
        fontSize,
        fontWeight: (style['font-weight'] || '400') as TextStyleOptions['fontWeight'],
        fill:
          paint.fill === 'none'
            ? adaptCanvasColor('#302f2a', 'text', context.mode, context.background)
            : paint.fill || adaptCanvasColor('#302f2a', 'text', context.mode, context.background),
        letterSpacing: Number(style['letter-spacing'] || 0),
        padding: 2,
      });
      const textObject = new P.Text({
        text: element.textContent || '',
        style: textStyle,
        resolution: Math.min(2, window.devicePixelRatio || 1),
      });
      const metrics = P.CanvasTextMetrics.measureText(element.textContent || '', textStyle);
      object = textObject;
      textObject.anchor.x =
        style['text-anchor'] === 'middle' ? 0.5 : style['text-anchor'] === 'end' ? 1 : 0;
      object.position.set(
        pixiNumber(element, 'x'),
        pixiNumber(element, 'y') - metrics.fontProperties.ascent,
      );
      object.alpha = Number(style['fill-opacity'] ?? 1);
    } else if (['rect', 'circle', 'ellipse', 'path'].includes(element.localName)) {
      const graphicsObject = new P.Graphics();
      object = graphicsObject;
      if (style.fill !== 'none') {
        this.shapePath(graphicsObject, element);
        graphicsObject.fill({
          color:
            paint.fill || adaptCanvasColor('#000000', 'fill', context.mode, context.background),
          alpha: Number(style['fill-opacity'] ?? 1),
        });
      }
      if (style.stroke && style.stroke !== 'none') {
        const dashArray = element.getAttribute('stroke-dasharray');
        const pattern = dashArray
          ? dashArray.split(/[ ,]+/).map(Number).filter(Number.isFinite)
          : [];
        if (!(pattern[0] === 0 && pattern.slice(1).some((n) => n > 0))) {
          if (pattern.length && pattern[0] > 0 && 'getTotalLength' in element)
            this.dashed(graphicsObject, element as SVGGeometryElement, pattern);
          else this.shapePath(graphicsObject, element);
          graphicsObject.stroke({
            color: paint.stroke || undefined,
            width: Number(style['stroke-width'] || 1),
            alpha: Number(style['stroke-opacity'] ?? 1),
            cap: (style['stroke-linecap'] || 'butt') as 'butt' | 'round' | 'square',
            join: (style['stroke-linejoin'] || 'miter') as 'miter' | 'round' | 'bevel',
          });
        }
      }
    } else if (['g', 'svg'].includes(element.localName)) {
      object = new P.Container();
      for (const child of element.children) {
        const converted = this.convert(child, style, canvasChildContext(element, child, context));
        if (converted) object.addChild(converted);
      }
    } else return null;
    const motionKind = element.getAttribute('data-freeform-motion');
    let points: DrawingPathPoint[] | undefined;
    let particles: Graphics[] | undefined;
    let stroke: NonNullable<MotionObject['freeformMotion']>['stroke'];
    if (
      element.localName === 'path' &&
      (motionKind === 'flow' ||
        (motionKind === 'draw' && style.fill === 'none' && style.stroke && style.stroke !== 'none'))
    ) {
      points = sampleDrawingPath(element as SVGPathElement);
      if (motionKind === 'flow') {
        const container = new P.Container();
        container.addChild(object);
        particles = Array.from({ length: 3 }, () => {
          const particle = new P.Graphics();
          particle
            .circle(0, 0, Math.max(2, Math.min(4, Number(style['stroke-width'] || 1) + 1)))
            .fill(
              paint.stroke === 'none' ? this.color('#cb7952', 'fill') : paint.stroke || '#cb7952',
            );
          particle.visible = false;
          container.addChild(particle);
          return particle;
        });
        object = container;
      } else if (object instanceof P.Graphics) {
        stroke = {
          graphics: object,
          color: paint.stroke || '#929b8c',
          width: Number(style['stroke-width'] || 1),
          alpha: Number(style['stroke-opacity'] ?? 1),
          source: element,
          isComplete: true,
        };
      }
    }
    if (element.hasAttribute('data-measured-value')) object.label = 'measured-bar';
    object.alpha *= pixiNumber(element, 'opacity', 1);
    this.transform(element, object);
    if (element.hasAttribute('data-freeform-primitive'))
      object.freeformMotion = {
        id: element.getAttribute('data-freeform-primitive')!,
        kind:
          ['flow', 'draw'].includes(motionKind || '') && !points?.length
            ? 'none'
            : motionKind || 'none',
        x: object.x,
        y: object.y,
        alpha: object.alpha,
        scaleX: object.scale.x,
        scaleY: object.scale.y,
        elapsedMs: 0,
        transitionMs: 0,
        arrivalMs: 0,
        isEntering: false,
        isText: false,
        isCrossfading: false,
        points,
        contours: points ? drawingFlowContours(points) : undefined,
        particles,
        stroke,
      };
    return object;
  }
  rebuild(container: Container, element: Element) {
    this.clearChildren(container);
    if (!element) return;
    const content = this.convert(element);
    if (content) container.addChild(content);
  }
  private collectDrawingObjects(container: Container): MotionObject[] {
    const objects: MotionObject[] = [];
    const visit = (object: MotionObject) => {
      if (object.freeformMotion) {
        objects.push(object);
        return;
      }
      for (const child of object.children) visit(child);
    };
    visit(container);
    return objects;
  }
  private destroyDrawingObject(object: Container) {
    object.removeFromParent();
    object.destroy({ children: true });
  }
  private clearOutgoingDrawing(record: PixiNode) {
    for (const layer of record.outgoing || []) this.destroyDrawingObject(layer.container);
    record.outgoing = [];
  }
  private clearRetiringNodes() {
    for (const record of this.retiringNodes) this.destroyDrawingObject(record.container);
    this.retiringNodes = [];
  }
  private removeDrawingText(record: PixiNode) {
    const textIds = new Set(
      record.drawing?.primitives
        .filter((primitive) => primitive.kind === 'text')
        .map((primitive) => primitive.id),
    );
    for (const object of record.freeformMotion || []) {
      if (textIds.has(object.freeformMotion!.id)) this.destroyDrawingObject(object);
    }
  }
  private moveDrawingObject(
    previous: Primitive,
    current: Primitive,
    oldObject: MotionObject,
    newObject: MotionObject,
    originOffset: Point,
  ) {
    const oldMotion = oldObject.freeformMotion!;
    const motion = newObject.freeformMotion!;
    const displayed = drawingTransitionFrame(oldMotion.transition, oldMotion.transitionMs);
    const transition = drawingTransition(previous, current);
    transition.x +=
      displayed.x +
      (previous.kind === 'path' ? 0 : (displayed.scaleX - 1) * previous.x) +
      originOffset.x;
    transition.y +=
      displayed.y +
      (previous.kind === 'path' ? 0 : (displayed.scaleY - 1) * previous.y) +
      originOffset.y;
    transition.scaleX *= displayed.scaleX;
    transition.scaleY *= displayed.scaleY;
    motion.transition = transition;
    motion.transitionMs = 0;
  }
  private syncDrawingContent(record: PixiNode, model: NodeRecord) {
    const drawing = model.drawing!;
    const shouldAnimate = !this.preference?.matches && !this.motionPaused && !this.isChangingTheme;
    const oldContent = record.content;
    const oldObjects = new Map(
      (record.freeformMotion || []).map((object) => [object.freeformMotion!.id, object]),
    );
    const oldPrimitives = new Map(
      (record.drawing?.primitives || []).map((primitive) => [primitive.id, primitive]),
    );
    const currentPrimitives = new Map(
      drawing.primitives.map((primitive) => [primitive.id, primitive]),
    );
    const originOffset = {
      x: (drawing.width - (record.drawing?.width || drawing.width)) / 2,
      y: (drawing.height - (record.drawing?.height || drawing.height)) / 2,
    };
    const nextContent = new this.P.Container();
    const converted = this.convert(model.content);
    if (converted) nextContent.addChild(converted);
    for (const object of this.collectDrawingObjects(nextContent)) {
      const motion = object.freeformMotion!;
      const current = currentPrimitives.get(motion.id)!;
      const previous = oldPrimitives.get(motion.id);
      const oldObject = oldObjects.get(motion.id);
      motion.isText = current.kind === 'text';
      if (oldObject && previous && JSON.stringify(previous) === JSON.stringify(current)) {
        // Keep the live stroke phase while releasing its older detached SVG.
        if (oldObject.freeformMotion?.stroke && motion.stroke) {
          oldObject.freeformMotion.stroke.source = motion.stroke.source;
        }
        const parent = object.parent!;
        const index = parent.getChildIndex(object);
        if (shouldAnimate && (originOffset.x || originOffset.y))
          this.moveDrawingObject(previous, current, oldObject, oldObject, originOffset);
        oldObject.removeFromParent();
        parent.removeChild(object);
        parent.addChildAt(oldObject, index);
        object.destroy({ children: true });
        oldObjects.delete(motion.id);
        continue;
      }
      const shouldCrossfade =
        !!previous && !!oldObject && shouldCrossfadeDrawing(previous, current) && shouldAnimate;
      motion.isCrossfading = shouldCrossfade;
      motion.isEntering = !motion.isText && shouldAnimate && (!previous || shouldCrossfade);
      motion.arrivalMs = motion.isEntering ? 0 : drawingArrivalMs;
      if (oldObject && previous) {
        const oldMotion = oldObject.freeformMotion!;
        motion.elapsedMs = oldMotion.elapsedMs;
        if (!motion.isText && !motion.isEntering && oldMotion.isEntering) {
          motion.isEntering = true;
          motion.arrivalMs = oldMotion.arrivalMs;
        }
        if (shouldAnimate)
          this.moveDrawingObject(previous, current, oldObject, object, originOffset);
        if (!shouldCrossfade) this.destroyDrawingObject(oldObject);
        oldObjects.delete(motion.id);
      }
      if (!shouldAnimate) {
        motion.elapsedMs = 1000;
        motion.isEntering = false;
      }
    }
    for (const [id, object] of oldObjects) {
      if (oldPrimitives.get(id)?.kind === 'text' || !shouldAnimate)
        this.destroyDrawingObject(object);
    }
    const hasOutgoing = this.collectDrawingObjects(oldContent).some(
      (object) => !object.freeformMotion!.isText,
    );
    oldContent.removeFromParent();
    record.content = nextContent;
    record.container.addChildAt(nextContent, record.container.getChildIndex(record.pool));
    if (hasOutgoing && shouldAnimate) {
      record.outgoing ||= [];
      record.container.addChildAt(oldContent, record.container.getChildIndex(nextContent));
      record.outgoing.push({
        container: oldContent,
        elapsedMs: 0,
        originPoint: { x: record.container.x, y: record.container.y },
      });
      // Streamed additions retain their objects; only replaced geometry enters
      // these layers. Keep rapid repairs bounded rather than collecting ghosts.
      while (record.outgoing.length > 2)
        this.destroyDrawingObject(record.outgoing.shift()!.container);
    } else this.destroyDrawingObject(oldContent);
    record.freeformMotion = this.collectDrawingObjects(nextContent);
    record.drawing = drawing;
  }
  sync() {
    this.world.reconcile(
      this.geometry.scene || {
        title: '',
        type: 'flow',
        nodes: [],
        edges: [],
        behaviors: [],
      },
    );
    this.explanationWorld.reconcile(
      this.geometry.scene || {
        title: '',
        type: 'flow',
        nodes: [],
        edges: [],
        illustrations: [],
      },
    );
    if (!this.ready) return;
    try {
      this.resize();
      const P = this.P;
      const geometry = this.geometry;
      const now = performance.now();
      const canAnimateDrawings =
        geometry.scene?.type === 'freeform' &&
        !this.preference?.matches &&
        !this.motionPaused &&
        !this.isChangingTheme;
      if (!geometry.nodes.size || geometry.scene?.type !== 'freeform') this.clearRetiringNodes();
      this.surface.dataset.empty = String(!geometry.scene?.nodes.length);
      for (const [id, record] of this.nodes)
        if (!geometry.nodes.has(id)) {
          if (record.drawing && canAnimateDrawings && geometry.nodes.size) {
            this.removeDrawingText(record);
            this.retiringNodes.push({
              container: record.container,
              elapsedMs: 0,
              alpha: record.container.alpha,
            });
            while (this.retiringNodes.length > 16)
              this.destroyDrawingObject(this.retiringNodes.shift()!.container);
          } else this.destroyDrawingObject(record.container);
          this.nodes.delete(id);
        }
      for (const [id, model] of geometry.nodes) {
        let record = this.nodes.get(id);
        if (!record) {
          const container = new P.Container({
            label: 'node:' + id,
          });
          const halo = new P.Graphics();
          const content = new P.Container();
          const pool = new P.Container();
          container.addChild(halo, content, pool);
          this.nodeLayer.addChild(container);
          record = {
            container,
            halo,
            content,
            pool,
            signature: '',
            born: now,
            targetPoint: { ...model.point },
          };
          container.position.set(model.point.x, model.point.y);
          this.nodes.set(id, record);
        }
        if (record.signature !== model.signature) {
          if (model.drawing) this.syncDrawingContent(record, model);
          else this.rebuild(record.content, model.content);
          record.signature = model.signature;
          record.frameKey = '';
        }
        if (model.drawing) {
          if (
            canAnimateDrawings &&
            record.targetPoint &&
            (record.targetPoint.x !== model.point.x || record.targetPoint.y !== model.point.y)
          ) {
            record.positionTransition = {
              from: { x: record.container.x, y: record.container.y },
              to: { ...model.point },
              elapsedMs: 0,
            };
          }
          record.targetPoint = { ...model.point };
          if (!canAnimateDrawings || !record.positionTransition)
            record.container.position.set(model.point.x, model.point.y);
        } else record.container.position.set(model.point.x, model.point.y);
        record.halo.clear();
        if (geometry.focusIds.includes(id) && !model.suppressHalo) {
          const size = model.size || {
            width: 210,
            height: 110,
          };
          if (model.halo.localName === 'circle')
            record.halo.circle(0, -25, Number(model.halo.getAttribute('r')));
          else
            record.halo.roundRect(
              -size.width / 2 - 11,
              -size.height / 2 - 11,
              size.width + 22,
              size.height + 22,
              16,
            );
          record.halo
            .fill({
              color: this.color('#cb4b31'),
              alpha: 0.045,
            })
            .stroke({
              color: this.color('#cb4b31'),
              alpha: 0.28,
              width: 0.9,
            });
        }
      }
      this.syncDecorations();
      this.syncEdges();
      this.surface.dataset.nodes = String(this.nodes.size);
      this.invalidate();
    } catch (error) {
      this.fallback(error);
    }
  }
  syncDecorations() {
    const P = this.P;
    for (const [id, object] of this.regions)
      if (!this.geometry.regions.has(id)) {
        object.container.destroy({
          children: true,
        });
        this.regions.delete(id);
      }
    for (const [id, model] of this.geometry.regions) {
      let object = this.regions.get(id);
      if (!object) {
        object = {
          container: new P.Container(),
          signature: '',
        };
        this.regions.set(id, object);
        this.regionLayer.addChild(object.container);
      }
      const signature = JSON.stringify([
        model.point.width,
        model.point.height,
        model.label.textContent,
        model.rect.getAttribute('fill-opacity'),
      ]);
      if (signature !== object.signature) {
        this.clearChildren(object.container);
        for (const element of model.group.children) {
          const child = this.convert(element);
          if (child) object.container.addChild(child);
        }
        object.signature = signature;
      }
      object.container.position.set(model.point.x, model.point.y);
    }
    // These small vector groups carry numbered timeline marks and the heading.
    const markSignature = this.geometry.markLayer?.innerHTML || '';
    if (markSignature !== this.markSignature) {
      this.rebuild(this.markLayer, this.geometry.markLayer);
      this.markSignature = markSignature;
    }
    const headingSignature = this.geometry.heading?.innerHTML || '';
    if (headingSignature !== this.headingSignature) {
      this.rebuild(this.headingLayer, this.geometry.heading);
      this.headingSignature = headingSignature;
    }
    const explanationSignature = this.geometry.explanationLayer?.innerHTML || '';
    if (explanationSignature !== this.explanationSignature) {
      if (!this.explanationLayer) {
        this.explanationLayer = new P.Container();
        this.root.addChildAt(this.explanationLayer, 1);
      }
      this.rebuild(this.explanationLayer, this.geometry.explanationLayer);
      this.explanationSignature = explanationSignature;
    }
  }
  setMotionPaused(paused: boolean) {
    this.motionPaused = paused;
    this.explanationWorld.paused = paused;
    if (paused) this.update(0);
    this.invalidate();
  }
  nextExplanationStep() {
    this.explanationWorld.next();
    this.motionPaused = true;
    this.applyExplanationFrames();
    this.invalidate();
  }
  replayExplanation() {
    this.explanationWorld.replay();
    this.motionPaused = false;
    this.applyExplanationFrames();
    this.invalidate();
  }
  applyExplanationFrames() {
    const scene = this.geometry.scene;
    if (!scene) return;
    for (const item of scene.illustrations || [])
      if (item.kind === 'algorithm') {
        const model = this.geometry.nodes.get(item.node_ids[0]);
        if (!model) continue;
        const index = this.explanationWorld.frame(item);
        const key = JSON.stringify([item, index, this.geometry.compact]);
        const native = this.nodes.get(item.node_ids[0]);
        if (native?.frameKey === key && model.content.getAttribute('data-frame') === String(index))
          continue;
        const content = renderExplanationNode(model.node, scene, this.geometry.compact, index);
        if (!content) continue;
        model.content.replaceChildren(...Array.from(content.children));
        model.content.setAttribute('data-frame', String(index));
        if (native) {
          this.rebuild(native.content, model.content);
          native.frameKey = key;
        }
      }
  }
  drawExplanationEffects(g: Graphics, reduced: boolean) {
    const scene = this.geometry.scene;
    if (!scene) return;
    let currentFrame = 0;
    for (const item of scene.illustrations || []) {
      const record = this.explanationWorld.records.get(item.id);
      const elapsed = record?.elapsed || 0;
      const models = item.node_ids
        .map((id) => this.geometry.nodes.get(id))
        .filter((value): value is NonNullable<typeof value> => !!value);
      const points = models.map((m) => m.point);
      if (!points.length) continue;
      const moving = item.state === 'running' && !reduced;
      if (item.kind === 'algorithm') currentFrame = this.explanationWorld.frame(item);
      if (item.kind === 'journey') {
        const amount = moving ? (elapsed / 2.6) % Math.max(1, points.length) : 0;
        const index = Math.min(points.length - 1, Math.floor(amount));
        const next = Math.min(points.length - 1, index + 1);
        const blend = amount - index;
        const a = points[index];
        const b = points[next];
        const x = a.x + (b.x - a.x) * blend;
        const y = a.y + (b.y - a.y) * blend - 109;
        g.circle(x, y, 17)
          .fill(this.color('#f7f5f0', 'fill'))
          .stroke({
            color: this.color('#628276'),
            width: 1.3,
          });
        g.circle(x, y - 4, 4).fill(this.color('#628276', 'fill'));
        g.moveTo(x - 7, y + 9)
          .quadraticCurveTo(x - 7, y + 1, x, y + 1)
          .quadraticCurveTo(x + 7, y + 1, x + 7, y + 9)
          .stroke({
            color: this.color('#628276'),
            width: 2,
          });
      }
      if (item.kind === 'cause') {
        const edges = scene.edges.filter(
          (e) => item.node_ids.includes(e.from) && item.node_ids.includes(e.to),
        );
        if (edges.length) {
          const phase = moving ? (elapsed / 2) % edges.length : 0;
          const edge = edges[Math.floor(phase)];
          const progress = phase % 1;
          const p = this.routePoint([edge.from, edge.to], progress);
          const target = this.geometry.nodes.get(edge.to)?.point;
          g.circle(p.x, p.y, 5).fill(this.color('#cb7952', 'fill'));
          if (target)
            g.circle(target.x, target.y - 25, 69 + progress * 22).stroke({
              color: this.color('#c17b57'),
              width: 1.8,
              alpha: moving ? 0.55 * (1 - progress) : 0.35,
            });
        }
      }
      if (item.kind === 'concept') {
        const node = models.find((m) => this.geometry.focusIds.includes(m.node.id)) || models[0];
        const p = node.point;
        const radius = node.node.emphasis === 'hero' ? 86 : 67;
        g.circle(p.x, p.y - 25, radius + (moving ? 3 * Math.sin(elapsed * 1.4) : 0)).stroke({
          color: this.color('#8baf99'),
          width: 1,
          alpha: 0.45,
        });
      }
      if (item.kind === 'timeline') {
        const id =
          this.geometry.focusIds.find((id) => item.node_ids.includes(id)) || item.node_ids[0];
        const mark = this.geometry.marks.get('stop-' + id)?.point;
        if (mark)
          g.circle(mark.x, mark.y, 12 + (moving ? Math.sin(elapsed * 1.6) * 3 : 0)).stroke({
            color: this.color('#cb7952'),
            width: 1.8,
            alpha: 0.55,
          });
      }
      if (item.kind === 'funnel' && points.length > 1) {
        const phase = moving ? (elapsed / 2.2) % (points.length - 1) : 0;
        const index = Math.floor(phase);
        const a = points[index];
        const b = points[index + 1];
        const t = phase % 1;
        g.circle(a.x, a.y + 76 + Math.max(0, b.y - a.y - 152) * t, 4).fill(
          this.color('#71987d', 'fill'),
        );
      }
      if (item.kind === 'transform') {
        const edge = transformationPair(scene, item.node_ids);
        if (edge) {
          const a = this.geometry.nodes.get(edge.from)?.point;
          const b = this.geometry.nodes.get(edge.to)?.point;
          const t = reduced ? 1 : Math.min(1, elapsed / 2.6);
          const eased = t * t * (3 - 2 * t);
          if (a && b)
            g.roundRect(
              a.x + (b.x - a.x) * eased - 137,
              a.y + (b.y - a.y) * eased - 63,
              274,
              126,
              8,
            ).stroke({
              color: this.color('#709c83'),
              width: 2,
              alpha: 0.75,
            });
        }
      }
      if (item.kind === 'chart') {
        const domain = chartDomain(scene, item);
        if (!domain) continue;
        const progress = reduced ? 1 : Math.min(1, elapsed / 0.8);
        const eased = 1 - (1 - progress) ** 3;
        for (const model of models) {
          const native = this.nodes.get(model.node.id);
          const graphics = native?.content.children[0]?.children.find(
            (c) => c.label === 'measured-bar',
          );
          if (!graphics) continue;
          const zero = (0 - domain.min) / domain.span;
          if (this.geometry.compact) {
            const x = -145 + zero * 290;
            graphics.pivot.x = x;
            graphics.x = x;
            graphics.scale.x = eased;
          } else {
            const y = 90 - zero * 220;
            graphics.pivot.y = y;
            graphics.y = y;
            graphics.scale.y = eased;
          }
        }
      }
    }
    this.surface.dataset.illustrations = String(scene.illustrations?.length || 0);
    this.surface.dataset.frame = String(currentFrame);
  }
  syncEdges() {
    const P = this.P;
    for (const [id, record] of this.edges)
      if (!this.geometry.edges.has(id)) {
        record.container.destroy({
          children: true,
        });
        this.edges.delete(id);
      }
    for (const [id, model] of this.geometry.edges) {
      let record = this.edges.get(id);
      if (!record) {
        const container = new P.Container();
        const line = new P.Graphics();
        const arrow = new P.Graphics();
        const label = new P.Container();
        container.addChild(line, arrow, label);
        this.edgeLayer.addChild(container);
        record = {
          container,
          line,
          arrow,
          label,
          signature: '',
          born: performance.now(),
          model,
        };
        this.edges.set(id, record);
        this.rebuild(label, model.label);
      }
      record.model = model;
      if (record.label.children[0]) this.transform(model.label, record.label.children[0]);
    }
  }
  routePoint(path: string[] | null, progress: number) {
    if (!path?.length)
      return {
        x: 0,
        y: 0,
      };
    if (path.length === 1)
      return (
        this.geometry.nodes.get(path[0])?.point || {
          x: 0,
          y: 0,
        }
      );
    const segments = [];
    for (let i = 0; i < path.length - 1; i++) {
      const edge = [...this.geometry.edges.values()].find(
        (e) => e.edge.from === path[i] && e.edge.to === path[i + 1],
      );
      if (edge) {
        const length = edge.path.getTotalLength();
        segments.push({
          edge,
          length,
        });
      }
    }
    let distance =
      Math.max(0, Math.min(1, progress)) * segments.reduce((sum, s) => sum + s.length, 0);
    for (const segment of segments) {
      if (distance <= segment.length) return segment.edge.path.getPointAtLength(distance);
      distance -= segment.length;
    }
    return (
      this.geometry.nodes.get(path.at(-1)!)?.point || {
        x: 0,
        y: 0,
      }
    );
  }
  poolPlan(behavior: Behavior, id: string): PoolPlan | null {
    const model = this.geometry.nodes.get(id);
    if (!model) return null;
    const size = model.size || {
      width: 270,
      height: 132,
    };
    const count = Math.min(4, behavior.quantity || 2);
    const rowHeight = Math.min(29, (size.height - 40) / count - 5);
    const rows = Array.from(
      {
        length: count,
      },
      (_, i) => ({
        x: model.point.x - size.width / 2 + 15,
        y: model.point.y - size.height / 2 + 33 + i * (rowHeight + 5),
        width: size.width - 30,
        height: rowHeight,
        label: behavior.quantity ? 'Worker ' + (i + 1) : 'Worker',
      }),
    );
    const label = behavior.quantity
      ? `${behavior.quantity} parallel workers`
      : 'Parallel workers · …';
    return {
      id,
      x: model.point.x,
      y: model.point.y,
      width: size.width,
      height: size.height,
      rows,
      label:
        (behavior.state === 'proposed'
          ? 'Proposed · '
          : behavior.state === 'paused'
            ? 'Paused · '
            : '') + label,
      state: behavior.state,
    };
  }
  effectsPlan(): EffectsPlan {
    const scene = this.world.scene;
    const pools: EffectsPlan['pools'] = [];
    const tokens: EffectsPlan['tokens'] = [];
    const buffers: EffectsPlan['buffers'] = [];
    const wraps: EffectsPlan['wraps'] = [];
    for (const behavior of scene.behaviors || []) {
      if (behavior.kind === 'parallel')
        for (const id of behavior.targets) {
          const pool = this.poolPlan(behavior, id);
          if (pool) pools.push(pool);
        }
      if (behavior.kind === 'wrap') {
        const records = behavior.targets
          .map((id) => this.geometry.nodes.get(id))
          .filter((value): value is NonNullable<typeof value> => !!value);
        if (!records.length) continue;
        const left = Math.min(...records.map((r) => r.point.x - (r.size?.width || 210) / 2)) - 22;
        const top = Math.min(...records.map((r) => r.point.y - (r.size?.height || 110) / 2)) - 37;
        wraps.push({
          id: behavior.id,
          x: left,
          y: top,
          width:
            Math.max(...records.map((r) => r.point.x + (r.size?.width || 210) / 2)) + 22 - left,
          height:
            Math.max(...records.map((r) => r.point.y + (r.size?.height || 110) / 2)) + 22 - top,
          label: behavior.label,
          state: behavior.state,
        });
      }
    }
    for (const pile of this.world.piles.values()) {
      const model = this.geometry.nodes.get(pile.descriptor.targets[0]);
      if (!model || pile.descriptor.state === 'proposed') continue;
      const size = model.size || {
        width: 210,
        height: 110,
      };
      buffers.push({
        id: pile.descriptor.id,
        target: pile.descriptor.targets[0],
        ...model.point,
        size,
        congested: pile.descriptor.state === 'congested',
        label: pile.descriptor.label,
      });
      pile.backlog.forEach((token, index) =>
        tokens.push({
          id: token.id,
          x: model.point.x - Math.min(7, pile.backlog.length - 1) * 7 + (index % 8) * 14,
          y: model.point.y + size.height / 2 + 17 + Math.floor(index / 8) * 12,
          color: this.color('#cb6545'),
          alpha: 1,
        }),
      );
    }
    for (const flow of this.world.flows.values()) {
      const d = flow.descriptor;
      const settings = this.world.settings(flow);
      const buffer = this.geometry.nodes.get(settings.buffer);
      if (!buffer || settings.state === 'proposed') continue;
      if (settings.buffered)
        buffers.push({
          id: d.id,
          target: settings.buffer,
          x: buffer.point.x,
          y: buffer.point.y,
          size: buffer.size || {
            width: 210,
            height: 110,
          },
          congested: settings.state === 'congested',
          label:
            (this.world.scene.behaviors || []).find(
              (b) => b.kind === 'accumulate' && b.targets.includes(settings.buffer),
            )?.label || '',
        });
      for (const token of flow.incoming) {
        const path = behaviorPath(
          scene,
          token.source || d.sources[0],
          settings.buffered ? settings.buffer : token.target || d.targets[0],
        );
        tokens.push({
          id: token.id,
          ...this.routePoint(path, token.progress),
          color: this.color('#6385aa'),
          alpha: 1,
        });
      }
      flow.backlog.forEach((token, index) =>
        tokens.push({
          id: token.id,
          x: buffer.point.x - Math.min(7, flow.backlog.length - 1) * 7 + (index % 8) * 14,
          y: buffer.point.y + (buffer.size?.height || 110) / 2 + 17 + Math.floor(index / 8) * 12,
          color: settings.state === 'congested' ? '#cb6545' : '#63917e',
          alpha: 1,
        }),
      );
      for (const token of flow.outgoing) {
        const pool = pools.find((p) => p.id === (token.target || d.targets[0]));
        const path = behaviorPath(scene, settings.buffer, token.target || d.targets[0]);
        let point = this.routePoint(path, token.progress);
        if (pool && token.progress > 0.75) {
          const row = pool.rows[token.lane % pool.rows.length];
          const amount = (token.progress - 0.75) * 4;
          point = {
            x: point.x + (row.x + 12 - point.x) * amount,
            y: point.y + (row.y + row.height / 2 - point.y) * amount,
          };
        }
        tokens.push({
          id: token.id,
          ...point,
          color: this.color('#3c8b74'),
          alpha: Math.min(1, (1 - token.progress) * 5),
        });
      }
    }
    return {
      pools,
      tokens,
      buffers,
      wraps,
    };
  }
  nativeText(content: string, x: number, y: number, size = 11, color = '#5a736b') {
    return new this.P.Text({
      text: content,
      x,
      y,
      style: {
        fontFamily: ['DM Sans', 'sans-serif'],
        fontSize: size,
        fill: this.color(color, 'text'),
      },
    });
  }
  drawEffects(plan: EffectsPlan) {
    const P = this.P;
    const g = this.effectGraphics;
    g.clear();
    for (const [id, record] of this.nodes) {
      const pool = plan.pools.find((p) => p.id === id);
      record.content.visible = !pool;
      const signature =
        pool && JSON.stringify([pool.width, pool.height, pool.label, pool.state, pool.rows.length]);
      if (record.poolSignature !== signature) {
        this.clearChildren(record.pool);
        record.poolSignature = signature;
        if (pool) {
          const shape = new P.Graphics();
          shape
            .roundRect(-pool.width / 2, -pool.height / 2, pool.width, pool.height, 10)
            .fill(this.color('#f3f8f2', 'surface'))
            .stroke({
              color: this.color('#b4cfc0'),
              width: 1,
            });
          record.pool.addChild(
            shape,
            this.nativeText(pool.label, -pool.width / 2 + 15, -pool.height / 2 + 10, 12),
          );
          pool.rows.forEach((row) => {
            const x = row.x - pool.x;
            const y = row.y - pool.y;
            shape.roundRect(x, y, row.width, row.height, 5).fill({
              color: this.color('#d8e9df', 'surface'),
              alpha: pool.state === 'proposed' ? 0.5 : 0.9,
            });
            shape.circle(x + 11, y + row.height / 2, 3).fill(this.color('#4d8b72', 'fill'));
            record.pool.addChild(
              this.nativeText(row.label, x + 23, y + Math.max(2, (row.height - 12) / 2), 11),
            );
          });
        }
      }
    }
    for (const pool of plan.pools) {
      const port = {
        x: pool.x - pool.width / 2 - 14,
        y: pool.y,
      };
      for (const row of pool.rows)
        g.moveTo(port.x, port.y)
          .bezierCurveTo(
            port.x + 16,
            port.y,
            row.x - 12,
            row.y + row.height / 2,
            row.x + 4,
            row.y + row.height / 2,
          )
          .stroke({
            color: this.color('#659a84'),
            width: 1.25,
            alpha: pool.state === 'proposed' ? 0.35 : 0.8,
          });
    }
    for (const buffer of plan.buffers)
      if (buffer.congested)
        g.roundRect(
          buffer.x - buffer.size.width / 2 - 7,
          buffer.y - buffer.size.height / 2 - 7,
          buffer.size.width + 14,
          buffer.size.height + 14,
          14,
        ).stroke({
          color: this.color('#ce6f50'),
          alpha: this.preference?.matches ? 0.5 : 0.25 + (Math.sin(this.world.time * 2) + 1) * 0.15,
          width: 2,
        });
    for (const wrap of plan.wraps) {
      g.roundRect(wrap.x, wrap.y, wrap.width, wrap.height, 14).stroke({
        color: this.color('#6b8aa6'),
        alpha: 0.7,
        width: 1.6,
      });
      const p =
        this.preference?.matches || ['paused', 'proposed'].includes(wrap.state)
          ? 0
          : (this.world.time * 0.12) % 1;
      const perimeter = 2 * (wrap.width + wrap.height);
      const distance = p * perimeter;
      let x = wrap.x;
      let y = wrap.y;
      if (distance < wrap.width) x += distance;
      else if (distance < wrap.width + wrap.height) {
        x += wrap.width;
        y += distance - wrap.width;
      } else if (distance < 2 * wrap.width + wrap.height) {
        x += 2 * wrap.width + wrap.height - distance;
        y += wrap.height;
      } else y += perimeter - distance;
      g.circle(x, y, 3).fill(this.color('#5f85ac', 'fill'));
    }
    const wrapIds = new Set(plan.wraps.map((w) => w.id));
    for (const [id, label] of this.wrapLabels)
      if (!wrapIds.has(id)) {
        label.destroy();
        this.wrapLabels.delete(id);
      }
    for (const wrap of plan.wraps) {
      let label = this.wrapLabels.get(wrap.id);
      if (!label) {
        label = this.nativeText('', 0, 0, 11, '#5f7e9a');
        this.effectLayer.addChild(label);
        this.wrapLabels.set(wrap.id, label);
      }
      label.text = (wrap.state === 'proposed' ? 'Proposed · ' : '') + wrap.label;
      label.position.set(wrap.x + 12, wrap.y + 8);
    }
    const tokenIds = new Set(plan.tokens.map((t) => t.id));
    for (const [id, token] of this.tokens)
      if (!tokenIds.has(id)) {
        token.destroy();
        this.tokens.delete(id);
      }
    for (const token of plan.tokens) {
      let object = this.tokens.get(token.id);
      if (!object) {
        object = new P.Graphics();
        object.roundRect(-5, -3, 10, 6, 2).fill(this.color('#ffffff', 'fill'));
        object.position.set(token.x, token.y);
        this.tokens.set(token.id, object);
        this.effectLayer.addChild(object);
      }
      const blend = this.preference?.matches ? 1 : 0.28;
      object.x += (token.x - object.x) * blend;
      object.y += (token.y - object.y) * blend;
      object.tint = this.color(token.color, 'fill');
      object.alpha = token.alpha;
    }
  }
  update(seconds: number) {
    if (!this.ready) return;
    try {
      const reduced = this.preference?.matches || this.motionPaused;
      const now = performance.now();
      if (!reduced) {
        this.world.step(seconds);
        this.explanationWorld.step(seconds);
      }
      this.applyExplanationFrames();
      const box = this.svg.viewBox.baseVal;
      const width = this.app.screen.width;
      const height = this.app.screen.height;
      const scale = Math.min(width / Math.max(1, box.width), height / Math.max(1, box.height));
      this.root.scale.set(scale);
      this.root.position.set(
        (width - box.width * scale) / 2 - box.x * scale,
        (height - box.height * scale) / 2 - box.y * scale,
      );
      let entering = false;
      let freeformMoving = false;
      for (let index = this.retiringNodes.length - 1; index >= 0; index--) {
        const record = this.retiringNodes[index];
        record.elapsedMs += seconds * 1000;
        if (reduced || record.elapsedMs >= drawingEditMs) {
          this.destroyDrawingObject(record.container);
          this.retiringNodes.splice(index, 1);
        } else {
          record.container.alpha =
            record.alpha * (1 - easeDrawing(record.elapsedMs / drawingEditMs));
          freeformMoving = true;
        }
      }
      for (const record of this.nodes.values()) {
        if (reduced) {
          this.clearOutgoingDrawing(record);
          if (record.targetPoint && record.drawing)
            record.container.position.set(record.targetPoint.x, record.targetPoint.y);
          record.positionTransition = undefined;
        }
        if (record.positionTransition) {
          const motion = record.positionTransition;
          motion.elapsedMs += seconds * 1000;
          const progress = easeDrawing(motion.elapsedMs / drawingEditMs);
          record.container.position.set(
            motion.from.x + (motion.to.x - motion.from.x) * progress,
            motion.from.y + (motion.to.y - motion.from.y) * progress,
          );
          if (progress < 1) freeformMoving = true;
          else record.positionTransition = undefined;
        }
        for (let index = (record.outgoing?.length || 0) - 1; index >= 0; index--) {
          const layer = record.outgoing![index];
          layer.container.position.set(
            layer.originPoint.x - record.container.x,
            layer.originPoint.y - record.container.y,
          );
          layer.elapsedMs += seconds * 1000;
          if (layer.elapsedMs >= drawingEditMs) {
            this.destroyDrawingObject(layer.container);
            record.outgoing!.splice(index, 1);
          } else {
            layer.container.alpha = 1 - easeDrawing(layer.elapsedMs / drawingEditMs);
            freeformMoving = true;
          }
        }
        const progress =
          reduced || this.geometry.scene?.type === 'freeform'
            ? 1
            : Math.min(1, (now - record.born) / 420);
        record.container.alpha = progress;
        if (progress < 1) entering = true;
        for (const object of record.freeformMotion || []) {
          const m = object.freeformMotion!;
          object.x = m.x;
          object.y = m.y;
          object.alpha = m.alpha;
          object.scale.set(m.scaleX, m.scaleY);
          if (reduced) {
            m.elapsedMs = Math.max(1000, m.elapsedMs);
            m.transition = undefined;
            m.isEntering = false;
            m.arrivalMs = drawingArrivalMs;
          } else {
            m.elapsedMs += seconds * 1000;
            m.transitionMs += seconds * 1000;
            m.arrivalMs += seconds * 1000;
          }
          const progress = reduced ? 1 : easeDrawing(m.elapsedMs / 650);
          if (m.particles) {
            for (let index = 0; index < m.particles.length; index++) {
              const particle = m.particles[index];
              particle.visible = !reduced && !!m.points?.length;
              if (!reduced && m.points) {
                const phase = (m.elapsedMs / 2500 + index / m.particles.length) % 1;
                const point = pointAlongDrawing(m.points, phase);
                particle.position.set(point.x, point.y);
                particle.alpha = drawingFlowOpacity(m.contours || [], phase);
              }
            }
          }
          if (m.stroke && m.points?.length) {
            const stroke = m.stroke;
            if (progress < 1) {
              const graphics = stroke.graphics.clear();
              const last = progress * (m.points.length - 1);
              graphics.moveTo(m.points[0].x, m.points[0].y);
              for (let index = 1; index <= Math.floor(last); index++) {
                const point = m.points[index];
                if (point.isMove) graphics.moveTo(point.x, point.y);
                else graphics.lineTo(point.x, point.y);
              }
              const point = pointAlongDrawing(m.points, progress);
              graphics.lineTo(point.x, point.y).stroke({
                color: stroke.color,
                width: stroke.width,
                alpha: stroke.alpha,
                cap: 'round',
                join: 'round',
              });
              stroke.isComplete = false;
            } else if (!stroke.isComplete) {
              const graphics = stroke.graphics.clear();
              this.shapePath(graphics, stroke.source);
              graphics.stroke({
                color: stroke.color,
                width: stroke.width,
                alpha: stroke.alpha,
                cap: 'round',
                join: 'round',
              });
              stroke.isComplete = true;
            }
          }
          if (!reduced) {
            if (m.isEntering) {
              const arrival = drawingArrivalFrame(m.arrivalMs, m.isText);
              if (m.isCrossfading || !['grow', 'reveal', 'draw'].includes(m.kind)) {
                object.alpha *= arrival.alpha;
                object.y += arrival.y;
              }
              if (m.arrivalMs < drawingArrivalMs) freeformMoving = true;
              else m.isEntering = false;
            }
            const wave = Math.sin(m.elapsedMs / 900);
            if (m.kind === 'float') object.y += wave * 3;
            if (m.kind === 'pulse') object.alpha *= 0.88 + 0.12 * wave;
            if (m.kind === 'reveal') object.alpha *= progress;
            if (m.kind === 'grow') {
              const anchor = object.getLocalBounds();
              const amount = 0.82 + 0.18 * progress;
              object.scale.set(m.scaleX * amount, m.scaleY * amount);
              object.x += (1 - amount) * (anchor.x + anchor.width / 2);
              object.y += (1 - amount) * (anchor.y + anchor.height / 2);
              object.alpha *= progress;
            }
            if (
              ['float', 'pulse', 'flow'].includes(m.kind) ||
              (['draw', 'reveal', 'grow'].includes(m.kind) && progress < 1)
            )
              freeformMoving = true;
            if (m.transition) {
              const frame = drawingTransitionFrame(m.transition, m.transitionMs);
              object.x += frame.x;
              object.y += frame.y;
              object.scale.x *= frame.scaleX;
              object.scale.y *= frame.scaleY;
              if (m.transitionMs < drawingEditMs) freeformMoving = true;
              else m.transition = undefined;
            }
          }
        }
      }
      for (const record of this.edges.values()) {
        const path = record.model.path;
        const d = path.getAttribute('d') || '';
        const progress = reduced ? 1 : Math.min(1, (now - record.born) / 600);
        const focused =
          this.geometry.focusIds.includes(record.model.edge.from) &&
          this.geometry.focusIds.includes(record.model.edge.to);
        const signature = d + ':' + progress.toFixed(3) + ':' + focused;
        if (signature !== record.signature && d) {
          record.signature = signature;
          record.line.clear();
          record.arrow.clear();
          const length = path.getTotalLength();
          const end = length * progress;
          const steps = Math.max(2, Math.ceil(end / 9));
          for (let i = 0; i <= steps; i++) {
            const p = path.getPointAtLength((end * i) / steps);
            if (!i) record.line.moveTo(p.x, p.y);
            else record.line.lineTo(p.x, p.y);
          }
          record.line.stroke({
            color: focused ? '#cb6545' : '#a3aa9f',
            width: 1.3,
          });
          if (progress === 1 && length > 2) {
            const p = path.getPointAtLength(length);
            const before = path.getPointAtLength(length - 2);
            const angle = Math.atan2(p.y - before.y, p.x - before.x);
            const c = Math.cos(angle);
            const s = Math.sin(angle);
            record.arrow
              .moveTo(p.x, p.y)
              .lineTo(p.x - 8 * c + 3 * s, p.y - 8 * s - 3 * c)
              .lineTo(p.x - 8 * c - 3 * s, p.y - 8 * s + 3 * c)
              .closePath()
              .fill(this.color('#929b8c', 'fill'));
          }
        }
        if (progress < 1) entering = true;
      }
      const plan = this.effectsPlan();
      this.drawEffects(plan);
      this.drawExplanationEffects(this.effectGraphics, reduced);
      this.surface.dataset.flows = String(this.world.flows.size);
      this.surface.dataset.waiting = String(
        this.world.snapshot().reduce((n, f) => n + f.waiting, 0),
      );
      this.surface.dataset.particles = String(this.tokens.size);
      this.surface.dataset.workers = String(plan.pools.reduce((n, p) => n + p.rows.length, 0));
      this.surface.dataset.wraps = String(plan.wraps.length);
      this.surface.dataset.freeformMotion = String(freeformMoving && !reduced);
      this.app.renderer.render({
        container: this.app.stage,
      });
      for (const callback of this.frameListeners || []) {
        try {
          callback(this.surface);
        } catch {
          /* A recording failure must never interrupt the live canvas. */
        }
      }
      this.dirty = false;
      if (
        (reduced || (!this.world.moving && !this.explanationWorld.moving && !freeformMoving)) &&
        !entering
      )
        this.app.ticker.stop();
    } catch (error) {
      this.fallback(error);
    }
  }
  exportOverlay(svg: SVGSVGElement) {
    const make = createSvgElement;
    const plan = this.effectsPlan();
    const group = make('g', {
      'data-illustrative-motion': 'snapshot',
    });
    for (const pool of plan.pools) {
      const original = [...svg.querySelectorAll('[data-node]')]
        .find((n) => n.getAttribute('data-node') === pool.id)
        ?.querySelector('.concept-content');
      if (original) original.setAttribute('opacity', String(0));
      group.append(
        make('rect', {
          x: pool.x - pool.width / 2,
          y: pool.y - pool.height / 2,
          width: pool.width,
          height: pool.height,
          rx: 10,
          fill: '#f3f8f2',
          stroke: '#b4cfc0',
        }),
        make(
          'text',
          {
            x: pool.x - pool.width / 2 + 15,
            y: pool.y - pool.height / 2 + 22,
            'font-size': 12,
            fill: '#5a736b',
            'font-family': 'sans-serif',
          },
          pool.label,
        ),
      );
      for (const row of pool.rows)
        group.append(
          make('rect', {
            x: row.x,
            y: row.y,
            width: row.width,
            height: row.height,
            rx: 5,
            fill: '#d8e9df',
          }),
          make(
            'text',
            {
              x: row.x + 23,
              y: row.y + row.height / 2 + 4,
              'font-size': 11,
              fill: '#5a736b',
              'font-family': 'sans-serif',
            },
            row.label,
          ),
        );
    }
    for (const token of plan.tokens)
      group.append(
        make('rect', {
          x: token.x - 5,
          y: token.y - 3,
          width: 10,
          height: 6,
          rx: 2,
          fill: token.color,
        }),
      );
    for (const wrap of plan.wraps)
      group.append(
        make('rect', {
          x: wrap.x,
          y: wrap.y,
          width: wrap.width,
          height: wrap.height,
          rx: 14,
          fill: 'none',
          stroke: '#6b8aa6',
          'stroke-width': 1.6,
        }),
        make(
          'text',
          {
            x: wrap.x + 12,
            y: wrap.y + 20,
            'font-size': 11,
            fill: '#5f7e9a',
            'font-family': 'sans-serif',
          },
          wrap.label,
        ),
      );
    svg.append(group);
  }
}
