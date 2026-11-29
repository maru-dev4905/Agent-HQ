import type { AdapterState } from '@agent-hq/adapter-claude-code';
import { parseIncomingEvent, type IncomingAgentEvent } from '@agent-hq/events';
import {
  appendFileSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { InsecurePathError, type BridgePaths } from './home.js';

/**
 * Outbox (ADR-0007 §4): append-only JSONL segments. Each line records one processed unit —
 * a spool entry, a timer, dropped signals or quarantined events — together with the events
 * it produced and the state after it. Restarting resumes from the last complete line, so a
 * spool entry is never mapped twice under new sequence numbers.
 */

export interface ProcessorState {
  adapter: AdapterState;
  /** Read position in `dropped.log` (inode + byte offset). */
  dropped: { ino: number; offset: number };
  /** Dropped signals of sessions the Bridge never saw: no agent to attach a gap to (ADR §7). */
  droppedUnknownSession?: number;
}

export interface OutboxLine {
  /** Spool entry name, or `timer:…`, `dropped:…`, `quarantine:…`, `checkpoint`. */
  spoolId: string;
  events: IncomingAgentEvent[];
  state: ProcessorState;
}

/** Position of one event: segment number, line index in it, event index in the line. */
export interface EventPosition {
  segment: number;
  line: number;
  event: number;
}

export interface PendingEvent {
  position: EventPosition;
  event: IncomingAgentEvent;
}

export const OUTBOX_LIMITS = {
  segmentBytes: 1024 * 1024,
  /** Fully sent segments older than this are deleted (never the newest one). */
  retainMs: 7 * 86_400_000,
} as const;

export const EMPTY_STATE: ProcessorState = { adapter: {}, dropped: { ino: 0, offset: 0 } };

const SEGMENT = /^seg-(\d{6})\.jsonl$/;
const segmentName = (n: number) => `seg-${String(n).padStart(6, '0')}.jsonl`;

const compare = (a: EventPosition, b: EventPosition) =>
  a.segment - b.segment || a.line - b.line || a.event - b.event;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

/** The restored state must have the shape the processor relies on. */
function validState(value: unknown): value is ProcessorState {
  if (!isRecord(value) || !isRecord(value['adapter']) || !isRecord(value['dropped'])) return false;
  const { ino, offset } = value['dropped'];
  if (!isCount(ino) || !isCount(offset)) return false;
  const unknown = value['droppedUnknownSession'];
  if (unknown !== undefined && !isCount(unknown)) return false;
  return Object.values(value['adapter']).every(
    (session) =>
      isRecord(session) &&
      isCount(session['nextSequence']) &&
      isRecord(session['subagents']) &&
      isRecord(session['tools']) &&
      Array.isArray(session['finished']),
  );
}

/**
 * A line is restored only if its state has the expected shape and every event still passes
 * the contract: a damaged or hand-edited line must not become state or be sent.
 */
function parseLine(text: string): OutboxLine | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!isRecord(value) || typeof value['spoolId'] !== 'string') return null;
    if (!Array.isArray(value['events']) || !validState(value['state'])) return null;
    const events: IncomingAgentEvent[] = [];
    for (const raw of value['events']) {
      const parsed = parseIncomingEvent(raw);
      if (!parsed.ok || parsed.ignoredFields.length > 0) return null;
      events.push(parsed.event);
    }
    return { spoolId: value['spoolId'], events, state: value['state'] };
  } catch {
    return null;
  }
}

/** `writeSync` may write less than asked: loop until everything is written. */
export function writeFully(fd: number, text: string): void {
  const buffer = Buffer.from(text);
  let offset = 0;
  while (offset < buffer.length) offset += writeSync(fd, buffer, offset, buffer.length - offset);
}

function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeFully(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}

export class Outbox {
  private segment = 0;
  private lineCount = 0;
  private bytes = 0;
  private last: OutboxLine | null = null;
  private lastSpoolId: string | null = null;
  private readonly pending: PendingEvent[] = [];
  private cursor: EventPosition = { segment: 0, line: -1, event: -1 };

  private constructor(private readonly paths: BridgePaths) {}

  /** Lines that could not be read (not the torn last one). Their events are lost: HQ shows a gap. */
  corruptLines = 0;

  /**
   * Opens the outbox and loads the unsent events. The writer (`run`) also repairs a torn last
   * line; a reader (`status`) never changes a file another process may be writing.
   */
  static open(paths: BridgePaths, euid: number, options: { readOnly?: boolean } = {}): Outbox {
    const box = new Outbox(paths);
    box.load(euid, options.readOnly === true);
    return box;
  }

  private segments(): number[] {
    return readdirSync(this.paths.outbox)
      .flatMap((n) => {
        const m = SEGMENT.exec(n);
        return m === null ? [] : [Number(m[1])];
      })
      .sort((a, b) => a - b);
  }

  /** Reads a segment without following symlinks; refuses one others could read or write. */
  private readSegment(path: string, euid: number): string {
    // O_NONBLOCK: a FIFO planted in place of a segment must not hang the open.
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.uid !== euid || (stat.mode & 0o077) !== 0) {
        throw new InsecurePathError(path, 'is not a private regular file of this user');
      }
      return readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  }

  private load(euid: number, readOnly: boolean): void {
    try {
      const saved = JSON.parse(
        readFileSync(join(this.paths.outbox, 'cursor.json'), 'utf8'),
      ) as Partial<EventPosition>;
      if (
        Number.isInteger(saved.segment) &&
        Number.isInteger(saved.line) &&
        Number.isInteger(saved.event)
      ) {
        this.cursor = saved as EventPosition;
      }
    } catch {
      // No cursor yet: nothing was sent.
    }
    const segments = this.segments();
    for (const [index, n] of segments.entries()) {
      const path = join(this.paths.outbox, segmentName(n));
      const text = this.readSegment(path, euid);
      const newestSegment = index === segments.length - 1;
      const complete = text.endsWith('\n');
      const rows = text === '' ? [] : complete ? text.slice(0, -1).split('\n') : text.split('\n');
      let count = rows.length;
      for (const [i, raw] of rows.entries()) {
        const line = parseLine(raw);
        if (line === null) {
          if (newestSegment && i === rows.length - 1) {
            // A crash mid-append leaves a torn last line: cut it off so appends stay valid.
            if (!readOnly) this.truncate(path, rows.slice(0, i));
            count = i;
            break;
          }
          // Damage in the middle: skip only that line (positions stay physical line numbers).
          this.corruptLines += 1;
          continue;
        }
        line.events.forEach((event, e) => {
          const position = { segment: n, line: i, event: e };
          if (compare(position, this.cursor) > 0) this.pending.push({ position, event });
        });
        this.last = line;
        if (!/^(timer|dropped|quarantine):|^checkpoint$/.test(line.spoolId))
          this.lastSpoolId = line.spoolId;
      }
      // A complete last line whose newline was cut off: add it, or the next append would
      // join the two lines into one unreadable line.
      if (newestSegment && !complete && count === rows.length && count > 0 && !readOnly) {
        appendFileSync(path, '\n');
      }
      this.segment = n;
      this.lineCount = count;
    }
    this.bytes =
      this.segment === 0 ? 0 : statSync(join(this.paths.outbox, segmentName(this.segment))).size;
    if (this.segment === 0) this.segment = 1;
  }

  private truncate(path: string, keep: string[]): void {
    const fd = openSync(path, 'r+');
    try {
      ftruncateSync(fd, Buffer.byteLength(keep.map((l) => `${l}\n`).join('')));
    } finally {
      closeSync(fd);
    }
  }

  /** State after the last complete line (empty on first start). */
  state(): ProcessorState {
    return this.last?.state ?? structuredClone(EMPTY_STATE);
  }

  /** Spool entry of the last spool line: if it is still in the spool, it was already mapped. */
  lastSpoolEntry(): string | null {
    return this.lastSpoolId;
  }

  /** Appends one line durably and queues its events for sending. */
  append(line: OutboxLine): void {
    const text = `${JSON.stringify(line)}\n`;
    if (this.bytes > 0 && this.bytes + Buffer.byteLength(text) > OUTBOX_LIMITS.segmentBytes) {
      this.rotate();
    }
    const path = join(this.paths.outbox, segmentName(this.segment));
    const fd = openSync(path, 'a', 0o600);
    try {
      writeFully(fd, text);
      fsyncSync(fd);
    } catch (error) {
      // A partial write (disk full, I/O error) must not stay as a torn line in the middle:
      // put the file back to its last complete line before giving up.
      try {
        ftruncateSync(fd, this.bytes);
      } catch {
        // The next load cuts a torn last line anyway.
      }
      throw error;
    } finally {
      closeSync(fd);
    }
    line.events.forEach((event, e) =>
      this.pending.push({
        position: { segment: this.segment, line: this.lineCount, event: e },
        event,
      }),
    );
    this.lineCount += 1;
    this.bytes += Buffer.byteLength(text);
    this.last = line;
    if (!/^(timer|dropped|quarantine):|^checkpoint$/.test(line.spoolId))
      this.lastSpoolId = line.spoolId;
  }

  /** A new segment starts with the current state, so older segments can be deleted. */
  private rotate(): void {
    this.segment += 1;
    this.lineCount = 0;
    this.bytes = 0;
    const state = this.state();
    const spoolId = this.lastSpoolId;
    this.append({ spoolId: 'checkpoint', events: [], state });
    // The checkpoint must not hide which spool entry was mapped last.
    this.lastSpoolId = spoolId;
  }

  /** Unsent events in order. */
  peek(): readonly PendingEvent[] {
    return this.pending;
  }

  /** Marks the first `count` pending events as done (sent or quarantined) and saves the cursor. */
  advance(count: number): void {
    const done = this.pending.splice(0, count);
    const lastDone = done.at(-1);
    if (lastDone === undefined) return;
    this.cursor = lastDone.position;
    writeAtomic(join(this.paths.outbox, 'cursor.json'), `${JSON.stringify(this.cursor)}\n`);
  }

  /** Deletes fully sent segments older than the retention, never the newest one. */
  prune(now: Date): void {
    for (const n of this.segments()) {
      if (n >= this.segment || n >= this.cursor.segment) continue;
      const path = join(this.paths.outbox, segmentName(n));
      if (now.getTime() - statSync(path).mtimeMs > OUTBOX_LIMITS.retainMs)
        rmSync(path, { force: true });
    }
  }
}
