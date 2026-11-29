import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Credentials } from './credentials.js';
import type { BridgePaths } from './home.js';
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
    writeSync(fd, `${JSON.stringify(line)}\n`);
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
    writeSync(fd, kept.map((l) => `${l}\n`).join(''));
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

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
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

/**
 * One `run` per Bridge home: two would map the same spool entries with separate state and
 * interleave outbox lines. A lock left by a process that no longer exists is taken over.
 */
export function acquireRunLock(paths: BridgePaths, pid: number): () => void {
  const path = runLock(paths);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx', 0o600);
      writeSync(fd, `${pid}\n`);
      closeSync(fd);
      return () => rmSync(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const holder = Number(readFileSync(path, 'utf8').trim());
      if (Number.isInteger(holder) && holder > 0 && alive(holder)) {
        throw new Error(`another \`agent-hq-bridge run\` is active (pid ${holder})`, {
          cause: error,
        });
      }
      rmSync(path, { force: true });
    }
  }
  throw new Error('could not take the run lock');
}

/** Pause after an unexpected failure, so a persistent fault does not spin. */
const ERROR_PAUSE_MS = 5000;

/** Runs until stopped or the token is refused. Resolves with why it ended. */
export async function runPipeline(deps: PipelineDeps): Promise<'stopped' | 'unauthorized'> {
  const { paths } = deps;
  pruneQuarantineLog(paths, deps.now());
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
