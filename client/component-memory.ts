import type { Drawing } from '../shared/scene.ts';
import type { ComponentManifest, ReusableComponent } from '../shared/components.ts';
import {
  componentIdentifier,
  componentLimits,
  componentRecord,
  validateComponentParts,
} from '../shared/components.ts';
import { validateFreeformDrawing } from './freeform.ts';
import {
  componentManifest,
  copyReusableComponent,
  createComponentFingerprint,
  freezeReusableComponent,
  isolateComponentPart,
  validateReusableComponent,
} from './component-reuse.ts';

interface StoredComponent {
  id: string;
  component: ReusableComponent;
  savedAt: number;
}

function componentWords(value: string): Set<string> {
  const ignored = new Set([
    'a',
    'an',
    'and',
    'as',
    'at',
    'be',
    'by',
    'for',
    'from',
    'in',
    'is',
    'it',
    'of',
    'on',
    'or',
    'our',
    'the',
    'to',
    'with',
    'we',
    'you',
    'draw',
    'drawing',
    'sketch',
    'add',
  ]);
  const words =
    value
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) || [];
  return new Set(
    words
      .filter((word) => !ignored.has(word))
      .map((word) => (word.length > 4 && word.endsWith('s') ? word.slice(0, -1) : word)),
  );
}

function componentBytes(components: Iterable<StoredComponent>): number {
  return new TextEncoder().encode(JSON.stringify([...components])).byteLength;
}

function readClearEpoch(value: unknown): number {
  if (value === undefined) return 0;
  const metadata = componentRecord(value);
  if (
    typeof metadata.epoch !== 'number' ||
    !Number.isSafeInteger(metadata.epoch) ||
    metadata.epoch < 0
  ) {
    throw Error('Stored component memory has an invalid clear epoch.');
  }
  return metadata.epoch;
}

export class ComponentMemory {
  readonly ready: Promise<void>;
  private readonly onChange: () => void;
  private readonly components = new Map<string, StoredComponent>();
  private readonly promotionTokens = new Map<string, number>();
  private readonly sourceVersions = new Map<string, number>();
  private readonly invalidatedScopes = new Set<string>();
  private database: IDBDatabase | null = null;
  private persistence: Promise<void> = Promise.resolve();
  private generation = 0;
  private sequence = 0;
  private isDisposed = false;
  private storageClearEpoch = 0;
  private channel: BroadcastChannel | null = null;

  constructor(onChange: () => void = () => {}) {
    this.onChange = onChange;
    try {
      if (typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function') {
        this.channel = new window.BroadcastChannel('wordsmith-component-memory');
        this.channel.onmessage = (event: MessageEvent<unknown>) => {
          try {
            const message = componentRecord(event.data);
            if (message.kind === 'clear') this.acceptExternalClear(readClearEpoch(message));
          } catch {
            // Unrecognized local messages are not component instructions.
          }
        };
      }
    } catch {
      // The transactional storage epoch also handles missed channel messages.
      this.channel = null;
    }
    this.ready = this.initialize();
  }

  get count(): number {
    return this.components.size;
  }

  get clearEpoch(): number {
    return this.storageClearEpoch;
  }

  private acceptExternalClear(epoch: number): void {
    if (this.isDisposed || epoch <= this.storageClearEpoch) return;
    this.storageClearEpoch = epoch;
    this.generation++;
    this.components.clear();
    this.promotionTokens.clear();
    this.sourceVersions.clear();
    this.invalidatedScopes.clear();
    this.notify();
  }

  private notify(): void {
    if (this.isDisposed) return;
    try {
      this.onChange();
    } catch {
      // Memory updates must never interrupt live drawing or painter ownership.
    }
  }

  private async initialize(): Promise<void> {
    const generation = this.generation;
    try {
      if (!globalThis.indexedDB) return;
      this.database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('wordsmith-components', 2);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains('components'))
            request.result.createObjectStore('components', { keyPath: 'id' });
          if (!request.result.objectStoreNames.contains('metadata'))
            request.result.createObjectStore('metadata', { keyPath: 'id' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(Error('Component memory is unavailable in another tab.'));
      });
      if (this.isDisposed) {
        this.database.close();
        return;
      }
      const stored = await new Promise<{ records: unknown[]; epoch: number }>((resolve, reject) => {
        const transaction = this.database!.transaction(['components', 'metadata'], 'readonly');
        const request = transaction.objectStore('components').getAll(undefined, 128);
        const metadata = transaction.objectStore('metadata').get('clear_epoch');
        transaction.oncomplete = () => {
          try {
            resolve({
              records: request.result as unknown[],
              epoch: readClearEpoch(metadata.result),
            });
          } catch (error) {
            reject(error);
          }
        };
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
      if (this.isDisposed || generation !== this.generation) return;
      const previousClearEpoch = this.storageClearEpoch;
      this.storageClearEpoch = stored.epoch;
      const loaded: StoredComponent[] = [];
      for (const value of stored.records) {
        if (this.isDisposed || generation !== this.generation) return;
        try {
          const raw = componentRecord(value);
          const component = validateReusableComponent(raw.component);
          componentManifest(component);
          if (raw.id !== component.id || this.invalidatedScopes.has(component.sourceScopeId))
            continue;
          const fingerprint = await createComponentFingerprint(component);
          if (fingerprint !== component.fingerprint) continue;
          const savedAt =
            typeof raw.savedAt === 'number' && Number.isFinite(raw.savedAt) ? raw.savedAt : 0;
          loaded.push({ id: component.id, component: freezeReusableComponent(component), savedAt });
        } catch {
          // Browser data can be stale or edited. Only bounded validated vectors
          // with a matching content fingerprint are eligible for reuse.
        }
      }
      if (this.isDisposed || generation !== this.generation) return;
      loaded.sort((a, b) => a.savedAt - b.savedAt);
      for (const stored of loaded) {
        if (!this.invalidatedScopes.has(stored.component.sourceScopeId))
          this.components.set(stored.id, stored);
      }
      this.enforceLimits();
      if (this.components.size || previousClearEpoch !== this.storageClearEpoch) this.notify();
      void this.persist();
    } catch {
      this.database = null;
      // Private browsing, quota limits and denied storage fall back to memory.
    }
  }

  private enforceLimits(): void {
    while (
      this.components.size > componentLimits.templates ||
      componentBytes(this.components.values()) > componentLimits.bytes
    ) {
      const oldest = this.components.keys().next().value;
      if (oldest === undefined) return;
      this.components.delete(oldest);
    }
  }

  private persist(shouldClear = false): Promise<void> {
    const next = this.persistence.then(async () => {
      await this.ready;
      if (this.isDisposed) return;
      if (!this.database) {
        if (shouldClear) {
          this.storageClearEpoch++;
          this.notify();
          this.channel?.postMessage({ kind: 'clear', epoch: this.storageClearEpoch });
        }
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const transaction = this.database!.transaction(['components', 'metadata'], 'readwrite');
        const store = transaction.objectStore('components');
        const metadata = transaction.objectStore('metadata');
        const request = metadata.get('clear_epoch');
        let committedEpoch: number | undefined;
        request.onsuccess = () => {
          try {
            const epoch = readClearEpoch(request.result);
            if (shouldClear) {
              committedEpoch = epoch + 1;
              metadata.put({ id: 'clear_epoch', epoch: committedEpoch });
            } else if (epoch !== this.storageClearEpoch) {
              // The clear marker and entries are checked in one transaction.
              // A suspended tab cannot restore its pre-clear local snapshot.
              this.acceptExternalClear(epoch);
              return;
            }
            store.clear();
            for (const stored of this.components.values()) store.put(stored);
          } catch (error) {
            transaction.abort();
            reject(error);
          }
        };
        transaction.oncomplete = () => {
          if (committedEpoch !== undefined) this.storageClearEpoch = committedEpoch;
          resolve();
        };
        transaction.onerror = transaction.onabort = () => reject(transaction.error);
      });
      if (shouldClear) {
        this.notify();
        this.channel?.postMessage({ kind: 'clear', epoch: this.storageClearEpoch });
      }
    });
    this.persistence = next.catch(() => {});
    return shouldClear ? next : this.persistence;
  }

  async rememberReviewed(drawing: Drawing, sourceVersion: number): Promise<void> {
    if (this.isDisposed) return;
    if (!Number.isInteger(sourceVersion) || sourceVersion < 1 || sourceVersion > 1000000000) {
      throw Error('A reviewed component needs a valid source revision.');
    }
    const source = validateFreeformDrawing(drawing);
    const parts = validateComponentParts(drawing.parts, source.primitives, source);
    const previousVersion = this.sourceVersions.get(source.id) || 0;
    if (sourceVersion < previousVersion) return;
    this.sourceVersions.set(source.id, sourceVersion);
    const token = (this.promotionTokens.get(source.id) || 0) + 1;
    this.promotionTokens.set(source.id, token);
    const generation = this.generation;
    const isCurrent = () =>
      !this.isDisposed &&
      generation === this.generation &&
      this.promotionTokens.get(source.id) === token;
    await this.ready;
    if (!isCurrent()) return;

    const extracted: Omit<ReusableComponent, 'id' | 'fingerprint'>[] = [];
    for (const part of parts) {
      try {
        extracted.push({
          name: part.name,
          description: part.description,
          width: part.width,
          height: part.height,
          primitives: isolateComponentPart(source, part),
          sourceScopeId: source.id,
          sourceVersion,
          sourcePartId: part.id,
        });
      } catch {
        // A repair can move a shape outside an old part boundary. Skip that
        // advisory group; the reviewed parent remains a valid reusable drawing.
      }
    }
    if (source.primitives.length) {
      extracted.push({
        name: source.label,
        description: source.description,
        width: source.width,
        height: source.height,
        primitives: source.primitives,
        sourceScopeId: source.id,
        sourceVersion,
      });
    }
    const promoted: ReusableComponent[] = [];
    for (const component of extracted) {
      const fingerprint = await createComponentFingerprint(component);
      if (!isCurrent()) return;
      const candidate = freezeReusableComponent({
        id: `component_${fingerprint}`,
        ...component,
        fingerprint,
      });
      try {
        componentManifest(candidate);
        promoted.push(candidate);
      } catch {
        // Never offer a component with hidden or truncated factual labels or
        // colors. Its smaller, independently described parts may still fit.
      }
    }
    if (!isCurrent()) return;
    const previousIds = [...this.components.keys()].join('|');
    for (const [id, stored] of this.components) {
      if (stored.component.sourceScopeId === source.id) this.components.delete(id);
    }
    for (const component of promoted) {
      const stored = { id: component.id, component, savedAt: Date.now() + this.sequence++ / 1000 };
      this.components.set(component.id, stored);
    }
    this.enforceLimits();
    if ([...this.components.keys()].join('|') !== previousIds) this.notify();
    await this.persist();
  }

  invalidateScope(id: string): void {
    if (this.isDisposed) return;
    componentIdentifier(id);
    this.promotionTokens.set(id, (this.promotionTokens.get(id) || 0) + 1);
    this.sourceVersions.delete(id);
    this.invalidatedScopes.add(id);
    let hasChanges = false;
    for (const [componentId, stored] of this.components) {
      if (stored.component.sourceScopeId === id) {
        this.components.delete(componentId);
        hasChanges = true;
      }
    }
    if (hasChanges) this.notify();
    void this.persist();
  }

  candidates(transcript: string, limit = 5): ComponentManifest[] {
    if (this.isDisposed || !transcript.trim()) return [];
    const maximum = Number.isFinite(limit)
      ? Math.min(componentLimits.manifests, Math.max(0, Math.floor(limit)))
      : 5;
    const words = componentWords(transcript.slice(-6000));
    const isExplicitReuse = /\b(?:again|another|copy|duplicate|repeat|reuse|same)\b/i.test(
      transcript.slice(-1000),
    );
    const candidates = [...this.components.values()].map((stored) => {
      const names = componentWords(stored.component.name);
      const details = componentWords(stored.component.description);
      let score = isExplicitReuse ? 1 : 0;
      for (const word of words) {
        if (names.has(word)) score += 4;
        if (details.has(word)) score += 1;
      }
      return { stored, score };
    });
    return candidates
      .filter((candidate) => candidate.score > 0)
      .sort((a, b) => b.score - a.score || b.stored.savedAt - a.stored.savedAt)
      .slice(0, maximum)
      .map(({ stored }) => componentManifest(stored.component));
  }

  snapshot(ids?: string[]): ReadonlyMap<string, ReusableComponent> {
    const selected = ids ? new Set(ids) : null;
    const templates = new Map<string, ReusableComponent>();
    for (const [id, stored] of this.components) {
      if (selected && !selected.has(id)) continue;
      templates.set(id, freezeReusableComponent(copyReusableComponent(stored.component)));
    }
    return templates;
  }

  async clear(): Promise<void> {
    if (this.isDisposed) return;
    this.generation++;
    this.promotionTokens.clear();
    this.sourceVersions.clear();
    this.invalidatedScopes.clear();
    this.components.clear();
    this.notify();
    await this.persist(true);
  }

  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.channel?.close();
    this.channel = null;
    this.generation++;
    this.components.clear();
    this.promotionTokens.clear();
    void this.persistence.then(() => this.database?.close());
  }
}
