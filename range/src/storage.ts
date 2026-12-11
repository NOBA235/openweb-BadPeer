import type { RecordedEvent, RunRecord } from "@badpeer/core";

export interface RunStorage {
  createRun(run: RunRecord): Promise<RunRecord>;
  getRun(runId: string): Promise<RunRecord | null>;
  appendEvent(event: RecordedEvent): Promise<void>;
  listEvents(runId: string): Promise<RecordedEvent[]>;
  pruneExpired(now?: Date): Promise<number>;
}

/**
 * In-memory implementation of RunStorage for local development and tests.
 * Automatically enforces the 24-hour run retention window.
 */
export class MemoryRunStorage implements RunStorage {
  private readonly runs = new Map<string, RunRecord>();
  private readonly events = new Map<string, RecordedEvent[]>();

  async createRun(run: RunRecord): Promise<RunRecord> {
    await this.pruneExpired();
    this.runs.set(run.runId, run);
    this.events.set(run.runId, []);
    return run;
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    await this.pruneExpired();
    return this.runs.get(runId) ?? null;
  }

  async appendEvent(event: RecordedEvent): Promise<void> {
    const list = this.events.get(event.runId);
    if (!list) return;
    list.push(event);
  }

  async listEvents(runId: string): Promise<RecordedEvent[]> {
    await this.pruneExpired();
    return [...(this.events.get(runId) ?? [])];
  }

  async pruneExpired(now = new Date()): Promise<number> {
    const nowMs = now.getTime();
    let removed = 0;
    for (const [runId, run] of this.runs.entries()) {
      if (Date.parse(run.expiresAt) <= nowMs) {
        this.runs.delete(runId);
        this.events.delete(runId);
        removed += 1;
      }
    }
    return removed;
  }
}
