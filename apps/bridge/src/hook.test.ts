import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bridgePaths, ensureHome, type BridgePaths } from './home.js';
import { MAX_INPUT_BYTES, runHook, type HookIo } from './hook.js';
import { sessionKey, SPOOL_LIMITS } from './spool.js';

const euid = process.geteuid?.() ?? -1;
const SESSION = '3f2a9c1e-0000-4000-8000-0000000000dd';
const MARKER = 'SECRET_MARKER_hook';
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hq-hook-'));
  chmodSync(root, 0o700);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const env = () => ({ AGENT_HQ_BRIDGE_HOME: join(root, 'home') });
const home = (): BridgePaths => ensureHome(bridgePaths(env(), root), euid);

function io(stdin: string | Buffer[], extra: Partial<HookIo> = {}): HookIo {
  return {
    env: env(),
    userHome: root,
    euid,
    stdin: typeof stdin === 'string' ? [Buffer.from(stdin)] : stdin,
    now: () => new Date('2026-12-09T09:00:00.000Z'),
    hrtime: () => 1n,
    pid: 100,
    ppid: 99,
    ...extra,
  };
}

const input = (fields: Record<string, unknown> = {}) =>
  JSON.stringify({
    session_id: SESSION,
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_use_id: 'toolu_1',
    tool_input: { command: `cat ${MARKER}` },
    cwd: `/Users/x/${MARKER}`,
    transcript_path: `/Users/x/${MARKER}.jsonl`,
    ...fields,
  });

const spoolText = (paths: BridgePaths) =>
  readdirSync(paths.spool)
    .filter((n) => n.endsWith('.json'))
    .map((n) => readFileSync(join(paths.spool, n), 'utf8'))
    .join('');

describe('runHook (ADR-0007 §1–§3, §9)', () => {
  it('writes the allowlisted input to the spool; no content or path reaches the disk', async () => {
    const paths = home();
    expect(await runHook(io(input()))).toBe('written');
    const text = spoolText(paths);
    expect(text).toContain('"tool_use_id":"toolu_1"');
    expect(text).toContain('"ppid":99');
    expect(text).not.toContain(MARKER);
    expect(readdirSync(paths.spoolTmp)).toEqual([]);
  });

  it('does nothing when the Bridge home does not exist (never creates it)', async () => {
    expect(await runHook(io(input()))).toBe('unavailable');
    expect(existsSync(join(root, 'home'))).toBe(false);
  });

  it('does nothing when the Bridge home is open to other users', async () => {
    const paths = home();
    chmodSync(paths.spool, 0o777);
    expect(await runHook(io(input()))).toBe('unavailable');
    chmodSync(paths.spool, 0o700);
    expect(spoolText(paths)).toBe('');
  });

  it('records the loss instead of writing when the spool is full', async () => {
    const paths = home();
    for (let i = 0; i < SPOOL_LIMITS.maxEntries; i++) {
      writeFileSync(
        join(
          paths.spool,
          `${String(i).padStart(13, '0')}-${'0'.repeat(20)}-1-0000000${i % 10}.json`,
        ),
        '{}',
      );
    }
    expect(await runHook(io(input()))).toBe('dropped');
    expect(readFileSync(paths.droppedLog, 'utf8')).toContain(sessionKey(SESSION));
  }, 60_000);

  it('records an input too large to parse as a loss of its session', async () => {
    const paths = home();
    const head = Buffer.from(input().slice(0, -1));
    const filler = Buffer.alloc(MAX_INPUT_BYTES, 0x61);
    expect(await runHook(io([head, filler]))).toBe('oversized');
    const record = JSON.parse(readFileSync(paths.droppedLog, 'utf8')) as Record<string, unknown>;
    expect(record).toEqual({
      capturedAt: '2026-12-09T09:00:00.000Z',
      sessionKey: sessionKey(SESSION),
      hook: 'PreToolUse',
    });
    expect(spoolText(paths)).toBe('');
  });

  it('ignores input that is not JSON or not a hook call', async () => {
    home();
    expect(await runHook(io('not json'))).toBe('ignored');
    expect(await runHook(io(JSON.stringify({ prompt: MARKER })))).toBe('ignored');
    expect(await runHook(io(''))).toBe('ignored');
  });

  it('refuses a home owned by another user (uid differs)', async () => {
    home();
    expect(await runHook(io(input(), { euid: euid + 1 }))).toBe('unavailable');
  });

  it('keeps only a known hook name when it has to guess from the head of a huge input', async () => {
    const paths = home();
    const head = Buffer.from(
      JSON.stringify({ session_id: SESSION, tool_input: { hook_event_name: 'secretToken' } }).slice(
        0,
        -2,
      ),
    );
    expect(await runHook(io([head, Buffer.alloc(MAX_INPUT_BYTES, 0x61)]))).toBe('oversized');
    expect(readFileSync(paths.droppedLog, 'utf8')).toContain('"hook":"unknown"');
    expect(readFileSync(paths.droppedLog, 'utf8')).not.toContain('secretToken');
  });

  it('does not follow a symlink planted as dropped.log', async () => {
    const paths = home();
    for (let i = 0; i < SPOOL_LIMITS.maxEntries; i++) {
      writeFileSync(
        join(
          paths.spool,
          `${String(i).padStart(13, '0')}-${'0'.repeat(20)}-1-0000000${i % 10}.json`,
        ),
        '{}',
      );
    }
    const elsewhere = join(root, 'elsewhere.log');
    writeFileSync(elsewhere, '', { mode: 0o600 });
    symlinkSync(elsewhere, paths.droppedLog);
    expect(await runHook(io(input()))).toBe('dropped');
    expect(readFileSync(elsewhere, 'utf8')).toBe('');
  }, 60_000);

  it('never throws, whatever the input stream does', async () => {
    home();
    const broken: AsyncIterable<Buffer> = {
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(new Error('stdin broke')),
      }),
    };
    expect(await runHook(io([], { stdin: broken }))).toBe('unavailable');
  });
});
