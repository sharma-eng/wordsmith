export interface TranscriptSnapshot {
  committed: string;
  interim: string;
  /** Committed text plus a conservative provisional prefix, not model confidence. */
  stable: string;
}

interface TranscriptItem {
  id: string;
  createdOrder: number;
  committedOrder: number | null;
  previousId?: string | null;
  provisional: string;
  final: string | null;
  changedAt: number;
  hasFailed: boolean;
}

function transcriptRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function joinTranscript(parts: string[]): string {
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' ');
}

export class TranscriptLedger {
  private readonly items = new Map<string, TranscriptItem>();
  private nextOrder = 0;
  private nextCommittedOrder = 0;

  clear(): void {
    this.items.clear();
    this.nextOrder = 0;
    this.nextCommittedOrder = 0;
  }

  handle(value: unknown, now = Date.now()): boolean {
    const event = transcriptRecord(value);
    if (!event || typeof event.item_id !== 'string' || !event.item_id) return false;
    const isRecognized = [
      'input_audio_buffer.committed',
      'conversation.item.input_audio_transcription.delta',
      'conversation.item.input_audio_transcription.completed',
      'conversation.item.input_audio_transcription.failed',
    ].includes(String(event.type));
    if (!isRecognized) return false;
    const item = this.item(event.item_id, now);
    if (event.type === 'input_audio_buffer.committed') {
      item.committedOrder ??= this.nextCommittedOrder++;
      if (typeof event.previous_item_id === 'string' || event.previous_item_id === null)
        item.previousId = event.previous_item_id;
    } else if (event.type === 'conversation.item.input_audio_transcription.delta') {
      if (typeof event.delta !== 'string' || item.final !== null || item.hasFailed) return false;
      item.provisional += event.delta;
      item.changedAt = now;
    } else if (event.type === 'conversation.item.input_audio_transcription.completed') {
      if (typeof event.transcript !== 'string') return false;
      item.final = event.transcript.trim();
      item.provisional = item.final;
      item.changedAt = now;
      item.hasFailed = false;
    } else {
      item.final = '';
      item.provisional = '';
      item.hasFailed = true;
    }
    return true;
  }

  snapshot(now = Date.now()): TranscriptSnapshot {
    const items = this.orderedItems();
    const committed: string[] = [];
    const pending: TranscriptItem[] = [];
    let hasPending = false;
    for (const item of items) {
      if (!hasPending && item.committedOrder !== null && item.final !== null)
        committed.push(item.final);
      else {
        hasPending = true;
        pending.push(item);
      }
    }
    const firstPending = pending[0];
    let stablePrefix = '';
    if (firstPending) {
      const text = firstPending.provisional.trim();
      stablePrefix =
        now - firstPending.changedAt >= 500 ? text : text.split(/\s+/).slice(0, -2).join(' ');
    }
    const complete = joinTranscript(committed);
    return {
      committed: complete,
      interim: joinTranscript(pending.map((item) => item.provisional)),
      stable: joinTranscript([complete, stablePrefix]),
    };
  }

  get hasPending(): boolean {
    return [...this.items.values()].some(
      (item) => item.committedOrder !== null && item.final === null,
    );
  }

  /** Remove unfinished hypotheses after a transport gap, retaining real finals. */
  discardProvisional(): void {
    for (const [id, item] of this.items)
      if (item.final === null || item.committedOrder === null) this.items.delete(id);
  }

  private item(id: string, now: number): TranscriptItem {
    let item = this.items.get(id);
    if (!item) {
      item = {
        id,
        createdOrder: this.nextOrder++,
        committedOrder: null,
        provisional: '',
        final: null,
        changedAt: now,
        hasFailed: false,
      };
      this.items.set(id, item);
    }
    return item;
  }

  private orderedItems(): TranscriptItem[] {
    const result: TranscriptItem[] = [];
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const visit = (item: TranscriptItem): void => {
      if (visited.has(item.id) || visiting.has(item.id)) return;
      visiting.add(item.id);
      const previous = item.previousId ? this.items.get(item.previousId) : undefined;
      if (previous) visit(previous);
      visiting.delete(item.id);
      visited.add(item.id);
      result.push(item);
    };
    const candidates = [...this.items.values()].sort(
      (a, b) =>
        (a.committedOrder ?? Number.MAX_SAFE_INTEGER) -
          (b.committedOrder ?? Number.MAX_SAFE_INTEGER) || a.createdOrder - b.createdOrder,
    );
    for (const item of candidates) visit(item);
    return result;
  }
}
