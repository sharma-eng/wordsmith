import type { Bounds, Primitive, Size } from './scene.ts';

export interface ComponentPart extends Bounds {
  id: string;
  name: string;
  description: string;
  primitive_ids: string[];
}

export interface ComponentReference {
  id: string;
  kind: 'reuse';
  component_id: string;
  x: number;
  y: number;
}

export interface ReusableComponent extends Size {
  id: string;
  name: string;
  description: string;
  primitives: Primitive[];
  sourceScopeId: string;
  sourceVersion: number;
  sourcePartId?: string;
  fingerprint: string;
}

export interface ComponentManifest extends Size {
  id: string;
  name: string;
  description: string;
  primitive_count: number;
  facts: string[];
}

export const componentLimits = {
  parts: 8,
  templates: 32,
  bytes: 1024 * 1024,
  manifests: 8,
  primitives: 80,
  extent: 6000,
  name: 80,
  description: 800,
  manifestDescription: 400,
  facts: 8,
  factLength: 240,
} as const;

export function componentRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Error('Invalid reusable component data.');
  }
  return value as Record<string, unknown>;
}

export function componentIdentifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) {
    throw Error('A reusable component identifier is invalid.');
  }
  return value;
}

export function componentText(value: unknown, maximumLength: number, isRequired = false): string {
  if (
    typeof value !== 'string' ||
    value.length > maximumLength ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value) ||
    (isRequired && !value.trim())
  ) {
    throw Error('Reusable component text is invalid or too long.');
  }
  return value;
}

export function componentNumber(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw Error('Reusable component geometry is outside its limits.');
  }
  return Object.is(value, -0) ? 0 : value;
}

// This validator has no dependency on the renderer or the freeform validator.
// The caller validates each group's isolated vector geometry when remembering it.
export function validateComponentParts(
  value: unknown,
  primitives: Primitive[],
  bounds: Size,
): ComponentPart[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > componentLimits.parts) {
    throw Error('A drawing can identify at most eight reusable parts.');
  }
  const availableIds = new Set(primitives.map((primitive) => primitive.id));
  const partIds = new Set<string>();
  return value.map((item) => {
    const raw = componentRecord(item);
    const id = componentIdentifier(raw.id);
    if (partIds.has(id)) throw Error('Reusable part IDs must be unique.');
    partIds.add(id);
    const x = componentNumber(raw.x, 0, bounds.width);
    const y = componentNumber(raw.y, 0, bounds.height);
    const width = componentNumber(raw.width, 1, componentLimits.extent);
    const height = componentNumber(raw.height, 1, componentLimits.extent);
    if (x + width > bounds.width || y + height > bounds.height) {
      throw Error('A reusable part must fit inside its drawing.');
    }
    if (
      !Array.isArray(raw.primitive_ids) ||
      !raw.primitive_ids.length ||
      raw.primitive_ids.length > componentLimits.primitives
    ) {
      throw Error('A reusable part must identify its existing vector primitives.');
    }
    const primitiveIds = new Set<string>();
    const selected = raw.primitive_ids.map((primitiveId: unknown) => {
      const primitive = componentIdentifier(primitiveId);
      if (!availableIds.has(primitive) || primitiveIds.has(primitive)) {
        throw Error('A reusable part references a missing or repeated primitive.');
      }
      primitiveIds.add(primitive);
      return primitive;
    });
    return {
      id,
      name: componentText(raw.name, componentLimits.name, true),
      description: componentText(raw.description, componentLimits.description),
      x,
      y,
      width,
      height,
      primitive_ids: selected,
    };
  });
}

export function validateComponentManifests(value: unknown): ComponentManifest[] {
  if (!Array.isArray(value) || value.length > componentLimits.manifests) {
    throw Error('Too many reusable components were offered.');
  }
  const ids = new Set<string>();
  return value.map((item) => {
    const raw = componentRecord(item);
    const id = componentIdentifier(raw.id);
    if (ids.has(id)) throw Error('Offered reusable component IDs must be unique.');
    ids.add(id);
    const primitiveCount = componentNumber(raw.primitive_count, 1, componentLimits.primitives);
    if (!Number.isInteger(primitiveCount)) {
      throw Error('A reusable component has an invalid primitive count.');
    }
    if (!Array.isArray(raw.facts) || raw.facts.length > componentLimits.facts) {
      throw Error('A reusable component has too many factual constraints.');
    }
    return {
      id,
      name: componentText(raw.name, componentLimits.name, true),
      description: componentText(raw.description, componentLimits.manifestDescription),
      width: componentNumber(raw.width, 1, componentLimits.extent),
      height: componentNumber(raw.height, 1, componentLimits.extent),
      primitive_count: primitiveCount,
      facts: raw.facts.map((fact: unknown) =>
        componentText(fact, componentLimits.factLength, true),
      ),
    };
  });
}
