export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Bounds extends Point, Size {}

export interface SceneNode {
  id: string;
  label: string;
  kind: string;
  detail: string;
  group?: string;
  icon?: string;
  tone?: string;
  emphasis?: string;
  state?: string;
  value?: string;
}

export interface RichNode extends SceneNode {
  group: string;
  icon: string;
  tone: string;
  emphasis: string;
  state: string;
  value: string;
}

export interface SceneEdge {
  from: string;
  to: string;
  label: string;
}

export interface SceneGroup {
  id: string;
  label: string;
}

export interface Behavior {
  id: string;
  kind: string;
  sources: string[];
  targets: string[];
  via: string;
  state: string;
  quantity: number | null;
  label: string;
}

export interface AlgorithmStep {
  label: string;
  values: string[];
  active_indices: number[];
  pointer: number | null;
}

export interface Illustration {
  id: string;
  kind: string;
  node_ids: string[];
  label: string;
  state: string;
  variant: string;
  steps: AlgorithmStep[];
}

export interface Primitive extends Bounds {
  id: string;
  kind: string;
  path: string;
  text: string;
  fill: string;
  stroke: string;
  strokeWidth: number;
  opacity: number;
  fontSize: number;
  fontFamily: string;
  rotation: number;
  motion: string;
}

export interface Drawing extends Bounds {
  id: string;
  label: string;
  description: string;
  primitives: Primitive[];
  parts?: import('./components.ts').ComponentPart[];
}

export interface Scene {
  title: string;
  type: string;
  nodes: SceneNode[];
  edges: SceneEdge[];
  groups?: SceneGroup[];
  behaviors?: Behavior[];
  illustrations?: Illustration[];
  drawings?: Drawing[];
}

export interface RichScene extends Scene {
  nodes: RichNode[];
  groups: SceneGroup[];
}

export interface BehaviorScene extends RichScene {
  behaviors: Behavior[];
}

export interface ExplanationScene extends BehaviorScene {
  illustrations: Illustration[];
}

export interface FreeformScene extends ExplanationScene {
  drawings: Drawing[];
}

export interface Layout extends Size {
  points: Map<string, Point>;
  regions?: Region[];
  decorations?: Decoration[];
}

export interface Region extends Bounds {
  id: string;
  label?: string;
  ordinal?: number;
  x2?: number;
  y2?: number;
}

export interface Decoration extends Point {
  id: string;
  kind: string;
  width?: number;
  height?: number;
  label?: string;
  ordinal?: number;
  x2?: number;
  y2?: number;
}

export interface RenderOptions {
  partial?: boolean;
  focusIds?: string[];
  changedIds?: string[];
  remember?: boolean;
}

export type SceneDecision =
  | { action: 'update'; scene: Scene; focusIds: string[]; changedIds?: string[]; partial?: boolean }
  | { action: 'focus'; focusIds: string[]; scene?: never; changedIds?: string[] }
  | { action: 'hold'; scene?: never; focusIds?: never; changedIds?: string[] };

export interface FreeformPatch {
  action: string;
  title: string;
  drawings: Drawing[];
  remove_ids: string[];
  focus_ids: string[];
}

export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

export interface QualityImage extends Size {
  data_url: string;
}

export interface VisualReview {
  verdict: string;
  needs_more: boolean;
  summary: string;
  findings: Record<string, string[]>;
}

export interface DrawingReview extends VisualReview {
  scope_id: string;
  base_version: number;
  changed: boolean;
  accepted: boolean;
}

export interface RefinementPatch {
  action: string;
  scope_id: string;
  base_version: number;
  primitives?: Primitive[];
  remove_ids?: string[];
  stop_after_accept?: boolean;
  visual_review?: VisualReview;
  feedback?: JsonValue;
}
