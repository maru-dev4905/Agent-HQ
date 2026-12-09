import 'reflect-metadata';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bridgePaths, ensureHome, runCli, writeSpoolEntry, type CliIo } from '@agent-hq/bridge';
import { eventPageSchema } from '@agent-hq/contracts';
import { createConnectionStore, createDatabaseClient, createEventStore } from '@agent-hq/database';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin/cli.js';
import { AppModule } from '../src/app.module.js';
import { loadConfig, type ApiConfig } from '../src/config.js';
import { GapDetectionService } from '../src/gap-detection/gap-detection.service.js';
import { createHttpAdapter } from '../src/http/fastify.js';

/**
 * HQ-204: spool → Bridge outbox → real API over HTTP, across an API restart, a Bridge
 * restart and a deliberately lost outbox line.
 */
const databaseUrl = process.env['TEST_DATABASE_URL'];
if (databaseUrl === undefined)
  throw new Error('TEST_DATABASE_URL is set by test/integration-setup.ts');

const db = createDatabaseClient(databaseUrl);
const quiet = () => undefined;
const logger = {
  log: quiet,
  error: quiet,
  warn: quiet,
  debug: quiet,
  verbose: quiet,
  fatal: quiet,
};
const euid = process.geteuid?.() ?? -1;
const SESSION = '3f2a9c1e-0000-4000-8000-0000000000cc';
let config: ApiConfig;
let app: NestFastifyApplication | undefined;
let port = 0;
let root = '';

async function startApi(): Promise<void> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.forConfig(config)],
  }).compile();
  const created = moduleRef.createNestApplication<NestFastifyApplication>(createHttpAdapter(), {
    logger,
  });
  await created.listen({ host: '127.0.0.1', port });
  const address = created.getHttpServer().address();
  if (address === null || typeof address === 'string') throw new Error('no TCP address');
  port = address.port;
  app = created;
}

async function stopApi(): Promise<void> {
  await app?.close();
  app = undefined;
}

beforeAll(async () => {
  config = loadConfig({
    ...process.env,
    DATABASE_URL: databaseUrl,
    HEALTH_CHECK_INTERVAL_MS: '0',
    OUTBOX_POLL_INTERVAL_MS: '0',
    GAP_CHECK_INTERVAL_MS: '0',
    GAP_GRACE_MS: '0',
  });
  await startApi();
});

afterAll(async () => {
  try {
    await stopApi();
  } finally {
    await db.$disconnect();
  }
});

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'hq-bridge-outbox-'));
  chmodSync(root, 0o700);
  await db.$executeRawUnsafe(
    'TRUNCATE agent_current_state, task_current_state, event_outbox, events, agent_instances, tasks, connections, registration_codes, workspaces RESTART IDENTITY CASCADE',
  );
  if (app === undefined) await startApi();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function api(): NestFastifyApplication {
  if (app === undefined) throw new Error('API is not running');
  return app;
}

const env = () => ({ AGENT_HQ_BRIDGE_HOME: join(root, 'home') });
const paths = () => ensureHome(bridgePaths(env(), root), euid);

function bridgeIo(extra: Partial<CliIo> = {}): CliIo & { out: string[] } {
  const out: string[] = [];
  return {
    env: env(),
    userHome: root,
    euid,
    stdout: (text) => out.push(text),
    readStdin: () => Promise.resolve(''),
    fetch,
    now: () => new Date(),
    stopSignal: new AbortController().signal,
    heartbeatIntervalMs: 200,
    pollMs: 20,
    random: () => 0,
    out,
    ...extra,
  };
}

async function pair(): Promise<void> {
  const out: string[] = [];
  await runAdmin(['registration-code'], {
    store: createConnectionStore(db),
    events: createEventStore(db),
    thresholds: { degradedAfterMs: 30_000, disconnectedAfterMs: 90_000 },
    stdout: (text) => out.push(text),
    now: () => new Date(),
  });
  const code = out.join('').split('\n')[0] ?? '';
  await runCli(
    ['pair', '--api', `http://127.0.0.1:${port}`],
    bridgeIo({ readStdin: () => Promise.resolve(`${code}\n`) }),
  );
}

let hr = 0n;
function hook(name: string, fields: Record<string, unknown> = {}) {
  hr += 1n;
  expect(
    writeSpoolEntry(
      paths(),
      { session_id: SESSION, hook_event_name: name, ...fields },
      {
        now: new Date(),
        hrtime: hr,
        pid: 1,
      },
    ),
  ).toBe('written');
}

/** Starts `run` in the background; returns a stop function. */
function startBridge() {
  const stop = new AbortController();
  const io = bridgeIo({ stopSignal: stop.signal });
  const running = runCli(['run'], io).catch((error: unknown) => error);
  return {
    io,
    stop: async () => {
      stop.abort();
      return running;
    },
  };
}

const stored = async () =>
  eventPageSchema.parse(
    (await api().inject({ method: 'GET', url: '/workspaces/local/events?limit=500' })).json(),
  ).events;

async function waitFor(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 250; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const sequences = async () =>
  (await stored())
    .filter((e) => e.source.adapterId === 'claude-code')
    .map((e) => (typeof e['sequence'] === 'number' ? e['sequence'] : -1))
    .sort((a, b) => a - b);

describe('Bridge outbox delivery (HQ-204)', () => {
  it('survives an API restart and a Bridge restart with nothing lost or stored twice', async () => {
    await pair();
    const bridge = startBridge();
    hook('SessionStart');
    hook('UserPromptSubmit');
    await waitFor(async () => (await sequences()).length === 2, 'first events');

    // HQ goes away; hooks keep firing.
    await stopApi();
    hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_1' });
    hook('PostToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_1', duration_ms: 5 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await startApi();
    await waitFor(async () => (await sequences()).length === 4, 'events after API restart');

    // The Bridge restarts; meanwhile more hooks arrive.
    await bridge.stop();
    hook('Stop');
    const again = startBridge();
    await waitFor(async () => (await sequences()).length === 5, 'events after Bridge restart');
    await again.stop();

    expect(await sequences()).toEqual([0, 1, 2, 3, 4]);
    const keys = (await stored()).map((e) => e.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('a lost outbox line shows up in HQ as a gap', async () => {
    await pair();
    // Map while HQ is down, so nothing is sent yet.
    await stopApi();
    hook('SessionStart');
    hook('UserPromptSubmit');
    hook('Stop');
    const offline = startBridge();
    await waitFor(() => {
      try {
        const text = readFileSync(join(paths().outbox, 'seg-000001.jsonl'), 'utf8');
        return Promise.resolve(text.split('\n').length >= 4);
      } catch {
        return Promise.resolve(false);
      }
    }, 'three outbox lines');
    await offline.stop();
    // Throw away the middle line (sequence 1), as if the disk lost it.
    const segment = join(paths().outbox, 'seg-000001.jsonl');
    const lines = readFileSync(segment, 'utf8')
      .split('\n')
      .filter((l) => l !== '');
    writeFileSync(segment, `${[lines[0], lines[2]].join('\n')}\n`, { mode: 0o600 });

    await startApi();
    const online = startBridge();
    await waitFor(async () => (await sequences()).length === 2, 'remaining events');
    await online.stop();
    expect(await sequences()).toEqual([0, 2]);

    // Gap detection (grace 0) records the hole.
    expect(
      await api()
        .get(GapDetectionService)
        .detectOnce(new Date(Date.now() + 1000)),
    ).toBe(1);
    const gap = (await stored()).find((e) => e.type === 'event.gap.detected');
    expect(gap?.payload).toMatchObject({ fromSequence: 1, toSequence: 1 });
  });

  it('an event HQ refuses for good becomes a source-side gap (real 409)', async () => {
    await pair();
    // Another event already holds the key the Bridge will use for SessionStart (sequence 0).
    const token = (JSON.parse(readFileSync(paths().credentials, 'utf8')) as { token: string })
      .token;
    const taken = await api().inject({
      method: 'POST',
      url: '/events',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        events: [
          {
            schemaVersion: 1,
            type: 'agent.connected',
            occurredAt: new Date(Date.now() - 60_000).toISOString(),
            source: {
              adapterId: 'claude-code',
              runtime: 'claude-code',
              externalSessionId: 'elsewhere',
              externalAgentId: 'main:elsewhere',
            },
            correlationId: 'elsewhere',
            idempotencyKey: `${SESSION}:SessionStart:0`,
            payload: {},
          },
        ],
      } as never,
    });
    expect(taken.statusCode).toBe(200);

    hook('SessionStart');
    hook('Stop');
    const bridge = startBridge();
    await waitFor(
      async () => (await stored()).some((e) => e.type === 'event.gap.detected'),
      'quarantine gap',
    );
    await bridge.stop();
    const gap = (await stored()).find((e) => e.type === 'event.gap.detected');
    expect(gap?.payload).toEqual({
      reason: 'bridge_quarantined: 1 event(s)',
      fromSequence: 0,
      toSequence: 0,
    });
    expect(bridge.io.out.join('')).toMatch(/set aside 1 event\(s\) HQ refused \(409 CONFLICT\)/);
    // HQ's own gap detection adds nothing here: a missing first event has nothing before it.
    // Recorded in the Task log (ADR-0007 §5 asked HQ-204 to check the overlap).
    expect(
      await api()
        .get(GapDetectionService)
        .detectOnce(new Date(Date.now() + 1000)),
    ).toBe(0);
  });
});
