import type * as Pixi from 'pixi.js';
import type { Drawing, Size } from '../shared/scene.ts';
export type CaptureRenderer = Pick<Pixi.Renderer, 'generateTexture' | 'extract' | 'type'> & {
  destroyed?: boolean;
  context?: { isLost?: boolean };
};
interface RasterizeOptions {
  drawing: Drawing;
  PIXI: typeof Pixi;
  renderer: CaptureRenderer;
  convert(element: SVGElement): Pixi.Container | null;
  signal?: AbortSignal;
  theme?: string;
}
import { validateFreeformDrawing, renderFreeformDrawing } from './freeform.ts';
import { canvasTheme, currentCanvasTheme } from './theme.ts';

// Captures contain only a newly rendered semantic scope. Never use the live
// canvas, stage, camera, DOM screenshot, microphone controls or credential UI.
export const qualityCaptureLimits = Object.freeze({
  margin: 80,
  resolution: 2,
  maxDimension: 1536,
  maxPixels: 1536 * 1536,
  maxPNGBytes: 2 * 1024 * 1024,
});
export class QualityCaptureError extends Error {
  name;
  code;

  constructor(message: string, code = 'CAPTURE_UNAVAILABLE') {
    super(message);
    this.name = 'QualityCaptureError';
    this.code = code;
  }
}
function qualityCaptureAbort() {
  const error = Object.assign(new Error('Scoped visual capture was cancelled.'), {
    code: 'CAPTURE_ABORTED',
  });
  error.name = 'AbortError';
  error.code = 'CAPTURE_ABORTED';
  return error;
}
function qualityCaptureCheckSignal(signal?: AbortSignal) {
  if (signal?.aborted) throw qualityCaptureAbort();
}
export function waitForQualityCapture<Result>(
  promise: Result | PromiseLike<Result>,
  signal?: AbortSignal,
): Promise<Result> {
  qualityCaptureCheckSignal(signal);
  if (!signal) return Promise.resolve(promise);
  return new Promise<Result>((resolve, reject) => {
    let finished = false;
    const finish = (callback: () => void) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', abort);
      callback();
    };
    const abort = () => finish(() => reject(qualityCaptureAbort()));
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(
      (value) => (signal.aborted ? abort() : finish(() => resolve(value))),
      (error) => finish(() => reject(error)),
    );
    if (signal.aborted) abort();
  });
}
export function qualityCaptureFrame(value: Drawing) {
  const drawing = validateFreeformDrawing(value);
  const margin = qualityCaptureLimits.margin;
  const logicalWidth = Math.ceil(drawing.width + margin * 2);
  const logicalHeight = Math.ceil(drawing.height + margin * 2);
  const resolution = Math.min(
    qualityCaptureLimits.resolution,
    qualityCaptureLimits.maxDimension / Math.max(logicalWidth, logicalHeight),
  );
  const width = Math.max(1, Math.round(logicalWidth * resolution));
  const height = Math.max(1, Math.round(logicalHeight * resolution));
  if (
    width > qualityCaptureLimits.maxDimension ||
    height > qualityCaptureLimits.maxDimension ||
    width * height > qualityCaptureLimits.maxPixels
  )
    throw new QualityCaptureError(
      'The scoped image exceeds its pixel budget.',
      'CAPTURE_TOO_LARGE',
    );
  return {
    drawing,
    x: -drawing.width / 2 - margin,
    y: -drawing.height / 2 - margin,
    logicalWidth,
    logicalHeight,
    resolution,
    width,
    height,
  };
}
async function qualityCaptureFonts(drawing: Drawing, signal?: AbortSignal) {
  const fonts = globalThis.document?.fonts;
  if (!fonts) return;
  if (fonts.ready) await waitForQualityCapture(fonts.ready, signal);
  if (typeof fonts.load === 'function') {
    const families: Record<string, string> = {
      sans: 'DM Sans',
      serif: 'Instrument Serif',
      mono: 'IBM Plex Mono',
    };
    const used = new Map();
    for (const primitive of drawing.primitives)
      if (primitive.kind === 'text') {
        const family = families[primitive.fontFamily];
        const old = used.get(family);
        used.set(family, {
          size: Math.max(old?.size || 0, primitive.fontSize),
          text: ((old?.text || '') + primitive.text).slice(0, 2048),
        });
      }
    await waitForQualityCapture(
      Promise.all(
        [...used].map(([family, sample]) =>
          fonts.load(`${sample.size}px "${family}"`, sample.text),
        ),
      ),
      signal,
    );
  }
  qualityCaptureCheckSignal(signal);
}
function qualityCapturePNG(dataURL: unknown, expected: Size) {
  const prefix = 'data:image/png;base64,';
  if (typeof dataURL !== 'string' || !dataURL.startsWith(prefix))
    throw new QualityCaptureError(
      'The renderer did not return a PNG image.',
      'CAPTURE_INVALID_IMAGE',
    );
  const encoded = dataURL.slice(prefix.length);
  const bytes =
    (encoded.length / 4) * 3 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
  if (!encoded.length || encoded.length % 4 || bytes > qualityCaptureLimits.maxPNGBytes)
    throw new QualityCaptureError('The scoped PNG exceeds its byte budget.', 'CAPTURE_TOO_LARGE');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || typeof globalThis.atob !== 'function')
    throw new QualityCaptureError(
      'The renderer returned an invalid PNG encoding.',
      'CAPTURE_INVALID_IMAGE',
    );
  let raw: string;
  try {
    raw = globalThis.atob(encoded);
  } catch {
    throw new QualityCaptureError(
      'The renderer returned an invalid PNG encoding.',
      'CAPTURE_INVALID_IMAGE',
    );
  }
  const byte = (at: number) => raw.charCodeAt(at);
  const integer = (at: number) =>
    byte(at) * 0x1000000 + byte(at + 1) * 0x10000 + byte(at + 2) * 0x100 + byte(at + 3);
  if (raw.length < 57 || [137, 80, 78, 71, 13, 10, 26, 10].some((value, at) => byte(at) !== value))
    throw new QualityCaptureError(
      'The renderer returned an invalid PNG signature.',
      'CAPTURE_INVALID_IMAGE',
    );
  let offset = 8;
  let chunks = 0;
  let header = false;
  let pixels = false;
  let end = false;
  while (offset + 12 <= raw.length && chunks++ < 4096) {
    const size = integer(offset);
    const kind = raw.slice(offset + 4, offset + 8);
    const next = offset + 12 + size;
    if (!Number.isSafeInteger(size) || next > raw.length || !/^[A-Za-z]{4}$/.test(kind))
      throw new QualityCaptureError(
        'The renderer returned an incomplete PNG.',
        'CAPTURE_INVALID_IMAGE',
      );
    if (!header) {
      if (
        kind !== 'IHDR' ||
        size !== 13 ||
        integer(offset + 8) !== expected.width ||
        integer(offset + 12) !== expected.height ||
        byte(offset + 16) !== 8 ||
        ![2, 6].includes(byte(offset + 17))
      )
        throw new QualityCaptureError(
          'The scoped PNG has unexpected dimensions or format.',
          'CAPTURE_INVALID_IMAGE',
        );
      header = true;
    } else if (kind === 'IHDR')
      throw new QualityCaptureError(
        'The renderer returned an invalid PNG header.',
        'CAPTURE_INVALID_IMAGE',
      );
    if (kind === 'IDAT') pixels = true;
    if (kind === 'IEND') {
      end = size === 0 && next === raw.length;
      break;
    }
    offset = next;
  }
  if (!header || !pixels || !end)
    throw new QualityCaptureError(
      'The renderer returned an incomplete PNG.',
      'CAPTURE_INVALID_IMAGE',
    );
  return dataURL;
}
function qualityCaptureTextResolution(root: Pixi.Container, PIXI: typeof Pixi, resolution: number) {
  if (typeof PIXI.Text === 'function' && root instanceof PIXI.Text)
    root.resolution = Math.max(1, resolution);
  for (const child of root.children || []) qualityCaptureTextResolution(child, PIXI, resolution);
}

// Pixi v8: generateTexture owns a RenderTexture, while extract.base64({target:
// texture,format:'png'}) does not destroy that texture. Both temporary native
// display objects and its GPU source are therefore disposed here in finally.
// Private Graphics contexts and TextStyles are owned, but their fill/font
// textures can be shared: Text.unload releases managed text references. Never
// force texture/source destruction on display-tree teardown.
export async function rasterizeDrawing({
  drawing: value,
  PIXI,
  renderer,
  convert,
  signal,
  theme = currentCanvasTheme(),
}: RasterizeOptions) {
  qualityCaptureCheckSignal(signal);
  if (
    !PIXI?.Container ||
    !PIXI?.Graphics ||
    !PIXI?.Rectangle ||
    typeof renderer?.generateTexture !== 'function' ||
    typeof renderer?.extract?.base64 !== 'function' ||
    typeof convert !== 'function' ||
    renderer.destroyed ||
    renderer.context?.isLost ||
    renderer.type === 4
  )
    throw new QualityCaptureError('Scoped GPU image capture is unavailable.');
  const frame = qualityCaptureFrame(value);
  const background = canvasTheme(theme).background;
  await qualityCaptureFonts(frame.drawing, signal);
  qualityCaptureCheckSignal(signal);
  let target: Pixi.Container | null = null;
  let texture: Pixi.Texture | null = null;
  try {
    target = new PIXI.Container();
    const paper = new PIXI.Graphics();
    target.addChild(paper);
    paper.rect(frame.x, frame.y, frame.logicalWidth, frame.logicalHeight).fill(background);
    const converted = convert(renderFreeformDrawing(frame.drawing));
    if (!converted || converted.parent)
      throw new QualityCaptureError('Scoped capture requires an independent offstage drawing.');
    target.addChild(converted);
    qualityCaptureTextResolution(converted, PIXI, frame.resolution);
    qualityCaptureCheckSignal(signal);
    texture = renderer.generateTexture({
      target,
      frame: new PIXI.Rectangle(frame.x, frame.y, frame.logicalWidth, frame.logicalHeight),
      resolution: frame.resolution,
      clearColor: background,
      antialias: true,
    });
    if (!texture || typeof texture.destroy !== 'function')
      throw new QualityCaptureError('The GPU renderer did not create a scoped texture.');
    qualityCaptureCheckSignal(signal);
    const data = await waitForQualityCapture(
      renderer.extract.base64({
        target: texture,
        format: 'png',
        quality: 1,
      }),
      signal,
    );
    qualityCaptureCheckSignal(signal);
    const data_url = qualityCapturePNG(data, frame);
    qualityCaptureCheckSignal(signal);
    return {
      data_url,
      width: frame.width,
      height: frame.height,
    };
  } finally {
    try {
      texture?.destroy(true);
    } finally {
      target?.destroy({
        children: true,
        context: true,
        style: true,
      });
    }
  }
}
