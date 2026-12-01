import type { freeformPrimitiveSchema } from '../client/freeform.ts';
import type { ComponentManifest } from './components.ts';
import { validateComponentManifests } from './components.ts';

export function createComponentDecisionSchema(
  manifests: ComponentManifest[],
  primitiveSchema: typeof freeformPrimitiveSchema,
) {
  const components = validateComponentManifests(manifests);
  const reusablePrimitiveSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      id: { type: 'string' },
      kind: { type: 'string', enum: ['reuse'] },
      component_id: { type: 'string', enum: components.map((component) => component.id) },
      x: { type: 'number' },
      y: { type: 'number' },
    },
    required: ['id', 'kind', 'component_id', 'x', 'y'],
  };
  const partSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      description: { type: 'string' },
      x: { type: 'number' },
      y: { type: 'number' },
      width: { type: 'number' },
      height: { type: 'number' },
      primitive_ids: { type: 'array', maxItems: 80, items: { type: 'string' } },
    },
    required: ['id', 'name', 'description', 'x', 'y', 'width', 'height', 'primitive_ids'],
  };
  const drawingSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      id: { type: 'string' },
      x: { type: 'number' },
      y: { type: 'number' },
      width: { type: 'number' },
      height: { type: 'number' },
      primitives: {
        type: 'array',
        maxItems: 80,
        items: components.length
          ? { anyOf: [primitiveSchema, reusablePrimitiveSchema] }
          : primitiveSchema,
      },
      label: { type: 'string' },
      description: { type: 'string' },
      parts: { type: 'array', maxItems: 8, items: partSchema },
    },
    required: ['id', 'x', 'y', 'width', 'height', 'primitives', 'label', 'description', 'parts'],
  };
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['update', 'focus', 'hold'] },
      title: { type: 'string' },
      drawings: { type: 'array', maxItems: 16, items: drawingSchema },
      remove_ids: { type: 'array', maxItems: 16, items: { type: 'string' } },
      focus_ids: { type: 'array', maxItems: 16, items: { type: 'string' } },
    },
    required: ['action', 'title', 'drawings', 'remove_ids', 'focus_ids'],
  };
}
