import type { Scene, SceneDecision, FreeformPatch } from '../shared/scene.ts';
import { applyFreeformDecision, validateFreeformDrawing } from './freeform.ts';

// A main request can finish after an independent background patch. Treat its
// result as scoped edits, never as a replacement of that older full snapshot.
// Repeated identical scopes are no-ops even if their live geometry improved.
export function rebaseMainDecision(raw: FreeformPatch, baseline: Scene, current: Scene) {
  if (!raw || raw.action !== 'update') return applyFreeformDecision(raw, current);
  const previous = new Map((baseline?.drawings || []).map((d) => [d.id, d]));
  const drawings = (raw.drawings || [])
    .map(validateFreeformDrawing)
    .filter((d) => JSON.stringify(d) !== JSON.stringify(previous.get(d.id)));
  return applyFreeformDecision(
    {
      ...raw,
      title: raw.title === baseline?.title ? current?.title || raw.title : raw.title,
      drawings,
    },
    current,
  );
}
export function rebaseMainPreview(preview: SceneDecision, current: Scene) {
  if (!preview?.scene || preview.action !== 'update') return null;
  const changed = new Set(preview.changedIds || []);
  const decision = applyFreeformDecision(
    {
      action: 'update',
      title: preview.scene.title,
      drawings: (preview.scene.drawings || []).filter((d) => changed.has(d.id)),
      remove_ids: [],
      focus_ids: preview.focusIds || [],
    },
    current,
  );
  return decision.action === 'update' ? decision : null;
}
