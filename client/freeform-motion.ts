import type { Point, Primitive } from '../shared/scene.ts';

export const freeformMotionKinds = ['none', 'pulse', 'float', 'flow', 'draw', 'reveal', 'grow'];
export interface DrawingPathPoint extends Point {
  isMove?: boolean;
}
export interface DrawingFlowContour {
  from: number;
  to: number;
}
export function drawingFlowContours(points: readonly DrawingPathPoint[]): DrawingFlowContour[] {
  if (points.length < 2) return [];
  const contours: DrawingFlowContour[] = [];
  let start = 0;
  for (let index = 1; index <= points.length; index++) {
    if (index < points.length && !points[index].isMove) continue;
    contours.push({ from: start / (points.length - 1), to: (index - 1) / (points.length - 1) });
    start = index;
  }
  return contours;
}
export function drawingFlowOpacity(
  contours: readonly DrawingFlowContour[],
  progress: number,
): number {
  const contour = contours.find((value) => progress >= value.from && progress <= value.to);
  if (!contour || contour.to <= contour.from) return 0;
  const local = (progress - contour.from) / (contour.to - contour.from);
  return easeDrawing(Math.min(1, local * 8, (1 - local) * 8)) * 0.85;
}

export function easeDrawing(progress: number): number {
  const bounded = Math.max(0, Math.min(1, progress));
  return bounded * bounded * (3 - 2 * bounded);
}

export const drawingArrivalMs = 420;
export const drawingEditMs = 420;

export function drawingArrivalFrame(elapsedMs: number, isText = false) {
  const progress = isText ? 1 : easeDrawing(elapsedMs / drawingArrivalMs);
  return { alpha: progress, y: (1 - progress) * 3 };
}

export function shouldCrossfadeDrawing(previous: Primitive, current: Primitive): boolean {
  if (previous.kind === 'text' || current.kind === 'text') return false;
  return (
    previous.kind !== current.kind ||
    previous.path !== current.path ||
    previous.rotation !== current.rotation ||
    previous.fill !== current.fill ||
    previous.stroke !== current.stroke ||
    previous.strokeWidth !== current.strokeWidth ||
    previous.opacity !== current.opacity
  );
}

export function drawingTransition(previous: Primitive, current: Primitive) {
  const canResize =
    previous.kind === current.kind &&
    !previous.rotation &&
    !current.rotation &&
    ['rect', 'ellipse'].includes(current.kind);
  return {
    x: previous.x - current.x,
    y: previous.y - current.y,
    scaleX: canResize && current.width ? previous.width / current.width : 1,
    scaleY: canResize && current.height ? previous.height / current.height : 1,
    anchor: current.kind === 'path' ? { x: 0, y: 0 } : { x: current.x, y: current.y },
  };
}

export function drawingTransitionFrame(
  transition: ReturnType<typeof drawingTransition> | undefined,
  elapsedMs: number,
) {
  if (!transition) return { x: 0, y: 0, scaleX: 1, scaleY: 1 };
  const remaining = 1 - easeDrawing(elapsedMs / drawingEditMs);
  const scaleX = 1 + (transition.scaleX - 1) * remaining;
  const scaleY = 1 + (transition.scaleY - 1) * remaining;
  return {
    x: transition.x * remaining + (1 - scaleX) * transition.anchor.x,
    y: transition.y * remaining + (1 - scaleY) * transition.anchor.y,
    scaleX,
    scaleY,
  };
}

export function pointAlongDrawing(points: readonly DrawingPathPoint[], progress: number): Point {
  if (!points.length) return { x: 0, y: 0 };
  const offset = Math.max(0, Math.min(1, progress)) * (points.length - 1);
  const start = Math.floor(offset);
  const from = points[start];
  const to = points[Math.min(points.length - 1, start + 1)];
  if (to.isMove) return { x: from.x, y: from.y };
  return {
    x: from.x + (to.x - from.x) * (offset - start),
    y: from.y + (to.y - from.y) * (offset - start),
  };
}

// Preserve pen lifts. Sampling a compound path as one polyline would draw
// invented connectors between separate contours (and move flow dots off-path).
export function sampleDrawingPath(source: SVGPathElement): DrawingPathPoint[] {
  const segments = (source.getAttribute('d') || '').match(/[Mm][^Mm]*/g) || [];
  if (!segments.length || segments.length > 64) return [];
  const paths: { path: SVGPathElement; length: number }[] = [];
  let last: Point = { x: 0, y: 0 };
  const number = '[-+]?(?:\\d*\\.\\d+|\\d+\\.?\\d*)(?:[eE][-+]?\\d+)?';
  const move = new RegExp(`^([Mm])\\s*(${number})[,\\s]*(${number})`);
  for (const segment of segments) {
    const match = segment.match(move);
    if (!match) return [];
    const isRelative = match[1] === 'm';
    const start = {
      x: Number(match[2]) + (isRelative ? last.x : 0),
      y: Number(match[3]) + (isRelative ? last.y : 0),
    };
    let rest = segment.slice(match[0].length).trim();
    if (isRelative && /^[-+.\d]/.test(rest)) rest = `l ${rest}`;
    const path = source.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M ${start.x} ${start.y} ${rest}`);
    const length = path.getTotalLength();
    last = length ? path.getPointAtLength(length) : start;
    paths.push({ path, length });
  }
  const totalLength = paths.reduce((total, segment) => total + segment.length, 0);
  if (!totalLength) return [];
  const remainingPoints = 256 - paths.length * 2;
  return paths.flatMap(({ path, length }) => {
    const steps = 1 + Math.floor((remainingPoints * length) / totalLength);
    return Array.from({ length: steps + 1 }, (_, index) => {
      const point = path.getPointAtLength((length * index) / steps);
      return { x: point.x, y: point.y, isMove: index === 0 };
    });
  });
}
