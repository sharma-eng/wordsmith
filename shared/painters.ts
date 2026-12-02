import type { Drawing, JsonValue, RefinementPatch } from './scene.ts';

export type PainterId = 'main' | 'refine-1' | 'refine-2';
export const painterNames: Record<PainterId, string> = {
  main: 'DaVinci',
  'refine-1': 'DaVinci minion 1',
  'refine-2': 'DaVinci minion 2',
};
export type Timer = ReturnType<typeof globalThis.setTimeout>;

export interface PainterActivity {
  id: PainterId | null;
  state: string;
  scopeId?: string;
  label?: string;
  baseVersion?: number;
  pass?: number;
  elapsedMs?: number;
  leaseId?: number;
  reason?: string;
  retry?: boolean;
  partial?: boolean;
  stage?: string;
}

export interface RefinementTask {
  scope: Drawing;
  scope_id: string;
  base_version: number;
  transcript: string;
  context: {
    title: string;
    scope_label: string;
    scope_description: string;
    neighboring_scopes: { id: string; label: string; description: string }[];
    visual_findings?: JsonValue;
  };
  feedback: JsonValue;
  signal: AbortSignal;
  pass: number;
  workerId: PainterId;
  onStage(stage: string): boolean | void;
  onPartial(response: RefinementPatch): boolean | void;
}

export interface RefinementSnapshot {
  paused: boolean;
  cancelled: boolean;
  mainBusy: boolean;
  active: number;
  scopes: {
    id: string;
    baseVersion: number;
    attempts: number;
    spentMs: number;
    finished: boolean;
    workerId: PainterId | null;
  }[];
}

export interface RefinementCommit {
  scope_id: string;
  base_version: number;
  response: RefinementPatch;
  partial: boolean;
  workerId: PainterId;
  leaseId: number;
}

export interface MainCommitOptions {
  transcript?: string;
  changedIds?: string[];
  mainBusy?: boolean;
}

export interface RefinementOptions {
  run(task: RefinementTask): RefinementPatch | Promise<RefinementPatch>;
  apply(commit: RefinementCommit): Drawing | boolean | void;
  onActivity?(activity: PainterActivity): void;
  onError?(error: unknown, activity: PainterActivity): void;
  onAccepted?(drawing: Drawing, sourceVersion: number): void;
  clock?(): number;
  timers?: {
    setTimeout?(handler: () => void, milliseconds: number): Timer;
    clearTimeout?(timer: Timer | null): void;
  };
  concurrency?: number;
  maxPasses?: number;
  maxMs?: number;
  deadlineMs?: number;
  reviewedOnly?: boolean;
}
