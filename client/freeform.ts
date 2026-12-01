import { createSvgElement as freeformElement } from './svg.ts';
import type {
  Scene,
  FreeformScene,
  Drawing,
  Primitive,
  FreeformPatch,
  SceneDecision,
  Point,
  Size,
  Layout,
} from '../shared/scene.ts';
import { sceneText } from './scene.ts';
import { freeformMotionKinds } from './freeform-motion.ts';
import { validateComponentParts } from '../shared/components.ts';

// A drawing is a semantic scope; primitives are plain vector instructions.
// The model may compose any bounded vector geometry. No raw SVG/HTML, event
// attributes, URLs, fonts, shaders or executable content enter the renderer.
export const freeformPrimitiveSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: {
      type: 'string',
    },
    kind: {
      type: 'string',
      enum: ['rect', 'ellipse', 'path', 'text'],
    },
    x: {
      type: 'number',
    },
    y: {
      type: 'number',
    },
    width: {
      type: 'number',
    },
    height: {
      type: 'number',
    },
    path: {
      type: 'string',
    },
    text: {
      type: 'string',
    },
    fill: {
      type: 'string',
      pattern: '^(?:none|#[0-9A-Fa-f]{6})$',
    },
    stroke: {
      type: 'string',
      pattern: '^(?:none|#[0-9A-Fa-f]{6})$',
    },
    strokeWidth: {
      type: 'number',
    },
    opacity: {
      type: 'number',
    },
    fontSize: {
      type: 'number',
    },
    fontFamily: {
      type: 'string',
      enum: ['sans', 'serif', 'mono'],
    },
    rotation: {
      type: 'number',
    },
    motion: {
      type: 'string',
      enum: ['none', 'pulse', 'float'],
    },
  },
  required: [
    'id',
    'kind',
    'x',
    'y',
    'width',
    'height',
    'path',
    'text',
    'fill',
    'stroke',
    'strokeWidth',
    'opacity',
    'fontSize',
    'fontFamily',
    'rotation',
    'motion',
  ],
};
export const freeformDrawingSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: {
      type: 'string',
    },
    x: {
      type: 'number',
    },
    y: {
      type: 'number',
    },
    width: {
      type: 'number',
    },
    height: {
      type: 'number',
    },
    primitives: {
      type: 'array',
      items: freeformPrimitiveSchema,
    },
    label: {
      type: 'string',
    },
    description: {
      type: 'string',
    },
  },
  required: ['id', 'label', 'description', 'x', 'y', 'width', 'height', 'primitives'],
};
export const freeformDecisionSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['update', 'focus', 'hold'],
    },
    title: {
      type: 'string',
    },
    drawings: {
      type: 'array',
      description:
        'Only new or changed semantic scopes. Preserve IDs, bounds and unaffected content. Put rough complete primitives first; useful marks render before the rest of this response finishes.',
      items: freeformDrawingSchema,
    },
    remove_ids: {
      type: 'array',
      items: {
        type: 'string',
      },
    },
    focus_ids: {
      type: 'array',
      items: {
        type: 'string',
      },
    },
  },
  required: ['action', 'title', 'drawings', 'remove_ids', 'focus_ids'],
};
export const freeformRefinementSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['refine', 'done'],
    },
    scope_id: {
      type: 'string',
    },
    base_version: {
      type: 'integer',
    },
    primitives: {
      type: 'array',
      description:
        'Changed/new vector primitives in this scope only. Existing text must remain verbatim; do not add or remove text.',
      items: freeformPrimitiveSchema,
    },
    remove_ids: {
      type: 'array',
      items: {
        type: 'string',
      },
    },
  },
  required: ['action', 'scope_id', 'base_version', 'primitives', 'remove_ids'],
};
export const freeformLimits = {
  scopes: 32,
  primitives: 80,
  total: 640,
  extent: 12000,
  margin: 64,
  path: 4096,
  text: 500,
};
const freeformKinds = new Set(['rect', 'ellipse', 'path', 'text']);
function freeformError(message = 'The model returned an invalid freeform drawing.'): never {
  throw Error(message);
}
function freeformID(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) freeformError();
  return value;
}
function freeformText(value: unknown, max: number, required = false) {
  if (typeof value !== 'string') freeformError();
  const text = sceneText(value);
  if (text.length > max || (required && !text.trim())) freeformError();
  return text;
}
function freeformNumber(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    freeformError();
  return Object.is(value, -0) ? 0 : value;
}
function freeformColor(value: unknown) {
  if (typeof value !== 'string') freeformError();
  const color = value.trim().toLowerCase();
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(color) || ['none', 'black', 'white'].includes(color))
    return color;
  if (color === 'transparent') return 'none';
  const rgb = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(color);
  if (rgb && rgb.slice(1).every((channel) => Number(channel) <= 255))
    return (
      '#' +
      rgb
        .slice(1)
        .map((channel) => Number(channel).toString(16).padStart(2, '0'))
        .join('')
    );
  freeformError('Freeform colors must be plain colors, not URLs or CSS.');
}
function freeformCheckPoint(x: number, y: number, bounds: Size) {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < -freeformLimits.margin ||
    y < -freeformLimits.margin ||
    x > bounds.width + freeformLimits.margin ||
    y > bounds.height + freeformLimits.margin
  )
    freeformError('A vector extends outside its drawing scope.');
}
function freeformPointChecker(primitive: Primitive, bounds: Size) {
  const angle = (primitive.rotation * Math.PI) / 180;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return (x: number, y: number) =>
    freeformCheckPoint(primitive.x + x * c - y * s, primitive.y + x * s + y * c, bounds);
}
function freeformCheckArc(
  x1: number,
  y1: number,
  rx: number,
  ry: number,
  rotation: number,
  large: number,
  sweep: number,
  x2: number,
  y2: number,
  point: (x: number, y: number) => void,
  extraRotation: number,
) {
  point(x2, y2);
  if (!rx || !ry || (x1 === x2 && y1 === y2)) return;
  const phi = (rotation * Math.PI) / 180;
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const xp = c * dx + s * dy;
  const yp = -s * dx + c * dy;
  const ratio = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (ratio > 1) {
    const scale = Math.sqrt(ratio);
    rx *= scale;
    ry *= scale;
  }
  const denominator = rx * rx * yp * yp + ry * ry * xp * xp;
  const factor =
    (large === sweep ? -1 : 1) *
    Math.sqrt(Math.max(0, (rx * rx * ry * ry - denominator) / Math.max(1e-20, denominator)));
  const cxp = (factor * rx * yp) / ry;
  const cyp = (factor * -ry * xp) / rx;
  const cx = c * cxp - s * cyp + (x1 + x2) / 2;
  const cy = s * cxp + c * cyp + (y1 + y2) / 2;
  const start = Math.atan2((yp - cyp) / ry, (xp - cxp) / rx);
  let delta = Math.atan2((-yp - cyp) / ry, (-xp - cxp) / rx) - start;
  if (sweep && delta < 0) delta += Math.PI * 2;
  if (!sweep && delta > 0) delta -= Math.PI * 2;
  const full = Math.PI * 2;
  const wrap = (n: number) => ((n % full) + full) % full;
  const onArc = (angle: number) =>
    delta >= 0 ? wrap(angle - start) <= delta + 1e-8 : wrap(start - angle) <= -delta + 1e-8;
  const combined = phi + (extraRotation * Math.PI) / 180;
  const extrema = [
    Math.atan2(-ry * Math.sin(combined), rx * Math.cos(combined)),
    Math.atan2(ry * Math.cos(combined), rx * Math.sin(combined)),
  ];
  for (const angle of extrema.flatMap((a) => [a, a + Math.PI]))
    if (onArc(angle))
      point(
        cx + rx * c * Math.cos(angle) - ry * s * Math.sin(angle),
        cy + rx * s * Math.cos(angle) + ry * c * Math.sin(angle),
      );
}
function freeformPath(path: string, primitive: Primitive, bounds: Size) {
  if (typeof path !== 'string' || !path.trim() || path.length > freeformLimits.path)
    freeformError('The model returned an invalid vector path.');
  const tokens: (number | string)[] = [];
  const matcher = /[MLHVCSQTAZmlhvcsqtaz]|[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?/g;
  let previous = 0;
  for (const match of path.matchAll(matcher)) {
    if (!/^[\s,]*$/.test(path.slice(previous, match.index)))
      freeformError('Only SVG vector path commands are supported.');
    tokens.push(
      /^[A-Za-z]$/.test(match[0])
        ? match[0]
        : freeformNumber(Number(match[0]), -freeformLimits.extent, freeformLimits.extent),
    );
    previous = match.index + match[0].length;
  }
  if (
    !/^[\s,]*$/.test(path.slice(previous)) ||
    !tokens.length ||
    tokens.length > 640 ||
    !['M', 'm'].includes(tokens[0] as string)
  )
    freeformError('The model returned an invalid vector path.');
  const arity: Record<string, number> = {
    M: 2,
    L: 2,
    H: 1,
    V: 1,
    C: 6,
    S: 4,
    Q: 4,
    T: 2,
    A: 7,
    Z: 0,
  };
  const point = freeformPointChecker(primitive, bounds);
  let index = 0;
  let command: string | null = null;
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let last = '';
  let cubic: Point | null = null;
  let quadratic: Point | null = null;
  while (index < tokens.length) {
    if (typeof tokens[index] === 'string') command = tokens[index++] as string;
    else if (!command) freeformError('The vector path is missing a command.');
    const upper: string = command!.toUpperCase();
    const relative: boolean = command !== upper;
    const count = arity[upper];
    if (count === 0) {
      x = startX;
      y = startY;
      point(x, y);
      command = null;
      last = 'Z';
      cubic = quadratic = null;
      continue;
    }
    if (
      index + count > tokens.length ||
      tokens.slice(index, index + count).some((n) => typeof n !== 'number')
    )
      freeformError('The vector path has an incomplete command.');
    const p = tokens.slice(index, index + count) as number[];
    index += count;
    const px = (value: number) => value + (relative ? x : 0);
    const py = (value: number) => value + (relative ? y : 0);
    let nextX = x;
    let nextY = y;
    let nextCubic: Point | null = null;
    let nextQuadratic: Point | null = null;
    if (upper === 'H') {
      nextX = px(p[0]);
      point(nextX, y);
    } else if (upper === 'V') {
      nextY = py(p[0]);
      point(x, nextY);
    } else if (upper === 'A') {
      if (
        p[0] < 0 ||
        p[1] < 0 ||
        (p[0] > 0 && p[0] < 0.01) ||
        (p[1] > 0 && p[1] < 0.01) ||
        Math.abs(p[2]) > 360 ||
        ![0, 1].includes(p[3]) ||
        ![0, 1].includes(p[4])
      )
        freeformError('The vector arc is invalid.');
      nextX = px(p[5]);
      nextY = py(p[6]);
      freeformCheckArc(x, y, p[0], p[1], p[2], p[3], p[4], nextX, nextY, point, primitive.rotation);
    } else {
      if (upper === 'S' && ['C', 'S'].includes(last) && cubic)
        point(2 * x - cubic.x, 2 * y - cubic.y);
      if (upper === 'T' && ['Q', 'T'].includes(last) && quadratic) {
        nextQuadratic = {
          x: 2 * x - quadratic.x,
          y: 2 * y - quadratic.y,
        };
        point(nextQuadratic.x, nextQuadratic.y);
      } else if (upper === 'T')
        nextQuadratic = {
          x,
          y,
        };
      for (let n = 0; n < p.length; n += 2) point(px(p[n]), py(p[n + 1]));
      nextX = px(p.at(-2)!);
      nextY = py(p.at(-1)!);
      if (upper === 'C')
        nextCubic = {
          x: px(p[2]),
          y: py(p[3]),
        };
      if (upper === 'S')
        nextCubic = {
          x: px(p[0]),
          y: py(p[1]),
        };
      if (upper === 'Q')
        nextQuadratic = {
          x: px(p[0]),
          y: py(p[1]),
        };
      if (upper === 'M') {
        startX = nextX;
        startY = nextY;
        command = relative ? 'l' : 'L';
      }
    }
    x = nextX;
    y = nextY;
    cubic = nextCubic;
    quadratic = nextQuadratic;
    last = upper;
  }
  return path.trim();
}
export function freeformTextLines(text: string, width: number, fontSize: number) {
  if (!width) return text.split('\n');
  const limit = Math.max(2, Math.floor(width / (fontSize * 0.6)));
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const original of paragraph.split(/\s+/).filter(Boolean)) {
      let word = original;
      while (word.length > limit) {
        if (line) {
          lines.push(line);
          line = '';
        }
        lines.push(word.slice(0, limit));
        word = word.slice(limit);
      }
      if (!word) continue;
      if (line && (line + ' ' + word).length > limit) {
        lines.push(line);
        line = word;
      } else line += (line ? ' ' : '') + word;
    }
    lines.push(line);
  }
  return lines;
}
export function validateFreeformPrimitive(
  raw: Primitive,
  bounds = {
    width: freeformLimits.extent,
    height: freeformLimits.extent,
  },
) {
  if (!raw || !freeformKinds.has(raw.kind)) freeformError();
  const primitive: Primitive = {
    id: freeformID(raw.id),
    kind: raw.kind,
    x: freeformNumber(raw.x, -freeformLimits.extent, freeformLimits.extent),
    y: freeformNumber(raw.y, -freeformLimits.extent, freeformLimits.extent),
    width: freeformNumber(raw.width, 0, freeformLimits.extent),
    height: freeformNumber(raw.height, 0, freeformLimits.extent),
    path: freeformText(raw.path, freeformLimits.path),
    text: freeformText(raw.text, freeformLimits.text),
    fill: freeformColor(raw.fill),
    stroke: freeformColor(raw.stroke),
    strokeWidth: freeformNumber(raw.strokeWidth, 0, 16),
    opacity: freeformNumber(raw.opacity, 0, 1),
    fontSize: freeformNumber(raw.fontSize, 0, 96),
    fontFamily: ['sans', 'serif', 'mono'].includes(raw.fontFamily)
      ? raw.fontFamily
      : freeformError(),
    rotation: freeformNumber(raw.rotation, -360, 360),
    motion: freeformMotionKinds.includes(raw.motion) ? raw.motion : freeformError(),
  };
  if (['flow', 'draw'].includes(primitive.motion) && primitive.kind !== 'path')
    freeformError('Flow and draw motion need a path.');
  if (primitive.motion === 'draw' && (primitive.fill !== 'none' || primitive.stroke === 'none'))
    freeformError('Draw motion needs an unfilled, visible stroke.');
  if (primitive.kind === 'text' && primitive.motion !== 'none') primitive.motion = 'none';
  if (
    (primitive.kind !== 'path' && primitive.path) ||
    (primitive.kind !== 'text' && primitive.text)
  )
    freeformError('Unused vector content must be empty.');
  const point = freeformPointChecker(primitive, bounds);
  if (primitive.kind === 'path') primitive.path = freeformPath(primitive.path, primitive, bounds);
  else if (primitive.kind === 'rect') {
    if (!primitive.width || !primitive.height) freeformError();
    for (const [x, y] of [
      [0, 0],
      [primitive.width, 0],
      [0, primitive.height],
      [primitive.width, primitive.height],
    ])
      point(x, y);
  } else if (primitive.kind === 'ellipse') {
    if (!primitive.width || !primitive.height) freeformError();
    const a = (primitive.rotation * Math.PI) / 180;
    const rx = primitive.width / 2;
    const ry = primitive.height / 2;
    const dx = Math.hypot(rx * Math.cos(a), ry * Math.sin(a));
    const dy = Math.hypot(rx * Math.sin(a), ry * Math.cos(a));
    freeformCheckPoint(primitive.x - dx, primitive.y - dy, bounds);
    freeformCheckPoint(primitive.x + dx, primitive.y + dy, bounds);
  } else {
    if (!primitive.text.trim() || primitive.fontSize < 12)
      freeformError('Text needs actual content and a readable font size.');
    const lines = freeformTextLines(primitive.text, primitive.width, primitive.fontSize);
    const textWidth =
      primitive.width || Math.max(...lines.map((line) => line.length)) * primitive.fontSize * 0.6;
    if (lines.length > 24) freeformError('A text primitive has too many lines.');
    for (const [x, y] of [
      [0, -primitive.fontSize],
      [textWidth, -primitive.fontSize],
      [0, (lines.length - 1) * primitive.fontSize * 1.25],
      [textWidth, (lines.length - 1) * primitive.fontSize * 1.25],
    ])
      point(x, y);
  }
  return primitive;
}
export function validateFreeformDrawing(raw: Drawing): Drawing {
  if (!raw || !Array.isArray(raw.primitives) || raw.primitives.length > freeformLimits.primitives)
    freeformError();
  const drawing: Drawing = {
    id: freeformID(raw.id),
    label: freeformText(raw.label, 80, true),
    description: freeformText(raw.description, 800),
    x: freeformNumber(raw.x, 0, freeformLimits.extent),
    y: freeformNumber(raw.y, 0, freeformLimits.extent),
    width: freeformNumber(raw.width, 40, freeformLimits.extent),
    height: freeformNumber(raw.height, 40, freeformLimits.extent),
    primitives: [],
  };
  if (
    drawing.x + drawing.width > freeformLimits.extent ||
    drawing.y + drawing.height > freeformLimits.extent
  )
    freeformError('A drawing exceeds the canvas bounds.');
  const ids = new Set();
  drawing.primitives = raw.primitives.map((value) => {
    const primitive = validateFreeformPrimitive(value, drawing);
    if (ids.has(primitive.id)) freeformError('A vector ID was duplicated.');
    ids.add(primitive.id);
    return primitive;
  });
  if (raw.parts !== undefined) {
    const parts = validateComponentParts(raw.parts, drawing.primitives, drawing);
    if (parts.length) drawing.parts = parts;
  }
  return drawing;
}
export function validateFreeformScene(
  raw: Pick<FreeformScene, 'title' | 'type' | 'drawings'>,
): FreeformScene {
  if (
    !raw ||
    raw.type !== 'freeform' ||
    !Array.isArray(raw.drawings) ||
    raw.drawings.length > freeformLimits.scopes
  )
    freeformError();
  const ids = new Set();
  const drawings = raw.drawings.map((value) => {
    const drawing = validateFreeformDrawing(value);
    if (ids.has(drawing.id)) freeformError('A drawing ID was duplicated.');
    ids.add(drawing.id);
    return drawing;
  });
  if (
    drawings.reduce((total, drawing) => total + drawing.primitives.length, 0) >
      freeformLimits.total ||
    drawings.reduce(
      (total, drawing) => total + drawing.primitives.reduce((sum, p) => sum + p.path.length, 0),
      0,
    ) > 150000
  )
    freeformError('The freeform scene exceeded its vector budget.');
  return {
    title: freeformText(raw.title ?? '', 120),
    type: 'freeform',
    drawings,
    nodes: drawings.map((d) => ({
      id: d.id,
      label: d.label,
      detail: d.description,
      kind: 'note',
      group: '',
      icon: 'none',
      tone: 'neutral',
      emphasis: 'normal',
      state: 'normal',
      value: '',
    })),
    groups: [],
    edges: [],
    behaviors: [],
    illustrations: [],
  };
}
function freeformBase(previous: Scene) {
  return previous?.type === 'freeform'
    ? validateFreeformScene(previous as FreeformScene)
    : validateFreeformScene({
        title: '',
        type: 'freeform',
        drawings: [],
      });
}
function freeformIDs(values: unknown, max: number) {
  if (!Array.isArray(values) || values.length > max) freeformError();
  const seen = new Set();
  return values.map((value) => {
    const id = freeformID(value);
    if (seen.has(id)) freeformError();
    seen.add(id);
    return id;
  });
}
export function applyFreeformDecision(raw: FreeformPatch, previous: Scene): SceneDecision {
  if (!raw || !['update', 'focus', 'hold'].includes(raw.action))
    freeformError('The model returned an invalid freeform update.');
  const before = freeformBase(previous);
  const focus = freeformIDs(raw.focus_ids || [], 16).filter((id) =>
    before.drawings.some((d) => d.id === id),
  );
  if (raw.action === 'hold')
    return {
      action: 'hold',
      changedIds: [],
    };
  if (raw.action === 'focus')
    return focus.length
      ? {
          action: 'focus',
          focusIds: focus.slice(0, 3),
          changedIds: [],
        }
      : {
          action: 'hold',
          changedIds: [],
        };
  if (!Array.isArray(raw.drawings) || raw.drawings.length > freeformLimits.scopes) freeformError();
  const removed = freeformIDs(raw.remove_ids || [], 16);
  const drawingIDs = new Set();
  const next = new Map(before.drawings.map((d) => [d.id, d]));
  const changedIds = [];
  for (const id of removed) if (next.delete(id)) changedIds.push(id);
  for (const value of raw.drawings) {
    const drawing = validateFreeformDrawing(value);
    if (drawingIDs.has(drawing.id) || removed.includes(drawing.id))
      freeformError('A drawing cannot be changed twice in one update.');
    drawingIDs.add(drawing.id);
    if (JSON.stringify(next.get(drawing.id)) !== JSON.stringify(drawing))
      changedIds.push(drawing.id);
    next.set(drawing.id, drawing);
  }
  const scene = validateFreeformScene({
    title: freeformText(raw.title ?? before.title, 120) || before.title,
    type: 'freeform',
    drawings: [...next.values()],
  });
  const ids = new Set(scene.drawings.map((d) => d.id));
  const focusIds = freeformIDs(raw.focus_ids || [], 16)
    .filter((id) => ids.has(id))
    .slice(0, 3);
  if (!changedIds.length && scene.title === before.title)
    return focusIds.length
      ? {
          action: 'focus',
          focusIds,
          changedIds: [],
        }
      : {
          action: 'hold',
          changedIds: [],
        };
  return {
    action: 'update',
    scene,
    focusIds: focusIds.length ? focusIds : changedIds.filter((id) => ids.has(id)).slice(-3),
    changedIds,
  };
}

// Locate a real object property, skipping quoted values and nested objects.
// This supports previews of completed primitives while their parent scope and
// the response itself are still open. Never evaluate incomplete JSON.
function freeformStringEnd(text: string, start: number) {
  let escaped = false;
  for (let i = start + 1; i < text.length; i++) {
    if (escaped) escaped = false;
    else if (text[i] === '\\') escaped = true;
    else if (text[i] === '"') return i + 1;
  }
  return -1;
}
function freeformProperty(text: string, key: string) {
  const stack: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const end = freeformStringEnd(text, i);
      if (end < 0) return null;
      if (stack.length === 1 && stack[0] === '{') {
        let value;
        try {
          value = JSON.parse(text.slice(i, end));
        } catch {
          return null;
        }
        let at = end;
        while (/\s/.test(text[at] || 'x')) at++;
        if (value === key && text[at] === ':') {
          at++;
          while (/\s/.test(text[at] || 'x')) at++;
          return {
            keyStart: i,
            valueStart: at,
          };
        }
      }
      i = end - 1;
    } else if (c === '{' || c === '[') stack.push(c);
    else if (c === '}' || c === ']') stack.pop();
  }
  return null;
}
function freeformScalar(text: string, key: string) {
  const property = freeformProperty(text, key);
  if (!property || text[property.valueStart] !== '"') return null;
  const end = freeformStringEnd(text, property.valueStart);
  if (end < 0) return null;
  try {
    return JSON.parse(text.slice(property.valueStart, end));
  } catch {
    return null;
  }
}
function freeformArrayObjects<Result>(
  text: string,
  arrayStart: number,
): { complete: Result[]; open: string | null } {
  if (text[arrayStart] !== '[')
    return {
      complete: [],
      open: null,
    };
  const complete: Result[] = [];
  let depth = 0;
  let start: number | null = null;
  for (let i = arrayStart + 1; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const end = freeformStringEnd(text, i);
      if (end < 0) break;
      i = end - 1;
      continue;
    }
    if (c === '{') {
      if (!depth) start = i;
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0 && start !== null) {
        try {
          complete.push(JSON.parse(text.slice(start, i + 1)));
        } catch {
          return {
            complete,
            open: null,
          };
        }
        start = null;
      }
    } else if (c === ']' && !depth)
      return {
        complete,
        open: null,
      };
  }
  return {
    complete,
    open: start === null ? null : text.slice(start),
  };
}
export function partialFreeformDecision(
  text: string,
  previous: Scene,
  resolveDrawing: (raw: Drawing) => Drawing = validateFreeformDrawing,
): SceneDecision | null {
  if (
    typeof text !== 'string' ||
    text.length > 500000 ||
    freeformScalar(text, 'action') !== 'update'
  )
    return null;
  const property = freeformProperty(text, 'drawings');
  if (!property || text[property.valueStart] !== '[') return null;
  const slices = freeformArrayObjects<Drawing>(text, property.valueStart);
  const drawings: Drawing[] = [];
  for (const raw of slices.complete) {
    try {
      drawings.push(resolveDrawing(raw));
    } catch {
      /* A later complete response reports malformed references. */
    }
  }
  if (slices.open) {
    const primitives = freeformProperty(slices.open, 'primitives');
    if (primitives && slices.open[primitives.valueStart] === '[') {
      const complete = freeformArrayObjects<Primitive>(slices.open, primitives.valueStart).complete;
      if (complete.length) {
        try {
          const metadata = JSON.parse(
            slices.open.slice(0, primitives.keyStart) + '"primitives":[]}',
          );
          const old = previous?.drawings?.find((d) => d.id === metadata.id);
          // Geometry can stream before prose metadata. The provisional label
          // belongs only to the non-visible scope title, never a text mark.
          if (!Object.prototype.hasOwnProperty.call(metadata, 'label'))
            metadata.label = old?.label ?? 'Drawing';
          if (!Object.prototype.hasOwnProperty.call(metadata, 'description'))
            metadata.description = old?.description ?? '';
          // Expand reference instances before merging IDs. Otherwise a raw
          // reference and its older expanded marks collide, dropping unrelated
          // words when the partial parser falls back to only the new marks.
          const resolved = resolveDrawing({ ...metadata, parts: [], primitives: complete });
          const merged = new Map((old?.primitives || []).map((p) => [p.id, p]));
          for (const primitive of resolved.primitives) merged.set(primitive.id, primitive);
          let drawing;
          try {
            drawing = validateFreeformDrawing({
              ...metadata,
              parts: [],
              primitives: [...merged.values()],
            });
          } catch {
            drawing = resolved;
          }
          drawings.push(drawing);
        } catch {
          /* Wait for complete validated scope metadata and primitives. */
        }
      }
    }
  }
  if (!drawings.some((d) => d.primitives?.length)) return null;
  try {
    const decision = applyFreeformDecision(
      {
        action: 'update',
        title: freeformScalar(text, 'title') ?? previous?.title ?? '',
        drawings,
        remove_ids: [],
        focus_ids: [],
      },
      previous,
    );
    return decision.action === 'update'
      ? {
          ...decision,
          partial: true,
        }
      : null;
  } catch {
    return null;
  }
}
export function applyRefinementDrawing(
  rawDrawing: Drawing,
  response: import('../shared/scene.ts').RefinementPatch,
): Drawing {
  const drawing = validateFreeformDrawing(rawDrawing);
  if (
    !response ||
    !['refine', 'done'].includes(response.action) ||
    response.scope_id !== drawing.id ||
    !Number.isInteger(response.base_version) ||
    response.base_version < 0 ||
    response.base_version > 1e9 ||
    !Array.isArray(response.primitives) ||
    response.primitives.length > freeformLimits.primitives
  )
    freeformError('The background refinement has an invalid scope.');
  const removed = freeformIDs(response.remove_ids, freeformLimits.primitives);
  if (response.action === 'done') {
    if (response.primitives.length || removed.length)
      freeformError('A completed refinement cannot contain edits.');
    return drawing;
  }
  const current = new Map(drawing.primitives.map((p) => [p.id, p]));
  const upserts = new Set();
  for (const id of removed) {
    if (current.get(id)?.kind === 'text')
      freeformError('Background cursors cannot remove factual text.');
    current.delete(id);
  }
  for (const value of response.primitives) {
    const primitive = validateFreeformPrimitive(value, drawing);
    const original = drawing.primitives.find((p) => p.id === primitive.id);
    if (upserts.has(primitive.id) || removed.includes(primitive.id))
      freeformError('A primitive cannot be changed twice in one refinement.');
    upserts.add(primitive.id);
    if (
      original?.kind === 'text' &&
      (primitive.kind !== 'text' || primitive.text !== original.text)
    )
      freeformError('Background cursors must preserve factual text verbatim.');
    if (
      original?.kind === 'text' &&
      (primitive.fill !== original.fill ||
        primitive.rotation !== original.rotation ||
        primitive.stroke !== original.stroke ||
        primitive.strokeWidth !== original.strokeWidth ||
        primitive.opacity < original.opacity ||
        primitive.fontSize < Math.min(original.fontSize, 16))
    )
      freeformError('Background cursors cannot hide factual text or make it unreadable.');
    if (primitive.kind === 'text' && original?.kind !== 'text')
      freeformError('Background cursors cannot introduce new factual text.');
    current.set(primitive.id, primitive);
  }
  return validateFreeformDrawing({
    ...drawing,
    // A repair can replace illustrative primitive IDs. Parts with missing
    // members cannot be safely extracted, so keep only intact groups.
    ...(drawing.parts
      ? { parts: drawing.parts.filter((part) => part.primitive_ids.every((id) => current.has(id))) }
      : {}),
    primitives: [...current.values()],
  });
}
export function freeformPositions(value: FreeformScene): Layout {
  const scene = validateFreeformScene(value);
  const points = new Map(
    scene.drawings.map((d) => [
      d.id,
      {
        x: d.x + d.width / 2,
        y: d.y + d.height / 2,
      },
    ]),
  );
  return {
    points,
    width: Math.max(1300, ...scene.drawings.map((d) => d.x + d.width + freeformLimits.margin)),
    height: Math.max(800, ...scene.drawings.map((d) => d.y + d.height + freeformLimits.margin)),
    regions: [],
    decorations: [],
  };
}

export function renderFreeformDrawing(value: Drawing) {
  const drawing = validateFreeformDrawing(value);
  const group = freeformElement('g', {
    class: 'concept-content',
    'data-freeform-drawing': drawing.id,
  });
  group.append(
    freeformElement(
      'title',
      {},
      drawing.label + (drawing.description ? ': ' + drawing.description : ''),
    ),
  );
  const content = freeformElement('g', {
    transform: `translate(${-drawing.width / 2} ${-drawing.height / 2})`,
  });
  group.append(content);
  // Factual labels stay above later illustrative detail. A background cursor
  // cannot cover preserved words by appending an opaque filled shape.
  const ordered = [
    ...drawing.primitives.filter((p) => p.kind !== 'text'),
    ...drawing.primitives.filter((p) => p.kind === 'text'),
  ];
  for (const p of ordered) {
    const attrs = {
      'data-freeform-primitive': p.id,
      'data-freeform-motion': p.motion,
      fill: p.fill,
      stroke: p.stroke,
      'stroke-width': p.strokeWidth,
      opacity: p.opacity,
    };
    const family = (
      {
        sans: 'DM Sans, sans-serif',
        serif: 'Instrument Serif, Georgia, serif',
        mono: 'IBM Plex Mono, monospace',
      } as Record<string, string>
    )[p.fontFamily];
    let primitive!: SVGElement;
    if (p.kind === 'rect')
      primitive = freeformElement('rect', {
        ...attrs,
        x: p.x,
        y: p.y,
        width: p.width,
        height: p.height,
      });
    if (p.kind === 'ellipse')
      primitive = freeformElement('ellipse', {
        ...attrs,
        cx: p.x,
        cy: p.y,
        rx: p.width / 2,
        ry: p.height / 2,
      });
    if (p.kind === 'path')
      primitive = freeformElement('path', {
        ...attrs,
        d: p.path,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        transform: `translate(${p.x} ${p.y}) rotate(${p.rotation})`,
      });
    if (p.kind === 'text') {
      primitive = freeformElement('g', {
        'data-freeform-primitive': p.id,
        'data-freeform-motion': p.motion,
        opacity: p.opacity,
      });
      freeformTextLines(p.text, p.width, p.fontSize).forEach((line, i) =>
        primitive.append(
          freeformElement(
            'text',
            {
              x: p.x,
              y: p.y + i * p.fontSize * 1.25,
              fill: p.fill,
              stroke: p.stroke,
              'stroke-width': p.strokeWidth,
              'font-size': p.fontSize,
              'font-family': family,
            },
            line,
          ),
        ),
      );
    }
    if (p.kind !== 'path' && p.rotation)
      primitive.setAttribute('transform', `rotate(${p.rotation} ${p.x} ${p.y})`);
    content.append(primitive);
  }
  return group;
}
