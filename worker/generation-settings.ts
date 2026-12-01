interface RequestMode {
  isComponentRequest?: boolean;
  componentManifests?: import('../shared/components.ts').ComponentManifest[];
  isPixelQualityRequest?: boolean;
  isReviewRequest?: boolean;
  isRefinementRequest?: boolean;
  isFreeformRequest?: boolean;
  isExplanationRequest?: boolean;
  isBehaviorRequest?: boolean;
  isRichSceneRequest?: boolean;
  isSemanticRequest?: boolean;
}
import { sceneSchema } from '../client/scene.ts';
import {
  visualDecisionSchema,
  richDecisionSchema,
  behaviorDecisionSchema,
  explanationDecisionSchema,
} from '../client/understanding.ts';
import {
  freeformDecisionSchema,
  freeformRefinementSchema,
  freeformPrimitiveSchema,
} from '../client/freeform.ts';
import { freeformMotionKinds } from '../client/freeform-motion.ts';
import { createComponentDecisionSchema } from '../shared/component-schema.ts';
import { visualReviewSchema } from '../client/visual-quality.ts';
import { freeformMainInstructions, freeformRefinementInstructions } from './freeform-prompts.ts';
import {
  qualitySketchInstructions,
  qualityRepairInstructions,
  qualityReviewInstructions,
} from './quality-prompts.ts';
import {
  baseSceneInstructions,
  semanticInstructions,
  richGenerationInstructions,
  behaviorInstructions,
  explanationInstructions,
} from './catalog-prompts.ts';
export function getGenerationSettings(requestMode: RequestMode) {
  return {
    maximumOutputTokens: getOutputTokenLimit(requestMode),
    modelInstructions:
      getModelInstructions(requestMode) +
      (requestMode.isComponentRequest && !requestMode.isReviewRequest
        ? dynamicDrawingInstructions
        : ''),
    responseFormatName: getResponseFormatName(requestMode),
    responseSchema: getResponseSchema(requestMode),
  };
}
const animatedPrimitiveSchema = {
  ...freeformPrimitiveSchema,
  properties: {
    ...freeformPrimitiveSchema.properties,
    motion: { type: 'string', enum: freeformMotionKinds },
  },
};
const dynamicDrawingInstructions = `
PURPOSEFUL LIVE MOTION
Use motion only when it explains what the speaker means: flow for a visible path carrying traffic, water, energy or information; draw for an unfilled stroked path being traced; reveal for a new illustrative detail; grow for a shape appearing or developing. pulse and float remain available, but most marks should be none. flow/draw require path geometry. draw requires fill:none and a visible stroke. Text must use none and stay readable. Stable primitive IDs let existing objects move and resize smoothly; preserve those IDs on revisions. These effects are illustrative: do not invent measured rates, counts, motion directions or factual changes. The static geometry must explain the picture without motion. Prefer at most three continuously animated marks per scope and avoid decorative motion everywhere.
REVIEWED VISUAL MEMORY
Only use the offered reusable_components when their exact shape, factual text, colors and counts fit the current brief. References are entries in drawing.primitives: {id: fresh instance namespace, kind: reuse, component_id: offered ID, x: local translation, y: local translation}. They expand immediately to immutable vector geometry at its original size. Do not guess IDs or assume you can scale, recolor or change labels. If it is not an exact fit, draw fresh geometry; this remains a freeform canvas. Keep existing IDs for unchanged reference instances. Include an empty parts array when there are no independently reusable subcomponents. For isolated semantic parts (an icon, object or other useful subassembly), parts supplies id, name, description, x, y, width, height and primitive_ids of its member vectors. Part coordinates are within the drawing; literal parts list literal primitive IDs; a part containing a reuse reference lists that reference instance id and the client expands its members. Supply at most eight nonempty parts; do not label arbitrary fragments as reusable.\n`;
function getOutputTokenLimit(mode: RequestMode) {
  if (mode.isPixelQualityRequest) {
    if (mode.isReviewRequest) return 8000;
    if (mode.isRefinementRequest) return 16000;
    return 12000;
  }
  if (mode.isRefinementRequest) return 2600;
  if (mode.isFreeformRequest) return 3400;
  if (mode.isExplanationRequest) return 6000;
  if (mode.isRichSceneRequest) return 4200;
  if (mode.isSemanticRequest) return 3000;
  return 2400;
}
function getModelInstructions(mode: RequestMode) {
  if (mode.isPixelQualityRequest) {
    if (mode.isReviewRequest) return qualityReviewInstructions;
    if (mode.isRefinementRequest) return qualityRepairInstructions;
    return qualitySketchInstructions;
  }
  if (mode.isRefinementRequest) return freeformRefinementInstructions;
  if (mode.isFreeformRequest) return freeformMainInstructions;
  if (mode.isExplanationRequest) {
    return richGenerationInstructions + behaviorInstructions + explanationInstructions;
  }
  if (mode.isBehaviorRequest) return richGenerationInstructions + behaviorInstructions;
  if (mode.isRichSceneRequest) return richGenerationInstructions;
  if (mode.isSemanticRequest) return baseSceneInstructions + semanticInstructions;
  return baseSceneInstructions;
}
function getResponseFormatName(mode: RequestMode) {
  if (mode.isReviewRequest) return 'scoped_pixel_review';
  if (mode.isRefinementRequest) return 'scoped_visual_refinement';
  if (mode.isSemanticRequest) return 'live_visual_decision';
  return 'live_visual_scene';
}
function getResponseSchema(mode: RequestMode) {
  if (mode.isReviewRequest) return visualReviewSchema;
  if (mode.isComponentRequest && mode.isRefinementRequest)
    return {
      ...freeformRefinementSchema,
      properties: {
        ...freeformRefinementSchema.properties,
        primitives: {
          ...freeformRefinementSchema.properties.primitives,
          items: animatedPrimitiveSchema,
        },
      },
    };
  if (mode.isComponentRequest && mode.isFreeformRequest)
    return createComponentDecisionSchema(mode.componentManifests || [], animatedPrimitiveSchema);
  if (mode.isRefinementRequest) return freeformRefinementSchema;
  if (mode.isFreeformRequest) return freeformDecisionSchema;
  if (mode.isExplanationRequest) return explanationDecisionSchema;
  if (mode.isBehaviorRequest) return behaviorDecisionSchema;
  if (mode.isRichSceneRequest) return richDecisionSchema;
  if (mode.isSemanticRequest) return visualDecisionSchema;
  return sceneSchema;
}
