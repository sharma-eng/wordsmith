import type {
  Drawing,
  QualityImage,
  VisualReview,
  DrawingReview,
  RefinementPatch,
} from '../shared/scene.ts';
import type { RefinementTask } from '../shared/painters.ts';
interface VisualRefinementOptions {
  capture(scope: Drawing, options: { signal: AbortSignal }): Promise<QualityImage>;
  repair(task: RefinementTask & { current_image: QualityImage }): Promise<RefinementPatch>;
  review(
    task: RefinementTask & {
      candidate_scope: Drawing;
      current_image: QualityImage;
      candidate_image: QualityImage;
      changed: boolean;
    },
  ): Promise<VisualReview>;
  onReview?(assessment: DrawingReview): void;
}
import { applyRefinementDrawing, validateFreeformDrawing } from './freeform.ts';
export const visualFindingKinds = [
  'alignment',
  'recognizability',
  'quantities',
  'relationships',
  'legibility',
];
export const visualReviewSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    verdict: {
      type: 'string',
      enum: ['accept', 'repair', 'reject'],
    },
    needs_more: {
      type: 'boolean',
    },
    summary: {
      type: 'string',
    },
    findings: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(
        visualFindingKinds.map((kind) => [
          kind,
          {
            type: 'array',
            items: {
              type: 'string',
            },
          },
        ]),
      ),
      required: visualFindingKinds,
    },
  },
  required: ['verdict', 'needs_more', 'summary', 'findings'],
};
function imageNumber(bytes: Uint8Array, at: number) {
  return (
    (bytes[at] * 0x1000000 + (bytes[at + 1] << 16) + (bytes[at + 2] << 8) + bytes[at + 3]) >>> 0
  );
}
export function validateQualityImage(value: QualityImage): QualityImage {
  if (
    !value ||
    typeof value.data_url !== 'string' ||
    !value.data_url.startsWith('data:image/png;base64,') ||
    value.data_url.length > 2800000
  )
    throw Error('Visual review requires a bounded local PNG image.');
  const encoded = value.data_url.slice(22);
  if (!encoded || encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
    throw Error('The visual review image encoding is invalid.');
  let decoded;
  try {
    decoded = atob(encoded);
  } catch {
    throw Error('The visual review image encoding is invalid.');
  }
  if (decoded.length > 2 * 1024 * 1024 || decoded.length < 57)
    throw Error('The visual review image exceeds its byte limits.');
  const bytes = Uint8Array.from(decoded, (c) => c.charCodeAt(0));
  if (
    ![137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n) ||
    imageNumber(bytes, 8) !== 13 ||
    String.fromCharCode(...bytes.slice(12, 16)) !== 'IHDR'
  )
    throw Error('Visual review accepts PNG pixels only.');
  const width = imageNumber(bytes, 16);
  const height = imageNumber(bytes, 20);
  if (
    !Number.isInteger(value.width) ||
    !Number.isInteger(value.height) ||
    value.width !== width ||
    value.height !== height ||
    width < 32 ||
    height < 32 ||
    width > 1536 ||
    height > 1536 ||
    width * height > 1536 * 1536
  )
    throw Error('The visual review image dimensions are invalid.');
  let offset = 8;
  let imageData = false;
  let ended = false;
  while (offset + 12 <= bytes.length) {
    const size = imageNumber(bytes, offset);
    if (size > bytes.length - offset - 12) throw Error('The visual review PNG is incomplete.');
    const type = String.fromCharCode(...bytes.slice(offset + 4, offset + 8));
    if (!/^[A-Za-z]{4}$/.test(type)) throw Error('The visual review PNG is invalid.');
    if (type === 'IDAT' && size) imageData = true;
    offset += size + 12;
    if (type === 'IEND') {
      ended = size === 0 && offset === bytes.length;
      break;
    }
  }
  if (!imageData || !ended) throw Error('The visual review PNG is incomplete.');
  return {
    data_url: value.data_url,
    width,
    height,
  };
}
export function validateVisualReview(value: VisualReview): VisualReview {
  if (
    !value ||
    !['accept', 'repair', 'reject'].includes(value.verdict) ||
    typeof value.needs_more !== 'boolean' ||
    typeof value.summary !== 'string' ||
    !value.findings
  )
    throw Error('The visual critic returned an invalid verdict.');
  const findings: Record<string, string[]> = {};
  for (const kind of visualFindingKinds) {
    if (
      !Array.isArray(value.findings[kind]) ||
      value.findings[kind].length > 8 ||
      value.findings[kind].some((s) => typeof s !== 'string' || s.length > 600)
    )
      throw Error('The visual critic returned invalid findings.');
    findings[kind] = value.findings[kind].map((s) => s.replace(/[\u0000-\u001f]/g, ' '));
  }
  return {
    verdict: value.verdict,
    needs_more: value.needs_more,
    summary: value.summary.replace(/[\u0000-\u001f]/g, ' ').slice(0, 1000),
    findings,
  };
}
export function validateQualityCandidate(
  rawScope: Drawing,
  rawCandidate: Drawing,
  baseVersion: number,
) {
  const scope = validateFreeformDrawing(rawScope);
  const candidate = validateFreeformDrawing(rawCandidate);
  for (const key of ['id', 'label', 'description', 'x', 'y', 'width', 'height'] as const)
    if (candidate[key] !== scope[key])
      throw Error('Visual candidates must preserve their drawing scope and facts.');
  const ids = new Set(candidate.primitives.map((p) => p.id));
  return applyRefinementDrawing(scope, {
    action: 'refine',
    scope_id: scope.id,
    base_version: baseVersion,
    primitives: candidate.primitives,
    remove_ids: scope.primitives.filter((p) => !ids.has(p.id)).map((p) => p.id),
  });
}
function throwIfCancelled(signal: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Visual review cancelled.', 'AbortError');
}

// Candidates remain offscreen until a second model has inspected their actual
// pixels against the current rendering and immutable semantic facts.
export async function runVisualRefinement(
  task: RefinementTask,
  { capture, repair, review, onReview = () => {} }: VisualRefinementOptions,
): Promise<RefinementPatch> {
  const { scope, scope_id, base_version, signal, onStage = () => {} } = task;
  throwIfCancelled(signal);
  onStage('capturing');
  const current_image = validateQualityImage(
    await capture(scope, {
      signal,
    }),
  );
  throwIfCancelled(signal);
  onStage('repairing');
  const candidatePatch = await repair({
    ...task,
    current_image,
  });
  throwIfCancelled(signal);
  if (
    !candidatePatch ||
    candidatePatch.scope_id !== scope_id ||
    candidatePatch.base_version !== base_version
  )
    throw Error('The repair model returned a different drawing version.');
  const candidate = applyRefinementDrawing(scope, candidatePatch);
  const changed = JSON.stringify(candidate) !== JSON.stringify(scope);
  onStage('capturing');
  const candidate_image = changed
    ? validateQualityImage(
        await capture(candidate, {
          signal,
        }),
      )
    : current_image;
  throwIfCancelled(signal);
  onStage('reviewing');
  const assessment = validateVisualReview(
    await review({
      ...task,
      scope,
      candidate_scope: candidate,
      current_image,
      candidate_image,
      changed,
    }),
  );
  throwIfCancelled(signal);
  onReview({
    scope_id,
    base_version,
    ...assessment,
    changed,
    accepted: assessment.verdict === 'accept' && (changed || !assessment.needs_more),
  });
  throwIfCancelled(signal);
  if (assessment.verdict === 'accept' && changed)
    return {
      ...candidatePatch,
      stop_after_accept: !assessment.needs_more,
      visual_review: assessment,
    };
  if (assessment.verdict === 'accept' && !assessment.needs_more)
    return {
      action: 'done',
      scope_id,
      base_version,
      primitives: [],
      remove_ids: [],
      visual_review: assessment,
    };
  return {
    action: 'retry',
    scope_id,
    base_version,
    feedback: {
      summary: assessment.summary,
      verdict: assessment.verdict,
      findings: assessment.findings,
    },
    visual_review: assessment,
  };
}
