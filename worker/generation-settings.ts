interface RequestMode {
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
import { freeformDecisionSchema, freeformRefinementSchema } from '../client/freeform.ts';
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
    modelInstructions: getModelInstructions(requestMode),
    responseFormatName: getResponseFormatName(requestMode),
    responseSchema: getResponseSchema(requestMode),
  };
}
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
  if (mode.isRefinementRequest) return freeformRefinementSchema;
  if (mode.isFreeformRequest) return freeformDecisionSchema;
  if (mode.isExplanationRequest) return explanationDecisionSchema;
  if (mode.isBehaviorRequest) return behaviorDecisionSchema;
  if (mode.isRichSceneRequest) return richDecisionSchema;
  if (mode.isSemanticRequest) return visualDecisionSchema;
  return sceneSchema;
}
