import {
  expirePending,
  mapDropped,
  mapHook,
  mapQuarantined,
  pruneSessions,
  type MapResult,
} from '@agent-hq/adapter-claude-code';
import type { BridgePaths } from './home.js';
import type { Outbox, ProcessorState } from './outbox.js';
import {
  listSpool,
  readDropped,
  readSpoolEntry,
  removeSpoolEntry,
  removeStaleSpoolTmp,
  rotateDroppedIfFull,
  sessionKey,
} from './spool.js';

/**
 * Turns spool entries into outbox lines, one at a time (ADR-0007 §4, §7): map, append the
 * line with the new state, then delete the entry. Timers (not-executed confirmation) and
 * dropped signals become lines of their own. Everything runs serially.
 */

/** Ended sessions are compacted after a day (their counters stay, see `pruneSessions`). */
const PRUNE_AFTER_MS = 86_400_000;

export interface ProcessorStats {
  processed: number;
  discarded: number;
  /** Dropped signals of sessions the Bridge never saw (no agent to attach a gap to). */
  droppedUnknownSession: number;
}

export class Processor {
  readonly stats: ProcessorStats = { processed: 0, discarded: 0, droppedUnknownSession: 0 };
  private state: ProcessorState;

  constructor(
    private readonly paths: BridgePaths,
    private readonly outbox: Outbox,
    private readonly euid: number,
    private readonly now: () => Date,
  ) {
    this.state = outbox.state();
  }

  private commit(spoolId: string, result: MapResult, dropped = this.state.dropped): void {
    const state: ProcessorState = {
      adapter: result.state,
      dropped,
      droppedUnknownSession: this.state.droppedUnknownSession ?? 0,
    };
    this.outbox.append({ spoolId, events: result.events, state });
    this.state = state;
  }

  /** Processes everything waiting. Returns how many events were produced. */
  tick(): number {
    const before = this.outbox.peek().length;
    // Mapped and recorded before a crash, not yet deleted: delete it before anything else,
    // whatever its place in the listing (a new entry must never be committed first).
    const alreadyMapped = this.outbox.lastSpoolEntry();
    if (alreadyMapped !== null) removeSpoolEntry(this.paths, alreadyMapped);
    for (const name of listSpool(this.paths)) {
      const entry = readSpoolEntry(this.paths, name, this.euid);
      if (entry === null) {
        this.stats.discarded += 1;
        removeSpoolEntry(this.paths, name);
        continue;
      }
      this.commit(name, mapHook(this.state.adapter, entry.input, { occurredAt: entry.capturedAt }));
      removeSpoolEntry(this.paths, name);
      this.stats.processed += 1;
    }

    this.readDroppedSignals();

    const now = this.now().toISOString();
    const expired = expirePending(this.state.adapter, now);
    if (expired.events.length > 0) this.commit(`timer:${now}`, expired);
    this.state = { ...this.state, adapter: pruneSessions(this.state.adapter, now, PRUNE_AFTER_MS) };
    removeStaleSpoolTmp(this.paths, this.now());
    return this.outbox.peek().length - before;
  }

  private readDroppedSignals(): void {
    const { records, position } = readDropped(this.paths, this.state.dropped);
    if (position.ino === this.state.dropped.ino && position.offset === this.state.dropped.offset) {
      if (rotateDroppedIfFull(this.paths, position))
        this.state = { ...this.state, dropped: { ino: 0, offset: 0 } };
      return;
    }
    const keys = new Map(Object.keys(this.state.adapter).map((id) => [sessionKey(id), id]));
    // Group by session; the gap goes where the first lost signal was.
    const bySession = new Map<string, { count: number; at: string }>();
    for (const record of records) {
      const sessionId = keys.get(record.sessionKey);
      if (sessionId === undefined) {
        this.stats.droppedUnknownSession += 1;
        this.state = {
          ...this.state,
          droppedUnknownSession: (this.state.droppedUnknownSession ?? 0) + 1,
        };
        continue;
      }
      const seen = bySession.get(sessionId);
      if (seen === undefined) bySession.set(sessionId, { count: 1, at: record.capturedAt });
      else seen.count += 1;
    }
    let result: MapResult = { state: this.state.adapter, events: [], ignored: [] };
    for (const [sessionId, { count, at }] of bySession) {
      const next = mapDropped(result.state, { sessionId, count, occurredAt: at });
      result = { state: next.state, events: [...result.events, ...next.events], ignored: [] };
    }
    // The new read position is saved even when nothing could be attached.
    this.commit(`dropped:${position.ino}:${position.offset}`, result, position);
  }

  /** Events HQ refused for good: a source-side gap per contiguous sequence range. */
  recordQuarantine(
    events: { sessionId: string; sequence: number; isQuarantineGap: boolean }[],
  ): void {
    const now = this.now().toISOString();
    const bySession = new Map<string, number[]>();
    for (const e of events) {
      // A refused gap record is not recorded again (it would loop).
      if (e.isQuarantineGap) continue;
      bySession.set(e.sessionId, [...(bySession.get(e.sessionId) ?? []), e.sequence]);
    }
    let result: MapResult = { state: this.state.adapter, events: [], ignored: [] };
    for (const [sessionId, sequences] of bySession) {
      const sorted = [...new Set(sequences)].sort((a, b) => a - b);
      let start = sorted[0];
      for (let i = 1; i <= sorted.length && start !== undefined; i++) {
        const current = sorted[i];
        const previous = sorted[i - 1] ?? start;
        if (current !== undefined && current === previous + 1) continue;
        const next = mapQuarantined(result.state, {
          sessionId,
          fromSequence: start,
          toSequence: previous,
          occurredAt: now,
        });
        result = { state: next.state, events: [...result.events, ...next.events], ignored: [] };
        start = current;
      }
    }
    if (result.events.length > 0) this.commit(`quarantine:${now}`, result);
  }
}
