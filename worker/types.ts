export interface DatabaseStatement {
  bind(...values: unknown[]): DatabaseStatement;
  run(): Promise<unknown>;
  first<Result = Record<string, unknown>>(): Promise<Result | null>;
  all<Result = Record<string, unknown>>(): Promise<{ results: Result[] }>;
}

export interface Database {
  prepare(sql: string): DatabaseStatement;
}

export interface Environment {
  DB?: Database;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  CANVAS_OWNER_EMAIL?: string;
  CANVAS_COOKIE_SECRET?: string;
  CANVAS_CONNECTION_ORIGIN?: string;
  CANVAS_MAIN_MODEL?: string;
  CANVAS_REFINE_MODEL?: string;
  CANVAS_REVIEW_MODEL?: string;
  CANVAS_MAIN_EFFORT?: string;
  CANVAS_QUALITY_EFFORT?: string;
}

export interface ExecutionContext {
  waitUntil(task: Promise<unknown>): void;
}

export interface StaticAsset {
  type: string;
  content?: string;
  base64?: string;
}

export interface ModelConnection {
  key: string;
  model: string;
}

export interface SavedConnectionState {
  available: boolean;
  initialized: boolean;
  connection: ModelConnection | null;
}
