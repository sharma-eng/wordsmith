import type { RecordingDetails } from './ui/types.ts';
interface RecordingPart {
  id: string;
  kind: string;
  index: number;
  blob: Blob;
  at: number;
}
// Recordings stay on this browser. IndexedDB stores each encoded chunk rather
// than keeping an entire meeting in JavaScript memory. Nothing is uploaded.
export class RecordingStore {
  unsavedParts: Map<string, RecordingPart>;
  recordingsById: Map<string, RecordingDetails>;
  pendingWrites: Promise<void>;
  unsavedBytes;
  isPersistent;
  databasePromise: Promise<IDBDatabase | null> | undefined;

  constructor() {
    this.unsavedParts = new Map();
    this.recordingsById = new Map();
    this.pendingWrites = Promise.resolve();
    this.unsavedBytes = 0;
    this.isPersistent = true;
  }
  async openDatabase() {
    if (!this.databasePromise)
      this.databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
        if (!globalThis.indexedDB) return reject(Error('Local recording storage is unavailable.'));
        const request = indexedDB.open('spoken-canvas-recordings', 1);
        request.onupgradeneeded = () => {
          const database = request.result;
          database.createObjectStore('sessions', {
            keyPath: 'id',
          });
          database.createObjectStore('parts', {
            keyPath: ['id', 'kind', 'index'],
          });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () =>
          reject(Error('Close another Wordsmith tab to open recording storage.'));
      }).catch(() => {
        this.isPersistent = false;
        return null;
      });
    return this.databasePromise;
  }
  async runTransaction<Result>(
    storeNames: string[],
    mode: IDBTransactionMode,
    performOperation: (transaction: IDBTransaction) => Result | (() => Result),
  ): Promise<Result> {
    const database = await this.openDatabase();
    if (!database) throw Error('Local recording storage is unavailable.');
    return new Promise<Result>((resolve, reject) => {
      const transaction = database.transaction(storeNames, mode);
      let result: Result | (() => Result);
      try {
        result = performOperation(transaction);
      } catch (error) {
        transaction.abort();
        reject(error);
        return;
      }
      transaction.oncomplete = () =>
        resolve(typeof result === 'function' ? (result as () => Result)() : result);
      transaction.onabort = transaction.onerror = () =>
        reject(transaction.error || Error('Recording storage is full.'));
    });
  }
  async saveRecording(recordingDetails: RecordingDetails) {
    this.recordingsById.set(recordingDetails.id, recordingDetails);
    try {
      await this.runTransaction(['sessions'], 'readwrite', (transaction) =>
        transaction.objectStore('sessions').put({
          ...recordingDetails,
          counts: {
            ...recordingDetails.counts,
          },
        }),
      );
    } catch {
      this.isPersistent = false;
    }
  }
  async beginRecording(recordingDetails: RecordingDetails) {
    recordingDetails.counts = {};
    await this.saveRecording(recordingDetails);
    return recordingDetails;
  }
  appendRecordingPart(
    recordingDetails: RecordingDetails,
    partType: string,
    blob: Blob,
    recordedAtMilliseconds = 0,
  ) {
    const partIndex = recordingDetails.counts[partType] || 0;
    recordingDetails.counts[partType] = partIndex + 1;
    const part = {
      id: recordingDetails.id,
      kind: partType,
      index: partIndex,
      blob,
      at: recordedAtMilliseconds,
    };
    const job = this.pendingWrites.then(async () => {
      try {
        await this.runTransaction(['parts', 'sessions'], 'readwrite', (transaction) => {
          transaction.objectStore('parts').put(part);
          transaction.objectStore('sessions').put({
            ...recordingDetails,
            counts: {
              ...recordingDetails.counts,
            },
          });
        });
      } catch {
        this.isPersistent = false;
        this.unsavedParts.set(`${recordingDetails.id}:${partType}:${partIndex}`, part);
        this.unsavedBytes += blob.size;
        if (this.unsavedBytes > 192 * 1024 * 1024)
          throw Error('Local storage is full. Recording stopped so you can download it.');
      }
    });
    this.pendingWrites = job.catch(() => {});
    return job;
  }
  async listRecordings() {
    await this.pendingWrites;
    const recordingsById = new Map(this.recordingsById);
    try {
      const storedItems = await this.runTransaction<RecordingDetails[]>(
        ['sessions'],
        'readonly',
        (transaction) => {
          const request = transaction.objectStore('sessions').getAll();
          return () => request.result;
        },
      );
      for (const recordingDetails of storedItems)
        if (!recordingsById.has(recordingDetails.id))
          recordingsById.set(recordingDetails.id, recordingDetails);
    } catch {}
    return [...recordingsById.values()]
      .filter((recordingDetails) => recordingDetails.counts?.video)
      .sort((a, b) => b.created - a.created);
  }
  async readRecordingParts(recordingId: string, partType: string) {
    await this.pendingWrites;
    const partsByIndex = new Map<number, RecordingPart>();
    try {
      const storedItems = await this.runTransaction<RecordingPart[]>(
        ['parts'],
        'readonly',
        (transaction) => {
          const request = transaction
            .objectStore('parts')
            .getAll(
              IDBKeyRange.bound(
                [recordingId, partType, 0],
                [recordingId, partType, Number.MAX_SAFE_INTEGER],
              ),
            );
          return () => request.result;
        },
      );
      for (const recordingPart of storedItems) partsByIndex.set(recordingPart.index, recordingPart);
    } catch {}
    for (const recordingPart of this.unsavedParts.values())
      if (recordingPart.id === recordingId && recordingPart.kind === partType)
        partsByIndex.set(recordingPart.index, recordingPart);
    return [...partsByIndex.values()].sort((a, b) => a.index - b.index);
  }
  async getRecordingVideo(recordingDetails: RecordingDetails) {
    return new Blob(
      (await this.readRecordingParts(recordingDetails.id, 'video')).map(
        (recordingPart) => recordingPart.blob,
      ),
      {
        type: recordingDetails.mime,
      },
    );
  }
  async close() {
    await this.pendingWrites;
    const database = await this.databasePromise;
    database?.close();
  }
  async deleteRecording(recordingId: string) {
    await this.pendingWrites;
    await this.runTransaction(['sessions', 'parts'], 'readwrite', (transaction) => {
      transaction.objectStore('sessions').delete(recordingId);
      transaction
        .objectStore('parts')
        .delete(
          IDBKeyRange.bound([recordingId, '', 0], [recordingId, '\uffff', Number.MAX_SAFE_INTEGER]),
        );
    });
    this.recordingsById.delete(recordingId);
    for (const [partKey, recordingPart] of this.unsavedParts)
      if (recordingPart.id === recordingId) {
        this.unsavedBytes -= recordingPart.blob.size;
        this.unsavedParts.delete(partKey);
      }
  }
}
