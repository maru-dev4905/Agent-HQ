import { pickAllowed } from '@agent-hq/adapter-claude-code/allowlist';
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import type { BridgePaths } from './home.js';
import { writeFully } from './fsutil.js';

/**
 * Spool: the hand-off from the hook command to the Bridge (ADR-0007 §2, §3, §7). One file
 * per hook call, written atomically, holding only the allowlisted fields. When the spool is
 * full the signal is not written; a line in `dropped.log` records that it was lost.
 */

export const SPOOL_LIMITS = {
  /** Entries in `spool/` before the hook stops writing (approximate: no lock, ADR §2). */
  maxEntries: 10_000,
  /** One entry after the allowlist is a few hundred bytes. */
  maxEntryBytes: 4096,
  /** What the Bridge reads at most per entry (defence against planted files). */
  maxReadBytes: 64 * 1024,
  maxDroppedLogBytes: 1024 * 1024,
} as const;

export interface SpoolEntry {
  v: 1;
  /** Collected time (wall clock, ms precision) → the event's `occurredAt`. */
  capturedAt: string;
  input: Record<string, unknown>;
  /** Parent PID of the hook process (ADR-0007 §9); spool only, never sent to HQ. */
  ppid?: number;
}

export interface SpoolMeta {
  now: Date;
  /** Monotonic tie-breaker within one boot (`process.hrtime.bigint()`). */
  hrtime: bigint;
  pid: number;
  ppid?: number;
}

/** First 16 hex digits of SHA-256: names a session in `dropped.log` without its raw ID. */
export const sessionKey = (sessionId: string) =>
  createHash('sha256').update(sessionId).digest('hex').slice(0, 16);

const ENTRY_NAME = /^\d{13}-\d{20}-\d+-[0-9a-f]{8}\.json$/;

function entryName(meta: SpoolMeta): string {
  const ms = String(meta.now.getTime()).padStart(13, '0');
  const hr = meta.hrtime.toString().padStart(20, '0');
  return `${ms}-${hr}-${meta.pid}-${randomBytes(4).toString('hex')}.json`;
}

/** Appends one line with O_APPEND in a single write (concurrent hooks do not interleave). */
export function appendDroppedRecord(paths: BridgePaths, record: object): void {
  // O_NOFOLLOW and an owner/mode check: the log is ours or it is not written (ADR-0007 §2).
  const fd = openSync(
    paths.droppedLog,
    constants.O_WRONLY |
      constants.O_APPEND |
      constants.O_CREAT |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK,
    0o600,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.geteuid?.() || (stat.mode & 0o077) !== 0) return;
    if (stat.size >= SPOOL_LIMITS.maxDroppedLogBytes) return;
    writeFully(fd, `${JSON.stringify(record)}\n`);
  } finally {
    closeSync(fd);
  }
}

export type WriteOutcome = 'written' | 'dropped' | 'ignored';

/**
 * Writes one hook input (the hook command's whole job). Free text never reaches the disk:
 * the allowlist runs first. `ignored`: not a usable hook input at all.
 */
export function writeSpoolEntry(paths: BridgePaths, raw: unknown, meta: SpoolMeta): WriteOutcome {
  const input = pickAllowed(raw);
  if (input === null) return 'ignored';
  const entry: SpoolEntry = {
    v: 1,
    capturedAt: meta.now.toISOString(),
    input,
    ...(meta.ppid === undefined ? {} : { ppid: meta.ppid }),
  };
  const text = `${JSON.stringify(entry)}\n`;
  const lost = {
    capturedAt: entry.capturedAt,
    sessionKey: sessionKey(input['session_id'] as string),
    hook: input['hook_event_name'],
  };
  try {
    const count = readdirSync(paths.spool).filter((n) => ENTRY_NAME.test(n)).length;
    if (count >= SPOOL_LIMITS.maxEntries || Buffer.byteLength(text) > SPOOL_LIMITS.maxEntryBytes) {
      appendDroppedRecord(paths, lost);
      return 'dropped';
    }
    const name = entryName(meta);
    const tmp = join(paths.spoolTmp, name);
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeFully(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, join(paths.spool, name));
    return 'written';
  } catch {
    try {
      appendDroppedRecord(paths, lost);
    } catch {
      // Nothing left to record with; the hook still must not fail (ADR §9).
    }
    return 'dropped';
  }
}

/** Entry names in processing order (time, then monotonic tie-breaker). */
export function listSpool(paths: BridgePaths): string[] {
  return readdirSync(paths.spool)
    .filter((n) => ENTRY_NAME.test(n))
    .sort();
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Reads an entry without following symlinks and checks its size before reading it.
 * Returns null for anything that is not a well-formed entry (it is then discarded).
 */
export function readSpoolEntry(paths: BridgePaths, name: string, euid: number): SpoolEntry | null {
  let fd: number;
  try {
    fd = openSync(
      join(paths.spool, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== euid || stat.size > SPOOL_LIMITS.maxReadBytes) return null;
    const value: unknown = JSON.parse(readFileSync(fd, 'utf8'));
    if (!isRecord(value) || value['v'] !== 1 || typeof value['capturedAt'] !== 'string')
      return null;
    if (Number.isNaN(Date.parse(value['capturedAt'])) || !isRecord(value['input'])) return null;
    const ppid = value['ppid'];
    return {
      v: 1,
      capturedAt: value['capturedAt'],
      input: value['input'],
      ...(typeof ppid === 'number' ? { ppid } : {}),
    };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

export function removeSpoolEntry(paths: BridgePaths, name: string): void {
  rmSync(join(paths.spool, name), { force: true });
}

/** Removes half-written entries an interrupted hook left in `spool/tmp` (older than 1 h). */
export function removeStaleSpoolTmp(paths: BridgePaths, now: Date): void {
  for (const name of readdirSync(paths.spoolTmp)) {
    const path = join(paths.spoolTmp, name);
    try {
      if (now.getTime() - lstatSync(path).mtimeMs > 3_600_000) rmSync(path, { force: true });
    } catch {
      // Renamed meanwhile.
    }
  }
}

export interface DroppedRecord {
  capturedAt: string;
  sessionKey: string;
}

/**
 * Reads `dropped.log` from a saved position. The position carries the file's inode: a new
 * file (after rotation) is read from the start.
 */
export function readDropped(
  paths: BridgePaths,
  from: { ino: number; offset: number },
): { records: DroppedRecord[]; position: { ino: number; offset: number } } {
  let fd: number;
  try {
    fd = openSync(
      paths.droppedLog,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch {
    return { records: [], position: from };
  }
  try {
    const stat = fstatSync(fd);
    // Only our own private file is trusted (ADR-0007 §2).
    if (!stat.isFile() || stat.uid !== process.geteuid?.() || (stat.mode & 0o077) !== 0) {
      return { records: [], position: from };
    }
    const offset = stat.ino === from.ino ? from.offset : 0;
    if (stat.size <= offset) return { records: [], position: { ino: stat.ino, offset } };
    const length = Math.min(stat.size - offset, SPOOL_LIMITS.maxDroppedLogBytes);
    const buffer = Buffer.alloc(length);
    const read = readSyncAt(fd, buffer, offset);
    const text = buffer.subarray(0, read).toString('utf8');
    // Only complete lines; a partial last line is read next time.
    const end = text.lastIndexOf('\n') + 1;
    const records: DroppedRecord[] = [];
    for (const line of text.slice(0, end).split('\n')) {
      if (line === '') continue;
      try {
        const value: unknown = JSON.parse(line);
        if (
          isRecord(value) &&
          typeof value['capturedAt'] === 'string' &&
          !Number.isNaN(Date.parse(value['capturedAt'])) &&
          typeof value['sessionKey'] === 'string'
        ) {
          records.push({ capturedAt: value['capturedAt'], sessionKey: value['sessionKey'] });
        }
      } catch {
        // A malformed line is skipped.
      }
    }
    return {
      records,
      position: { ino: stat.ino, offset: offset + Buffer.byteLength(text.slice(0, end)) },
    };
  } finally {
    closeSync(fd);
  }
}

function readSyncAt(fd: number, buffer: Buffer, position: number): number {
  return readSync(fd, buffer, 0, buffer.length, position);
}

/**
 * Rotates a fully read `dropped.log` that reached its limit (rename, never truncate).
 * Known narrow race: a hook that opened the file just before the rename writes its line
 * into `dropped.log.1`, which is not read again. The hook only writes there when the log is
 * under its limit, so this needs a full log and a concurrent drop at the same instant.
 */
export function rotateDroppedIfFull(
  paths: BridgePaths,
  position: { ino: number; offset: number },
): boolean {
  try {
    const stat = statSync(paths.droppedLog);
    if (stat.ino !== position.ino || stat.size < SPOOL_LIMITS.maxDroppedLogBytes) return false;
    if (position.offset < stat.size) return false;
    renameSync(paths.droppedLog, `${paths.droppedLog}.1`);
    return true;
  } catch {
    return false;
  }
}
