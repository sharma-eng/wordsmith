// Recordings stay on this browser. IndexedDB stores each encoded chunk rather
// than keeping an entire meeting in JavaScript memory. Nothing is uploaded.
export class RecordingStore {
  constructor() { this.memory = new Map(); this.metadata = new Map(); this.pending = Promise.resolve(); this.memoryBytes = 0; this.persistent = true; }
  async database() {
    if (!this.opening) this.opening = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) return reject(Error('Local recording storage is unavailable.'));
      const request = indexedDB.open('spoken-canvas-recordings', 1);
      request.onupgradeneeded = () => { const db = request.result; db.createObjectStore('sessions', { keyPath: 'id' }); db.createObjectStore('parts', { keyPath: ['id', 'kind', 'index'] }); };
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); request.onblocked = () => reject(Error('Close another Spoken tab to open recording storage.'));
    }).catch(() => { this.persistent = false; return null; });
    return this.opening;
  }
  async transaction(names, mode, work) {
    const db = await this.database(); if (!db) throw Error('Local recording storage is unavailable.');
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(names, mode); let result;
      try { result = work(transaction); } catch (error) { transaction.abort(); reject(error); return; }
      transaction.oncomplete = () => resolve(typeof result === 'function' ? result() : result); transaction.onabort = transaction.onerror = () => reject(transaction.error || Error('Recording storage is full.'));
    });
  }
  async save(meta) {
    this.metadata.set(meta.id, meta);
    try { await this.transaction(['sessions'], 'readwrite', t => t.objectStore('sessions').put({ ...meta, counts: { ...meta.counts } })); }
    catch { this.persistent = false; }
  }
  async begin(meta) { meta.counts = {}; await this.save(meta); return meta; }
  append(meta, kind, blob, at = 0) {
    const index = meta.counts[kind] || 0; meta.counts[kind] = index + 1;
    const part = { id: meta.id, kind, index, blob, at };
    const job = this.pending.then(async () => {
      try {
        await this.transaction(['parts', 'sessions'], 'readwrite', t => { t.objectStore('parts').put(part); t.objectStore('sessions').put({ ...meta, counts: { ...meta.counts } }); });
      } catch {
        this.persistent = false; this.memory.set(`${meta.id}:${kind}:${index}`, part); this.memoryBytes += blob.size;
        if (this.memoryBytes > 192 * 1024 * 1024) throw Error('Local storage is full. Recording stopped so you can download it.');
      }
    });
    this.pending = job.catch(() => {}); return job;
  }
  async list() {
    await this.pending;
    const all = new Map(this.metadata);
    try { const rows = await this.transaction(['sessions'], 'readonly', t => { const r = t.objectStore('sessions').getAll(); return () => r.result; }); for (const m of rows) if (!all.has(m.id)) all.set(m.id, m); } catch {}
    return [...all.values()].filter(m => m.counts?.video).sort((a, b) => b.created - a.created);
  }
  async parts(id, kind) {
    await this.pending; const parts = new Map();
    try { const rows = await this.transaction(['parts'], 'readonly', t => { const r = t.objectStore('parts').getAll(IDBKeyRange.bound([id, kind, 0], [id, kind, Number.MAX_SAFE_INTEGER])); return () => r.result; }); for (const p of rows) parts.set(p.index, p); } catch {}
    for (const p of this.memory.values()) if (p.id === id && p.kind === kind) parts.set(p.index, p);
    return [...parts.values()].sort((a, b) => a.index - b.index);
  }
  async video(meta) { return new Blob((await this.parts(meta.id, 'video')).map(p => p.blob), { type: meta.mime }); }
  async remove(id) {
    await this.pending;
    await this.transaction(['sessions', 'parts'], 'readwrite', t => { t.objectStore('sessions').delete(id); t.objectStore('parts').delete(IDBKeyRange.bound([id, '', 0], [id, '\uffff', Number.MAX_SAFE_INTEGER])); });
    this.metadata.delete(id); for (const [key, p] of this.memory) if (p.id === id) { this.memoryBytes -= p.blob.size; this.memory.delete(key); }
  }
}
