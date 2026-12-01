import type { Drawing, Primitive, Size } from '../shared/scene.ts';
import type {
  ComponentManifest,
  ComponentPart,
  ComponentReference,
  ReusableComponent,
} from '../shared/components.ts';
import {
  componentIdentifier,
  componentLimits,
  componentNumber,
  componentRecord,
  componentText,
  validateComponentParts,
} from '../shared/components.ts';
import { validateFreeformDrawing, validateFreeformPrimitive } from './freeform.ts';

export function validateReusableComponent(value: unknown): ReusableComponent {
  const raw = componentRecord(value);
  const width = componentNumber(raw.width, 1, componentLimits.extent);
  const height = componentNumber(raw.height, 1, componentLimits.extent);
  const sourceVersion = componentNumber(raw.sourceVersion, 1, 1000000000);
  if (!Number.isInteger(sourceVersion)) {
    throw Error('A reusable component has an invalid source revision.');
  }
  if (typeof raw.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(raw.fingerprint)) {
    throw Error('A reusable component has an invalid fingerprint.');
  }
  if (
    !Array.isArray(raw.primitives) ||
    !raw.primitives.length ||
    raw.primitives.length > componentLimits.primitives
  ) {
    throw Error('A reusable component exceeded its vector budget.');
  }
  const primitiveIds = new Set<string>();
  let pathBytes = 0;
  const primitives = raw.primitives.map((value: unknown) => {
    const primitive = validateFreeformPrimitive(value as Primitive, { width, height });
    if (primitiveIds.has(primitive.id)) {
      throw Error('A reusable component repeats a vector ID.');
    }
    primitiveIds.add(primitive.id);
    pathBytes += primitive.path.length;
    return primitive;
  });
  if (pathBytes > 150000) throw Error('A reusable component exceeded its path budget.');
  return {
    id: componentIdentifier(raw.id),
    name: componentText(raw.name, componentLimits.name, true),
    description: componentText(raw.description, componentLimits.description),
    width,
    height,
    primitives,
    sourceScopeId: componentIdentifier(raw.sourceScopeId),
    sourceVersion,
    ...(raw.sourcePartId === undefined
      ? {}
      : { sourcePartId: componentIdentifier(raw.sourcePartId) }),
    fingerprint: raw.fingerprint,
  };
}

export async function createComponentFingerprint(
  component: Omit<ReusableComponent, 'id' | 'fingerprint'>,
): Promise<string> {
  const value = JSON.stringify({
    name: component.name,
    description: component.description,
    width: component.width,
    height: component.height,
    primitives: component.primitives,
    sourceScopeId: component.sourceScopeId,
    sourceVersion: component.sourceVersion,
    sourcePartId: component.sourcePartId || '',
  });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function copyReusableComponent(component: ReusableComponent): ReusableComponent {
  return {
    ...component,
    primitives: component.primitives.map((primitive) => ({ ...primitive })),
  };
}

export function freezeReusableComponent(component: ReusableComponent): ReusableComponent {
  for (const primitive of component.primitives) Object.freeze(primitive);
  Object.freeze(component.primitives);
  return Object.freeze(component);
}

export function componentManifest(component: ReusableComponent): ComponentManifest {
  const colors = [
    ...new Set(component.primitives.flatMap((primitive) => [primitive.fill, primitive.stroke])),
  ];
  const texts = [
    ...new Set(
      component.primitives
        .filter((primitive) => primitive.kind === 'text')
        .map((primitive) => primitive.text),
    ),
  ];
  const facts = [
    `Exact vector geometry: ${component.primitives.length} primitives. Quantities cannot change.`,
  ];
  const briefPrefix = 'Semantic brief: ';
  let remainingBrief = component.description;
  while (remainingBrief) {
    let length = componentLimits.factLength - briefPrefix.length;
    const last = remainingBrief.charCodeAt(length - 1);
    const next = remainingBrief.charCodeAt(length);
    if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) length--;
    facts.push(briefPrefix + remainingBrief.slice(0, length));
    remainingBrief = remainingBrief.slice(length);
  }
  let colorFact = 'Original colors: ';
  for (const color of colors) {
    const next = colorFact + (colorFact.endsWith(': ') ? '' : ', ') + color;
    if (next.length > componentLimits.factLength) {
      facts.push(colorFact);
      colorFact = 'Original colors: ' + color;
    } else {
      colorFact = next;
    }
  }
  facts.push(colorFact);
  facts.push(...texts.map((text) => `Exact text: ${text}`));
  if (
    facts.length > componentLimits.facts ||
    facts.some((fact) => fact.length > componentLimits.factLength)
  ) {
    throw Error('The component’s exact factual constraints do not fit the offered manifest.');
  }
  return {
    id: component.id,
    name: component.name,
    description: component.description.slice(0, componentLimits.manifestDescription),
    width: component.width,
    height: component.height,
    primitive_count: component.primitives.length,
    facts,
  };
}

export function isolateComponentPart(drawing: Drawing, part: ComponentPart): Primitive[] {
  const selectedIds = new Set(part.primitive_ids);
  const primitives = drawing.primitives
    .filter((primitive) => selectedIds.has(primitive.id))
    .map((primitive) => ({ ...primitive, x: primitive.x - part.x, y: primitive.y - part.y }));
  if (primitives.length !== selectedIds.size) {
    throw Error('A reusable part references missing vector geometry.');
  }
  // Paths retain their command coordinates. Changing their translation exactly
  // once preserves curves, relative commands, arc flags and attached parts.
  return primitives.map((primitive) => validateFreeformPrimitive(primitive, part));
}

function componentPrimitiveId(reference: ComponentReference, sourceId: string): string {
  const source = `${reference.id}|${reference.component_id}|${sourceId}`;
  let hash = 14695981039346656037n;
  for (const character of source) {
    hash ^= BigInt(character.charCodeAt(0));
    hash = BigInt.asUintN(64, hash * 1099511628211n);
  }
  return `reuse_${reference.id.slice(0, 36)}_${hash.toString(16).padStart(16, '0')}`;
}

function readComponentReference(value: Record<string, unknown>): ComponentReference {
  const allowed = new Set(['id', 'kind', 'component_id', 'x', 'y']);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw Error(
      'Reusable components only support translation. Geometry, text and color overrides are not allowed.',
    );
  }
  return {
    id: componentIdentifier(value.id),
    kind: 'reuse',
    component_id: componentIdentifier(value.component_id),
    x: componentNumber(value.x, -componentLimits.extent, componentLimits.extent),
    y: componentNumber(value.y, -componentLimits.extent, componentLimits.extent),
  };
}

function resolveParts(
  value: unknown,
  referencePrimitives: ReadonlyMap<string, string[]>,
  primitives: Primitive[],
  bounds: Size,
): ComponentPart[] {
  if (!Array.isArray(value)) return validateComponentParts(value, primitives, bounds);
  const parts = value.map((item) => {
    const part = componentRecord(item);
    if (!Array.isArray(part.primitive_ids)) {
      throw Error('A reusable part must identify its vector primitives.');
    }
    const primitiveIds = part.primitive_ids.flatMap((value: unknown) => {
      const id = componentIdentifier(value);
      return referencePrimitives.get(id) || [id];
    });
    return { ...part, primitive_ids: primitiveIds };
  });
  return validateComponentParts(parts, primitives, bounds);
}

export function resolveDrawingComponents(
  value: unknown,
  frozenTemplates: ReadonlyMap<string, ReusableComponent>,
): Drawing {
  const raw = componentRecord(value);
  const bounds = {
    width: componentNumber(raw.width, 40, componentLimits.extent),
    height: componentNumber(raw.height, 40, componentLimits.extent),
  };
  if (!Array.isArray(raw.primitives) || raw.primitives.length > componentLimits.primitives) {
    throw Error('A drawing exceeded its reusable vector budget.');
  }
  const rawIds = new Set<string>();
  const referencePrimitives = new Map<string, string[]>();
  const expanded: Primitive[] = [];
  for (const value of raw.primitives) {
    const primitive = componentRecord(value);
    const id = componentIdentifier(primitive.id);
    if (rawIds.has(id)) throw Error('A drawing repeats a primitive or component instance ID.');
    rawIds.add(id);
    if (primitive.kind !== 'reuse') {
      if ('component_id' in primitive) throw Error('A component reference must have kind=reuse.');
      expanded.push(validateFreeformPrimitive(primitive as unknown as Primitive, bounds));
      continue;
    }
    const reference = readComponentReference(primitive);
    const offered = frozenTemplates.get(reference.component_id);
    if (!offered) throw Error('The requested reusable component is missing or was not offered.');
    const component = validateReusableComponent(offered);
    if (component.id !== reference.component_id) {
      throw Error('The requested reusable component does not match its immutable revision.');
    }
    if (
      reference.x < -64 ||
      reference.y < -64 ||
      reference.x + component.width > bounds.width + 64 ||
      reference.y + component.height > bounds.height + 64
    ) {
      throw Error('The reusable component does not fit its drawing. Scaling is not supported.');
    }
    if (expanded.length + component.primitives.length > componentLimits.primitives) {
      throw Error('Reusing these components exceeds the drawing vector budget.');
    }
    const instance = component.primitives.map((source) =>
      validateFreeformPrimitive(
        {
          ...source,
          id: componentPrimitiveId(reference, source.id),
          x: source.x + reference.x,
          y: source.y + reference.y,
        },
        bounds,
      ),
    );
    referencePrimitives.set(
      reference.id,
      instance.map((primitive) => primitive.id),
    );
    expanded.push(...instance);
  }
  if (
    expanded.length > componentLimits.primitives ||
    expanded.reduce((size, primitive) => size + primitive.path.length, 0) > 150000
  ) {
    throw Error('A resolved drawing exceeded its vector budget.');
  }
  const parts =
    raw.parts === undefined
      ? undefined
      : resolveParts(raw.parts, referencePrimitives, expanded, bounds);
  return validateFreeformDrawing({
    ...raw,
    primitives: expanded,
    ...(parts === undefined ? {} : { parts }),
  } as unknown as Drawing);
}
