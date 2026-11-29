import { sceneSchema } from '../client/scene.mjs';
import {
  visualDecisionSchema,
  richDecisionSchema,
  behaviorDecisionSchema,
  explanationDecisionSchema,
} from '../client/understanding.mjs';
import { freeformDecisionSchema, freeformRefinementSchema } from '../client/freeform.mjs';
import { visualReviewSchema } from '../client/visual-quality.mjs';
import { freeformMainInstructions, freeformRefinementInstructions } from './freeform-prompts.mjs';
import {
  qualitySketchInstructions,
  qualityRepairInstructions,
  qualityReviewInstructions,
} from './quality-prompts.mjs';
import {
  baseSceneInstructions,
  semanticInstructions,
  richGenerationInstructions,
  behaviorInstructions,
  explanationInstructions,
} from './catalog-prompts.mjs';
export function getGenerationSettings(requestMode) {
  return {
    maximumOutputTokens: getOutputTokenLimit(requestMode),
    modelInstructions: getModelInstructions(requestMode),
    responseFormatName: getResponseFormatName(requestMode),
    responseSchema: getResponseSchema(requestMode),
  };
}
function getOutputTokenLimit(mode) {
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
function getModelInstructions(mode) {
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
function getResponseFormatName(mode) {
  if (mode.isReviewRequest) return 'scoped_pixel_review';
  if (mode.isRefinementRequest) return 'scoped_visual_refinement';
  if (mode.isSemanticRequest) return 'live_visual_decision';
  return 'live_visual_scene';
}
function getResponseSchema(mode) {
  if (mode.isReviewRequest) return visualReviewSchema;
  if (mode.isRefinementRequest) return freeformRefinementSchema;
  if (mode.isFreeformRequest) return freeformDecisionSchema;
  if (mode.isExplanationRequest) return explanationDecisionSchema;
  if (mode.isBehaviorRequest) return behaviorDecisionSchema;
  if (mode.isRichSceneRequest) return richDecisionSchema;
  if (mode.isSemanticRequest) return visualDecisionSchema;
  return sceneSchema;
}
