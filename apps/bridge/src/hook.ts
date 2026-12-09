import { HOOK_FIELDS } from '@agent-hq/adapter-claude-code/allowlist';
import { bridgePaths, checkHome } from './home.js';
import { appendDroppedRecord, sessionKey, writeSpoolEntry, type WriteOutcome } from './spool.js';

/**
 * The hook command Claude Code runs for every hook (ADR-0007 §1–§3, §9, §11). Its whole job
 * is to hand the allowlisted input to the spool and get out of the way:
 * - it never writes to stdout (some hooks add stdout to the model's context) and never
 *   echoes input on stderr;
 * - it always exits 0 (exit 2 would block the agent) — failures are silent;
 * - it does not need the Bridge to be running: the spool keeps the signal until it is.
 * Imports stay minimal (no event contract, no zod) so the process starts fast.
 */

/** Input larger than this is not parsed; the loss is recorded if the session can be read. */
export const MAX_INPUT_BYTES = 16 * 1024 * 1024;

export interface HookIo {
  env: NodeJS.ProcessEnv;
  userHome: string;
  euid: number;
  /** `for await` also takes a plain iterable (tests pass arrays). */
  stdin: AsyncIterable<Buffer | string> | Iterable<Buffer | string>;
  now: () => Date;
  hrtime: () => bigint;
  pid: number;
  ppid: number;
}

export type HookResult = WriteOutcome | 'unavailable' | 'oversized';

/** Reads stdin up to the cap; past it, only the first bytes are kept (to name the session). */
async function readInput(
  stdin: AsyncIterable<Buffer | string> | Iterable<Buffer | string>,
): Promise<{ text: string; head: string; oversized: boolean }> {
  const chunks: Buffer[] = [];
  let size = 0;
  let head = '';
  for await (const chunk of stdin) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    if (head.length < 4096) {
      head = (head + buffer.toString('utf8', 0, Math.min(buffer.length, 4096))).slice(0, 4096);
    }
    size += buffer.length;
    // Past the cap nothing is kept, but the stream is still read to its end: a writer that
    // finds the pipe closed early gets EPIPE.
    if (size <= MAX_INPUT_BYTES) chunks.push(buffer);
  }
  return size > MAX_INPUT_BYTES
    ? { text: '', head, oversized: true }
    : { text: Buffer.concat(chunks).toString('utf8'), head, oversized: false };
}

/** Finds the session and hook name at the start of an input too large to parse. */
function peek(head: string): { sessionId: string; hook: string } | null {
  const session = /"session_id"\s*:\s*"([A-Za-z0-9_.@-]{1,100})"/.exec(head);
  const hook = /"hook_event_name"\s*:\s*"([A-Za-z]{1,40})"/.exec(head)?.[1];
  // Only a known hook name is kept: the match might come from inside a nested value.
  const known = hook !== undefined && Object.hasOwn(HOOK_FIELDS, hook) ? hook : 'unknown';
  return session?.[1] === undefined ? null : { sessionId: session[1], hook: known };
}

/** Never throws: every failure ends as a quiet outcome. */
export async function runHook(io: HookIo): Promise<HookResult> {
  try {
    // The input is always read to its end first (see readInput), even when it is not used.
    const input = await readInput(io.stdin);
    // Only an existing, private Bridge home is used; the hook never creates it (ADR §2).
    const paths = checkHome(bridgePaths(io.env, io.userHome), io.euid);
    const meta = { now: io.now(), hrtime: io.hrtime(), pid: io.pid, ppid: io.ppid };
    if (input.oversized) {
      const seen = peek(input.head);
      if (seen !== null) {
        appendDroppedRecord(paths, {
          capturedAt: meta.now.toISOString(),
          sessionKey: sessionKey(seen.sessionId),
          hook: seen.hook,
        });
      }
      return 'oversized';
    }
    let raw: unknown;
    try {
      raw = JSON.parse(input.text);
    } catch {
      return 'ignored';
    }
    return writeSpoolEntry(paths, raw, meta);
  } catch {
    return 'unavailable';
  }
}
