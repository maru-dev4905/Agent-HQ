import { randomBytes } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Credentials } from './credentials.js';
import type { BridgePaths } from './home.js';
import { writeFully } from './fsutil.js';
import { Outbox } from './outbox.js';
import { Processor } from './processor.js';
import { Sender, type QuarantineRecord, type SendOutcome } from './sender.js';

/**
 * The event pipeline of `agent-hq-bridge run` (HQ-204): spool → processor → outbox →
 * sender → HQ. Processing and sending run in turns on one event loop, so outbox appends
 * and cursor updates never race.
 */

const QUARANTINE_RETAIN_MS = 30 * 86_400_000;
export const quarantineLog = (paths: BridgePaths) => join(paths.home, 'quarantine.log');

function appendLine(path: string, line: object): void {
  const fd = openSync(path, 'a', 0o600);
  try {
    writeFully(fd, `${JSON.stringify(line)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Quarantine records older than 30 days are dropped (ADR-0007 §5). */
export function pruneQuarantineLog(paths: BridgePaths, now: Date): void {
  let text: string;
  try {
    text = readFileSync(quarantineLog(paths), 'utf8');
  } catch {
    return;
  }
  const kept = text.split('\n').filter((line) => {
    if (line === '') return false;
    try {
      const at = Date.parse((JSON.parse(line) as QuarantineRecord).at);
      return now.getTime() - at <= QUARANTINE_RETAIN_MS;
    } catch {
      return false;
    }
  });
  const tmp = `${quarantineLog(paths)}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeFully(fd, kept.map((l) => `${l}\n`).join(''));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, quarantineLog(paths));
}

export function quarantinedCount(paths: BridgePaths): number {
  try {
    return readFileSync(quarantineLog(paths), 'utf8')
      .split('\n')
      .filter((l) => l !== '')
      .reduce((sum, l) => {
        try {
          return sum + (JSON.parse(l) as QuarantineRecord).count;
        } catch {
          return sum;
        }
      }, 0);
  } catch {
    return 0;
  }
}

export interface PipelineDeps {
  paths: BridgePaths;
  credentials: Credentials;
  euid: number;
  fetch: typeof fetch;
  now: () => Date;
  random: () => number;
  stopSignal: AbortSignal;
  /** Sending state changes (never includes a token). */
  report: (outcome: SendOutcome) => void;
  /** An unexpected failure in one round (it is retried after a pause). */
  onError?: (error: unknown) => void;
  pollMs?: number;
}

/** Waits `ms` or until aborted; the abort listener is always removed (no build-up per wait). */
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

export const runLock = (paths: BridgePaths) => join(paths.home, 'run.lock');

/** Whether a process with this PID exists (signal 0 checks without sending anything). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const readPid = (path: string): number | null => {
  try {
    const pid = Number(readFileSync(path, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
};

/**
 * One `run` per Bridge home: two would map the same spool entries with separate state and
 * interleave outbox lines.
 * - The lock appears atomically with its PID already written: a private file is written
 *   first and then hard-linked to `run.lock` (`link` fails if the lock exists), so nobody
 *   ever sees an empty lock.
 * - A lock whose process is gone is taken over by renaming it away first (atomic). If what
 *   was moved turns out to be a newer, live lock, it is linked back.
 */
export function acquireRunLock(paths: BridgePaths, pid: number): () => void {
  const lock = runLock(paths);
  const mine = `${lock}.${pid}.${randomBytes(4).toString('hex')}`;
  const fd = openSync(mine, 'wx', 0o600);
  try {
    writeFully(fd, `${pid}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        linkSync(mine, lock);
        return () => {
          // Remove the lock only while it is still ours.
          if (readPid(lock) === pid) rmSync(lock, { force: true });
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const holder = readPid(lock);
      if (holder !== null && alive(holder)) {
        throw new Error(`another \`agent-hq-bridge run\` is active (pid ${holder})`);
      }
      const moved = `${lock}.stale.${pid}.${randomBytes(4).toString('hex')}`;
      try {
        renameSync(lock, moved);
      } catch {
        continue; // someone else moved or replaced it: look again
      }
      const movedPid = readPid(moved);
      if (movedPid !== null && movedPid !== holder && alive(movedPid)) {
        // We moved a lock taken in the meantime: give it back.
        try {
          linkSync(moved, lock);
        } catch {
          // A third run holds it now; either way it is not ours.
        }
        rmSync(moved, { force: true });
        throw new Error(`another \`agent-hq-bridge run\` is active (pid ${movedPid})`);
      }
      rmSync(moved, { force: true });
    }
    throw new Error('could not take the run lock');
  } finally {
    rmSync(mine, { force: true });
  }
}

/** Pause after an unexpected failure, so a persistent fault does not spin. */
const ERROR_PAUSE_MS = 5000;

/** Runs until stopped or the token is refused. Resolves with why it ended. */
export async function runPipeline(deps: PipelineDeps): Promise<'stopped' | 'unauthorized'> {
  const { paths } = deps;
  try {
    pruneQuarantineLog(paths, deps.now());
  } catch (error) {
    // Housekeeping must never keep the outbox from being delivered.
    deps.onError?.(error);
  }
  const outbox = Outbox.open(paths, deps.euid);
  const processor = new Processor(paths, outbox, deps.euid, deps.now);
  const sender = new Sender({
    outbox,
    credentials: deps.credentials,
    fetch: deps.fetch,
    now: deps.now,
    random: deps.random,
    cancel: deps.stopSignal,
    onQuarantine: (events, record) => {
      appendLine(quarantineLog(paths), record);
      processor.recordQuarantine(
        events.map((e) => ({
          sessionId: e.source.externalSessionId ?? '',
          sequence: e.sequence ?? -1,
          isQuarantineGap:
            e.type === 'event.gap.detected' && e.payload.reason.startsWith('bridge_quarantined'),
        })),
      );
    },
  });
  const pollMs = deps.pollMs ?? 500;
  /** Keeps taking hook signals into the outbox while sending waits. */
  const waitProcessing = async (ms: number) => {
    const until = Date.now() + ms;
    while (!deps.stopSignal.aborted && Date.now() < until) {
      processor.tick();
      await sleep(Math.min(pollMs, until - Date.now()), deps.stopSignal);
    }
  };
  while (!deps.stopSignal.aborted) {
    try {
      processor.tick();
      const outcome = await sender.step();
      if (outcome.kind !== 'idle' && outcome.kind !== 'sent') deps.report(outcome);
      switch (outcome.kind) {
        case 'unauthorized':
          return 'unauthorized';
        case 'idle':
          outbox.prune(deps.now());
          await sleep(pollMs, deps.stopSignal);
          break;
        case 'wait':
        case 'config_error':
          await waitProcessing(outcome.ms);
          break;
        default:
          // sent, quarantined, split: carry on right away.
          break;
      }
    } catch (error) {
      deps.onError?.(error);
      await sleep(ERROR_PAUSE_MS, deps.stopSignal);
    }
  }
  return 'stopped';
}
