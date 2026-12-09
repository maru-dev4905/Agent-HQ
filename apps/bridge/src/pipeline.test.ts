import {
  appendFileSync,
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingAgentEvent } from '@agent-hq/events';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Credentials } from './credentials.js';
import { bridgePaths, ensureHome, type BridgePaths } from './home.js';
import { Outbox } from './outbox.js';
import { Processor } from './processor.js';
import { acquireRunLock, runLock } from './runtime.js';
import { Sender, type QuarantineRecord } from './sender.js';
import { listSpool, readSpoolEntry, sessionKey, SPOOL_LIMITS, writeSpoolEntry } from './spool.js';

const euid = process.geteuid?.() ?? -1;
const SESSION = '3f2a9c1e-0000-4000-8000-0000000000bb';
const MARKER = 'SECRET_MARKER_spool';
let root: string;
let paths: BridgePaths;
let clock: number;
const now = () => new Date(clock);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hq-bridge-pipe-'));
  chmodSync(root, 0o700);
  paths = ensureHome(bridgePaths({ AGENT_HQ_BRIDGE_HOME: join(root, 'home') }, root), euid);
  clock = Date.UTC(2026, 10, 29, 9, 0, 0);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

let hr = 0n;
function hook(name: string, fields: Record<string, unknown> = {}) {
  clock += 1000;
  hr += 1n;
  return writeSpoolEntry(
    paths,
    { session_id: SESSION, hook_event_name: name, prompt: MARKER, cwd: `/x/${MARKER}`, ...fields },
    { now: now(), hrtime: hr, pid: 4242, ppid: 4000 },
  );
}

const credentials: Credentials = {
  apiUrl: 'http://127.0.0.1:4999',
  connectionId: 'conn-1',
  workspaceId: 'local',
  token: 'hqc_token',
  tokenExpiresAt: '2026-12-29T00:00:00.000Z',
};

/** A fake HQ: stores events by idempotency key, answers with the given status. */
function fakeHq() {
  const stored = new Map<string, IncomingAgentEvent>();
  const calls: { size: number; status: number }[] = [];
  let answer: (events: IncomingAgentEvent[]) => Response = (events) => accepted(events);
  const fetchFn = ((_url: string, init: RequestInit) => {
    const { events } = JSON.parse(init.body as string) as { events: IncomingAgentEvent[] };
    const response = answer(events);
    calls.push({ size: events.length, status: response.status });
    if (response.ok) for (const e of events) stored.set(e.idempotencyKey, e);
    return Promise.resolve(response);
  }) as typeof fetch;
  return {
    stored,
    calls,
    fetchFn,
    set: (fn: typeof answer) => (answer = fn),
  };
}

function pipeline(hq: ReturnType<typeof fakeHq>) {
  const outbox = Outbox.open(paths, euid);
  const processor = new Processor(paths, outbox, euid, now);
  const quarantined: QuarantineRecord[] = [];
  const sender = new Sender({
    outbox,
    credentials,
    fetch: hq.fetchFn,
    now,
    random: () => 0,
    onQuarantine: (events, record) => {
      quarantined.push(record);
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
  /** Processes and sends until nothing moves. */
  const drain = async () => {
    for (let i = 0; i < 50; i++) {
      processor.tick();
      const outcome = await sender.step();
      if (
        outcome.kind === 'idle' ||
        outcome.kind === 'wait' ||
        outcome.kind === 'unauthorized' ||
        outcome.kind === 'config_error'
      ) {
        return outcome;
      }
    }
    throw new Error('did not settle');
  };
  return { outbox, processor, sender, quarantined, drain };
}

/** HQ's success answer: one result per event. */
function accepted(events: IncomingAgentEvent[]): Response {
  return json(200, {
    results: events.map((e, i) => ({
      idempotencyKey: e.idempotencyKey,
      status: 'stored',
      storeSequence: String(i + 1),
      ignoredFields: [],
      redactedFields: [],
    })),
  });
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

describe('spool (ADR-0007 §2, §3)', () => {
  it('writes only allowlisted fields, 0600, one file per hook', () => {
    expect(hook('SessionStart')).toBe('written');
    const [name] = listSpool(paths);
    const file = join(paths.spool, name ?? '');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain(MARKER);
    expect(JSON.parse(text)).toMatchObject({ v: 1, input: { session_id: SESSION }, ppid: 4000 });
    expect(readdirSync(paths.spoolTmp)).toEqual([]);
  });

  it('stops writing at the entry limit and records the loss instead', () => {
    for (let i = 0; i < SPOOL_LIMITS.maxEntries; i++) {
      writeFileSync(
        join(
          paths.spool,
          `${String(i).padStart(13, '0')}-${'0'.repeat(20)}-1-0000000${i % 10}.json`,
        ),
        '{}',
      );
    }
    expect(hook('Stop')).toBe('dropped');
    const line = JSON.parse(readFileSync(paths.droppedLog, 'utf8')) as Record<string, unknown>;
    expect(line).toEqual({
      capturedAt: now().toISOString(),
      sessionKey: sessionKey(SESSION),
      hook: 'Stop',
    });
  }, 60_000);

  it('ignores input that is not a hook call', () => {
    expect(writeSpoolEntry(paths, { prompt: MARKER }, { now: now(), hrtime: 1n, pid: 1 })).toBe(
      'ignored',
    );
    expect(listSpool(paths)).toEqual([]);
  });
});

describe('spool entries of another user', () => {
  it('are not read (uid differs)', () => {
    hook('SessionStart');
    const [name] = listSpool(paths);
    expect(readSpoolEntry(paths, name ?? '', euid)).not.toBeNull();
    expect(readSpoolEntry(paths, name ?? '', euid + 1)).toBeNull();
  });
});

describe('processor + outbox + sender (HQ-204)', () => {
  it('delivers every hook once, in order, with a per-session sequence', async () => {
    const hq = fakeHq();
    hook('SessionStart');
    hook('UserPromptSubmit');
    hook('Stop');
    const { drain } = pipeline(hq);
    expect((await drain()).kind).toBe('idle');
    const events = [...hq.stored.values()];
    expect(events.map((e) => [e.type, e.sequence])).toEqual([
      ['agent.connected', 0],
      ['agent.status.changed', 1],
      ['agent.status.changed', 2],
    ]);
    expect(listSpool(paths)).toEqual([]);
    expect(
      JSON.stringify(
        readdirSync(paths.outbox).map((n) => readFileSync(join(paths.outbox, n), 'utf8')),
      ),
    ).not.toContain(MARKER);
  });

  it('keeps everything while HQ is down and sends it once HQ is back', async () => {
    const hq = fakeHq();
    hq.set(() => {
      throw new TypeError('fetch failed');
    });
    hook('SessionStart');
    hook('Stop');
    const first = pipeline(hq);
    expect((await first.drain()).kind).toBe('wait');
    expect(hq.stored.size).toBe(0);
    hq.set((events) => accepted(events));
    expect((await first.drain()).kind).toBe('idle');
    expect(hq.stored.size).toBe(2);
  });

  it('a restart neither loses nor re-keys anything (crash after append, before delete)', async () => {
    const hq = fakeHq();
    hq.set(() => {
      throw new TypeError('fetch failed');
    });
    hook('SessionStart');
    const first = pipeline(hq);
    await first.drain();
    // Simulate a crash between appending the line and deleting the spool entry: put it back.
    const line = JSON.parse(
      readFileSync(join(paths.outbox, 'seg-000001.jsonl'), 'utf8').split('\n')[0] ?? '',
    ) as { spoolId: string };
    writeFileSync(
      join(paths.spool, line.spoolId),
      JSON.stringify({
        v: 1,
        capturedAt: now().toISOString(),
        input: { session_id: SESSION, hook_event_name: 'SessionStart' },
      }),
      { mode: 0o600 },
    );
    // A torn last line from the crash.
    appendFileSync(join(paths.outbox, 'seg-000001.jsonl'), '{"spoolId":"x","ev');
    hook('Stop');

    hq.set((events) => accepted(events));
    const second = pipeline(hq);
    expect((await second.drain()).kind).toBe('idle');
    expect([...hq.stored.values()].map((e) => [e.type, e.sequence])).toEqual([
      ['agent.connected', 0],
      ['agent.status.changed', 1],
    ]);
    // A crash after HQ stored a batch but before the cursor was saved: everything is sent
    // again, and HQ stores nothing twice because the keys did not change.
    const sentKeys = [...hq.stored.keys()];
    hq.calls.length = 0;
    rmSync(join(paths.outbox, 'cursor.json'));
    const third = pipeline(hq);
    await third.drain();
    expect(hq.calls.reduce((n, c) => n + c.size, 0)).toBe(2);
    expect([...hq.stored.keys()]).toEqual(sentKeys);
  });

  it('honours Retry-After and stops on 401', async () => {
    const hq = fakeHq();
    hook('SessionStart');
    hq.set(() => json(503, {}, { 'retry-after': '7' }));
    const p = pipeline(hq);
    expect(await p.drain()).toEqual({ kind: 'wait', ms: 7000, reason: 'HTTP 503' });
    hq.set(() => json(401, {}));
    expect((await p.drain()).kind).toBe('unauthorized');
    expect(p.outbox.peek()).toHaveLength(1);
  });

  it('honours Retry-After on 429 too', async () => {
    const hq = fakeHq();
    hook('SessionStart');
    hq.set(() => json(429, {}, { 'retry-after': '3' }));
    expect(await pipeline(hq).drain()).toEqual({ kind: 'wait', ms: 3000, reason: 'HTTP 429' });
  });

  it('keeps everything on refusals that say nothing about the events (404, foreign 200)', async () => {
    const hq = fakeHq();
    hook('SessionStart');
    hook('Stop');
    hq.set(() => json(404, { message: 'not here' }));
    const p = pipeline(hq);
    expect((await p.drain()).kind).toBe('config_error');
    // Some other server answering 200 without HQ's results is not a delivery either.
    hq.set(() => json(200, { ok: true }));
    expect((await p.drain()).kind).toBe('config_error');
    expect(p.outbox.peek()).toHaveLength(2);
    expect(p.quarantined).toEqual([]);
  });

  it('does not loop on issue indexes outside the batch', async () => {
    const hq = fakeHq();
    hook('SessionStart');
    hq.set((events) =>
      events[0]?.type === 'event.gap.detected'
        ? accepted(events)
        : json(400, {
            error: { code: 'VALIDATION_FAILED', issues: [{ path: 'events.9.type', message: 'x' }] },
          }),
    );
    const p = pipeline(hq);
    expect((await p.drain()).kind).toBe('idle');
    expect(p.quarantined.map((q) => q.code)).toEqual(['400 VALIDATION_FAILED']);
  });

  it('never stores or prints an unexpected error code from the server', async () => {
    const hq = fakeHq();
    hook('SessionStart');
    hq.set((events) =>
      events[0]?.type === 'event.gap.detected'
        ? accepted(events)
        : json(400, {
            error: { code: '\u001b[31mevil', issues: [{ path: 'events.0', message: 'x' }] },
          }),
    );
    const p = pipeline(hq);
    await p.drain();
    expect(p.quarantined.map((q) => q.code)).toEqual(['400 UNKNOWN']);
  });

  it('keeps events on a Host/Origin refusal (403 without event issues)', async () => {
    const hq = fakeHq();
    hook('SessionStart');
    hq.set(() => json(403, { error: { code: 'FORBIDDEN', message: 'Host is not allowed' } }));
    const p = pipeline(hq);
    expect((await p.drain()).kind).toBe('config_error');
    expect(p.outbox.peek()).toHaveLength(1);
    expect(p.quarantined).toEqual([]);
  });

  it('quarantines only the refused event and shows the loss as a gap, even at the end', async () => {
    const hq = fakeHq();
    hook('SessionStart');
    hook('UserPromptSubmit');
    hook('Stop'); // sequence 2: HQ refuses it for good
    hq.set((events) => {
      const bad = events.findIndex((e) => e.sequence === 2 && e.type === 'agent.status.changed');
      return bad === -1
        ? accepted(events)
        : json(400, {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'x',
              issues: [{ path: `events.${bad}.payload`, message: 'bad' }],
            },
          });
    });
    const p = pipeline(hq);
    expect((await p.drain()).kind).toBe('idle');
    const types = [...hq.stored.values()].map((e) => [
      e.type,
      e.sequence,
      (e.payload as { reason?: string }).reason,
    ]);
    expect(types).toEqual([
      ['agent.connected', 0, undefined],
      ['agent.status.changed', 1, undefined],
      ['event.gap.detected', 3, 'bridge_quarantined: 1 event(s)'],
    ]);
    expect(p.quarantined).toEqual([
      {
        at: expect.any(String) as string,
        count: 1,
        code: '400 VALIDATION_FAILED',
        types: ['agent.status.changed'],
      },
    ]);
  });

  it('narrows down a refusal that names no event (413) by halving', async () => {
    const hq = fakeHq();
    for (let i = 0; i < 4; i++) hook('UserPromptSubmit');
    hq.set((events) => (events.length > 1 ? json(413, {}) : accepted(events)));
    const p = pipeline(hq);
    expect((await p.drain()).kind).toBe('idle');
    expect(hq.stored.size).toBe(4);
    // Every accepted request was a single event; none was quarantined.
    expect(hq.calls.filter((c) => c.status === 200).map((c) => c.size)).toEqual([1, 1, 1, 1]);
    expect(p.quarantined).toEqual([]);
  });

  it('turns dropped signals of a known session into a gap and counts unknown ones', async () => {
    const hq = fakeHq();
    hook('SessionStart');
    const p = pipeline(hq);
    await p.drain();
    appendFileSync(
      paths.droppedLog,
      `${JSON.stringify({ capturedAt: now().toISOString(), sessionKey: sessionKey(SESSION), hook: 'Stop' })}\n`,
      { mode: 0o600 },
    );
    appendFileSync(
      paths.droppedLog,
      `${JSON.stringify({ capturedAt: now().toISOString(), sessionKey: sessionKey('other'), hook: 'Stop' })}\n`,
    );
    await p.drain();
    const gap = [...hq.stored.values()].find((e) => e.type === 'event.gap.detected');
    expect(gap?.payload).toEqual({ reason: 'hook_dropped: 1 signal(s)' });
    expect(p.processor.stats.droppedUnknownSession).toBe(1);
    // Read once: a restart does not count them again.
    const again = pipeline(hq);
    await again.drain();
    expect([...hq.stored.values()].filter((e) => e.type === 'event.gap.detected')).toHaveLength(1);
  });

  it('a reader never changes the outbox; a damaged middle line costs only that line', async () => {
    const hq = fakeHq();
    hq.set(() => {
      throw new TypeError('fetch failed');
    });
    hook('SessionStart');
    hook('UserPromptSubmit');
    hook('Stop');
    await pipeline(hq).drain();
    const segment = join(paths.outbox, 'seg-000001.jsonl');
    const lines = readFileSync(segment, 'utf8')
      .split('\n')
      .filter((l) => l !== '');
    writeFileSync(segment, `${lines[0]}\n{broken\n${lines[2]}\n{"spoolId":"torn`, { mode: 0o600 });
    const before = readFileSync(segment, 'utf8');
    const reader = Outbox.open(paths, euid, { readOnly: true });
    expect(readFileSync(segment, 'utf8')).toBe(before);
    expect(reader.corruptLines).toBe(1);
    // The writer cuts only the torn tail and keeps the line after the damaged one.
    hq.set((events) => accepted(events));
    await pipeline(hq).drain();
    expect([...hq.stored.values()].map((e) => e.sequence)).toEqual([0, 2]);
  });

  it('refuses a second run on the same home while the first is alive', () => {
    const release = acquireRunLock(paths, process.pid);
    expect(() => acquireRunLock(paths, process.pid)).toThrow(
      /another `agent-hq-bridge run` is active/,
    );
    release();
    // A lock left by a process that is gone is taken over.
    writeFileSync(runLock(paths), '999999999\n', { mode: 0o600 });
    acquireRunLock(paths, process.pid)();
  });

  it('treats a 200 whose results do not match the sent keys as not delivered', async () => {
    const hq = fakeHq();
    hook('SessionStart');
    hq.set((events) =>
      json(200, {
        results: events.map(() => ({
          idempotencyKey: 'someone-else',
          status: 'stored',
          storeSequence: '1',
          ignoredFields: [],
          redactedFields: [],
        })),
      }),
    );
    const p = pipeline(hq);
    expect((await p.drain()).kind).toBe('config_error');
    expect(p.outbox.peek()).toHaveLength(1);
  });

  it('backs off when an error response body never arrives (not a refusal of the events)', async () => {
    const hq = fakeHq();
    hook('SessionStart');
    hq.set(() => {
      const body = new ReadableStream({
        start(controller) {
          controller.error(new Error('connection reset'));
        },
      });
      return new Response(body, { status: 400 });
    });
    const p = pipeline(hq);
    expect((await p.drain()).kind).toBe('wait');
    expect(p.quarantined).toEqual([]);
    expect(p.outbox.peek()).toHaveLength(1);
  });

  it('does not restore a line whose events no longer pass the contract', async () => {
    const hq = fakeHq();
    hq.set(() => {
      throw new TypeError('fetch failed');
    });
    hook('SessionStart');
    hook('Stop');
    await pipeline(hq).drain();
    const segment = join(paths.outbox, 'seg-000001.jsonl');
    const lines = readFileSync(segment, 'utf8')
      .split('\n')
      .filter((l) => l !== '');
    const tampered = JSON.parse(lines[0] ?? '') as { events: { type: string }[] };
    tampered.events[0] = { ...tampered.events[0], type: 'not.a.type' };
    writeFileSync(segment, `${JSON.stringify(tampered)}\n${lines[1]}\n`, { mode: 0o600 });
    const box = Outbox.open(paths, euid, { readOnly: true });
    expect(box.corruptLines).toBe(1);
    expect(box.peek().map((p) => p.event.type)).toEqual(['agent.status.changed']);
  });

  it('a FIFO planted in the spool is skipped without blocking', async () => {
    const fifo = join(paths.spool, `${'1'.repeat(13)}-${'0'.repeat(20)}-1-deadbeef.json`);
    execFileSync('mkfifo', [fifo]);
    const hq = fakeHq();
    hook('SessionStart');
    const p = pipeline(hq);
    expect((await p.drain()).kind).toBe('idle');
    expect(p.processor.stats.discarded).toBe(1);
    expect([...hq.stored.values()].map((e) => e.type)).toEqual(['agent.connected']);
  });

  it('confirms a not-executed tool call after the grace period (timer line)', async () => {
    const hq = fakeHq();
    hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_1' });
    hook('PostToolBatch', { tool_calls: [{ tool_use_id: 'toolu_1' }] });
    const p = pipeline(hq);
    await p.drain();
    clock += 10_000;
    await p.drain();
    expect(
      [...hq.stored.values()].map((e) => (e.payload as { errorCode?: string }).errorCode ?? null),
    ).toEqual([null, 'not_executed']);
  });
});
