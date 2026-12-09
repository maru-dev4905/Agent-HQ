import 'reflect-metadata';
import {
  agentDetailSchema,
  agentListSchema,
  connectionListSchema,
  eventPageSchema,
  eventViewSchema,
  sessionListSchema,
  taskListSchema,
  toolCallListSchema,
} from '@agent-hq/contracts';
import {
  createConnectionStore,
  createDatabaseClient,
  createEventStore,
  readProjections,
} from '@agent-hq/database';
import { generate } from '@agent-hq/simulator';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { connect as tcpConnect } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin/cli.js';
import { AppModule } from '../src/app.module.js';
import { loadConfig } from '../src/config.js';
import { createHttpAdapter } from '../src/http/fastify.js';
import { replayProjections } from '../src/projection/projection.service.js';
import { StreamService } from '../src/realtime/stream.service.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
if (databaseUrl === undefined)
  throw new Error('TEST_DATABASE_URL is set by test/integration-setup.ts');

const db = createDatabaseClient(databaseUrl);
const eventStore = createEventStore(db);
const quiet = () => undefined;
const logger = {
  log: quiet,
  error: quiet,
  warn: quiet,
  debug: quiet,
  verbose: quiet,
  fatal: quiet,
};

let app: NestFastifyApplication;
let baseUrl: string;

beforeAll(async () => {
  const config = loadConfig({
    ...process.env,
    DATABASE_URL: databaseUrl,
    HEALTH_CHECK_INTERVAL_MS: '0',
    OUTBOX_POLL_INTERVAL_MS: '25',
    // Long, so the tests prove that the outbox relay (not the safety poll) delivers live events.
    SSE_CATCH_UP_INTERVAL_MS: '600000',
  });
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.forConfig(config)],
  }).compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(createHttpAdapter(), { logger });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.getHttpAdapter().getInstance().server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await app.close();
  await db.$disconnect();
});

beforeEach(async () => {
  await db.$executeRawUnsafe(
    'TRUNCATE agent_current_state, task_current_state, event_outbox, events, agent_instances, tasks, connections, registration_codes, workspaces RESTART IDENTITY CASCADE',
  );
});

async function connect(): Promise<string> {
  const out: string[] = [];
  await runAdmin(['registration-code'], {
    store: createConnectionStore(db),
    events: eventStore,
    thresholds: { degradedAfterMs: 30_000, disconnectedAfterMs: 90_000 },
    stdout: (text) => out.push(text),
    now: () => new Date(),
  });
  const response = await app.inject({
    method: 'POST',
    url: '/connections',
    payload: {
      registrationCode: out.join('').split('\n')[0],
      adapterId: 'simulator',
      runtime: 'simulator',
    },
  });
  return response.json<{ token: string }>().token;
}

async function ingest(token: string, events: unknown[]): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: '/events',
    headers: { authorization: `Bearer ${token}` },
    payload: { events } as never,
  });
  expect(response.statusCode).toBe(200);
}

/** Simulator events with keys unique to `tag`, so batches never collide as duplicates. */
function batch(tag: string, seed: number): unknown[] {
  return generate({ scenario: 'single-agent', seed }).map((event) => ({
    ...event,
    idempotencyKey: `${tag}:${event.idempotencyKey}`,
  }));
}

const allSequences = async () =>
  (await eventStore.readFrom('local', 0n, 1000)).map((e) => e.storeSequence.toString());

interface SseMessage {
  id: string;
  event: string;
  data: unknown;
}

/** Minimal SSE client over fetch: collects `agent-event` messages as they arrive. */
function openStream(path: string, headers: Record<string, string> = {}) {
  const controller = new AbortController();
  const messages: SseMessage[] = [];
  let status = 0;
  let contentType = '';
  const ready = fetch(`${baseUrl}${path}`, { headers, signal: controller.signal }).then(
    (response) => {
      status = response.status;
      contentType = response.headers.get('content-type') ?? '';
      if (response.body === null) return;
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      void (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) return;
            buffer += value;
            let end: number;
            while ((end = buffer.indexOf('\n\n')) !== -1) {
              const block = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              const fields = Object.fromEntries(
                block
                  .split('\n')
                  .filter((line) => !line.startsWith(':') && line.includes(': '))
                  .map((line) => [
                    line.slice(0, line.indexOf(': ')),
                    line.slice(line.indexOf(': ') + 2),
                  ]),
              );
              if (fields['event'] !== undefined) {
                messages.push({
                  id: fields['id'] ?? '',
                  event: fields['event'],
                  data: JSON.parse(fields['data'] ?? 'null'),
                });
              }
            }
          }
        } catch {
          // aborted
        }
      })();
    },
  );
  return {
    messages,
    ready: () => ready.then(() => ({ status, contentType })),
    async waitFor(count: number, timeoutMs = 5000): Promise<SseMessage[]> {
      const deadline = Date.now() + timeoutMs;
      while (messages.length < count) {
        if (Date.now() > deadline) {
          throw new Error(`expected ${count} messages, got ${messages.length}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return messages;
    },
    close: () => controller.abort(),
  };
}

const ids = (messages: SseMessage[]) => messages.map((m) => m.id);

describe('query API', () => {
  it('serves read models, connections and event pages that match the contract', async () => {
    const token = await connect();
    await ingest(token, generate({ scenario: 'delegation', seed: 5 }));

    const agents = await app.inject({ method: 'GET', url: '/workspaces/local/agents' });
    expect(agents.statusCode).toBe(200);
    expect(agents.headers['cache-control']).toBe('no-store');
    const agentList = agentListSchema.parse(agents.json());
    expect(agentList.agents.length).toBeGreaterThan(1);

    const tasks = taskListSchema.parse(
      (await app.inject({ method: 'GET', url: '/workspaces/local/tasks' })).json(),
    );
    expect(tasks.tasks.length).toBeGreaterThan(0);

    const connections = await app.inject({ method: 'GET', url: '/workspaces/local/connections' });
    const connectionList = connectionListSchema.parse(connections.json());
    expect(connectionList.connections).toHaveLength(1);
    expect(connections.body).not.toContain(token);
    expect(connections.body).not.toContain('tokenHash');

    // Page through the log and get every event exactly once, in order.
    const seen: string[] = [];
    let after = '0';
    for (;;) {
      const page = eventPageSchema.parse(
        (
          await app.inject({
            method: 'GET',
            url: `/workspaces/local/events?after=${after}&limit=4`,
          })
        ).json(),
      );
      seen.push(...page.events.map((e) => e.storeSequence));
      if (page.events.length < 4) {
        expect(page.nextCursor).toBe(seen.at(-1) ?? after);
        break;
      }
      after = page.nextCursor;
    }
    expect(seen).toEqual(await allSequences());
  });

  it('reads the most recent events backward and continues the stream from headCursor (HQ-302)', async () => {
    const token = await connect();
    await ingest(token, batch('a', 1));
    await ingest(token, batch('b', 2));
    const all = await allSequences();

    const latest = eventPageSchema.parse(
      (
        await app.inject({ method: 'GET', url: '/workspaces/local/events?before=head&limit=5' })
      ).json(),
    );
    expect(latest.events.map((e) => e.storeSequence)).toEqual(all.slice(-5));
    expect(latest.headCursor).toBe(all.at(-1));
    expect(latest.prevCursor).toBe(all.at(-5));

    // Older pages follow prevCursor until a short page says the start was reached.
    const older = eventPageSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/workspaces/local/events?before=${latest.prevCursor}&limit=500`,
        })
      ).json(),
    );
    expect([...older.events, ...latest.events].map((e) => e.storeSequence)).toEqual(all);
    expect(older.events.length).toBeLessThan(500);

    // The stream opened at headCursor delivers what comes next, nothing twice.
    const stream = openStream(`/workspaces/local/stream?after=${latest.headCursor}`);
    await stream.ready();
    await ingest(token, batch('c', 3));
    const after = (await allSequences()).slice(all.length);
    await stream.waitFor(after.length);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(ids(stream.messages)).toEqual(after);
    stream.close();

    // Empty backward pages repeat the cursor ("0" for head) and point at the head.
    const empty = eventPageSchema.parse(
      (await app.inject({ method: 'GET', url: '/workspaces/local/events?before=1' })).json(),
    );
    const head = (await allSequences()).at(-1);
    expect(empty).toMatchObject({
      events: [],
      prevCursor: '1',
      nextCursor: head,
      headCursor: head,
    });

    // A `before` past the head reads from the head.
    const beyond = eventPageSchema.parse(
      (
        await app.inject({ method: 'GET', url: '/workspaces/local/events?before=999999&limit=2' })
      ).json(),
    );
    expect(beyond.events.map((e) => e.storeSequence)).toEqual((await allSequences()).slice(-2));
    expect(beyond.nextCursor).toBe(head);
  });

  it('filters events by agent and by session, and serves agent detail and sessions (HQ-302)', async () => {
    const token = await connect();
    await ingest(token, generate({ scenario: 'delegation', seed: 7 }));
    await ingest(token, batch('solo', 3));

    const agents = agentListSchema.parse(
      (await app.inject({ method: 'GET', url: '/workspaces/local/agents' })).json(),
    ).agents;
    const worker = agents.find((a) => a.agentName === 'worker')!;
    // Both runs share a connection and each has a "main": find the worker's own parent.
    const workerParent = agentDetailSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/workspaces/local/agents/${worker.agentInstanceId}`,
        })
      ).json(),
    ).parent;
    const mainOfDelegation = agents.find(
      (a) => a.agentInstanceId === workerParent?.agentInstanceId,
    )!;
    expect(mainOfDelegation.agentName).toBe('main');

    // Agent filter.
    const workerEvents = eventPageSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/workspaces/local/events?agentInstanceId=${worker.agentInstanceId}`,
        })
      ).json(),
    ).events;
    expect(workerEvents.length).toBeGreaterThan(0);
    expect(workerEvents.every((e) => e.agentInstanceId === worker.agentInstanceId)).toBe(true);

    // Agent detail: parent and direct children by runtime IDs within the connection.
    const detail = agentDetailSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/workspaces/local/agents/${mainOfDelegation.agentInstanceId}`,
        })
      ).json(),
    );
    expect(detail.parent).toBeNull();
    expect(detail.children.map((c) => c.agentName).sort()).toEqual(['reviewer', 'worker']);
    const workerDetail = agentDetailSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/workspaces/local/agents/${worker.agentInstanceId}`,
        })
      ).json(),
    );
    expect(workerDetail.parent?.agentInstanceId).toBe(mainOfDelegation.agentInstanceId);
    expect(
      (await app.inject({ method: 'GET', url: '/workspaces/local/agents/no-such-agent' }))
        .statusCode,
    ).toBe(404);

    // Sessions: both runs, newest activity first, with counts.
    const sessions = sessionListSchema.parse(
      (await app.inject({ method: 'GET', url: '/workspaces/local/sessions' })).json(),
    );
    expect(sessions.truncated).toBe(false);
    expect(sessions.sessions).toHaveLength(2);
    // Both simulator scenarios name their main agent `agent_main` on the same connection, so
    // they share one agent instance; tell the sessions apart by their runtime session ID.
    const delegation = sessions.sessions.find((x) => x.externalSessionId.includes('delegation'))!;
    expect(delegation.mainAgentInstanceId).toBe(mainOfDelegation.agentInstanceId);
    const delegationEvents = generate({ scenario: 'delegation', seed: 7 });
    expect(delegation).toMatchObject({
      connectionId: worker.connectionId,
      eventCount: delegationEvents.length,
      gapCount: 0,
      ended: false, // the main agent completed; it never disconnected
    });

    // Session filter returns exactly that session's events.
    const sessionEvents = eventPageSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/workspaces/local/events?connectionId=${delegation.connectionId}&externalSessionId=${encodeURIComponent(delegation.externalSessionId)}&limit=500`,
        })
      ).json(),
    ).events;
    expect(sessionEvents).toHaveLength(delegationEvents.length);

    // Filters combine with AND: an agent outside the session yields nothing; so does an
    // unknown connection; and the newest page of a filter reads backward within it.
    const solo = sessions.sessions.find((x) => x !== delegation)!;
    const mismatch = eventPageSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/workspaces/local/events?agentInstanceId=${worker.agentInstanceId}&connectionId=${solo.connectionId}&externalSessionId=${encodeURIComponent(solo.externalSessionId)}`,
        })
      ).json(),
    );
    expect(mismatch.events).toEqual([]);
    const unknown = eventPageSchema.parse(
      (
        await app.inject({ method: 'GET', url: '/workspaces/local/events?connectionId=no-such' })
      ).json(),
    );
    expect(unknown.events).toEqual([]);
    const newestOfWorker = eventPageSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/workspaces/local/events?agentInstanceId=${worker.agentInstanceId}&before=head&limit=2`,
        })
      ).json(),
    ).events;
    expect(newestOfWorker.map((e) => e.storeSequence)).toEqual(
      workerEvents.slice(-2).map((e) => e.storeSequence),
    );

    // Limit and truncation.
    const one = sessionListSchema.parse(
      (await app.inject({ method: 'GET', url: '/workspaces/local/sessions?limit=1' })).json(),
    );
    expect(one).toMatchObject({ truncated: true });
    expect(one.sessions).toHaveLength(1);
  });

  it('serves tool calls with unfinished, late results after not_executed, and replay equality (HQ-303)', async () => {
    const token = await connect();
    let n = 0;
    const at = (second: number) => new Date(Date.UTC(2026, 10, 20, 5, 0, second)).toISOString();
    const event = (
      type: string,
      second: number,
      payload: Record<string, unknown>,
      session = 'sess_tools',
    ) => {
      n += 1;
      return {
        schemaVersion: 1,
        type,
        occurredAt: at(second),
        source: {
          adapterId: 'simulator',
          runtime: 'simulator',
          externalSessionId: session,
          externalAgentId: `main:${session}`,
        },
        correlationId: 'run_tools',
        idempotencyKey: `tools:${n}`,
        sequence: n,
        payload,
      };
    };
    const call = (id: string) => ({ toolName: 'Bash', externalToolCallId: id });
    // Delivered out of order: the late real result arrives before the not_executed record.
    await ingest(token, [
      event('agent.connected', 0, { agentName: 'main' }),
      event('tool.call.started', 1, call('toolu_open')),
      event('tool.call.started', 2, call('toolu_late')),
      event('tool.call.completed', 9, { ...call('toolu_late'), durationMs: 7000 }),
    ]);
    await ingest(token, [
      event('tool.call.failed', 5, { ...call('toolu_late'), errorCode: 'not_executed' }),
      event('tool.call.started', 3, { ...call('toolu_mcp'), serverName: 'files' }),
      event('tool.call.failed', 4, {
        ...call('toolu_mcp'),
        serverName: 'files',
        errorCode: 'boom',
      }),
    ]);

    const read = async (query: string) =>
      toolCallListSchema.parse(
        (await app.inject({ method: 'GET', url: `/workspaces/local/tool-calls?${query}` })).json(),
      );
    const agents = agentListSchema.parse(
      (await app.inject({ method: 'GET', url: '/workspaces/local/agents' })).json(),
    ).agents;
    const main = agents[0]!;
    const byAgent = await read(`agentInstanceId=${main.agentInstanceId}`);
    expect(byAgent.truncated).toBe(false);
    const status = (list: typeof byAgent) =>
      Object.fromEntries(list.toolCalls.map((c) => [c.externalToolCallId, c.status]));
    expect(status(byAgent)).toEqual({
      toolu_open: 'running',
      toolu_late: 'completed',
      toolu_mcp: 'failed',
    });
    const late = byAgent.toolCalls.find((c) => c.externalToolCallId === 'toolu_late')!;
    expect(late).toMatchObject({
      durationMs: 7000,
      startedAt: at(2),
      endedAt: at(9),
      notExecutedAt: at(5),
      errorCode: null,
      externalSessionId: 'sess_tools',
    });
    expect(byAgent.toolCalls.find((c) => c.externalToolCallId === 'toolu_mcp')).toMatchObject({
      serverName: 'files',
      errorCode: 'boom',
    });
    // Newest change first.
    const seqs = byAgent.toolCalls.map((c) => BigInt(c.lastStoreSequence));
    expect([...seqs].sort((a, b) => (a > b ? -1 : 1))).toEqual(seqs);

    // Session scope, limit and truncation.
    const session = `connectionId=${main.connectionId}&externalSessionId=sess_tools`;
    expect(status(await read(session))).toEqual(status(byAgent));
    const one = await read(`${session}&limit=1`);
    expect(one.toolCalls).toHaveLength(1);
    expect(one.truncated).toBe(true);

    // The session's main agent disconnects: the call that never finished is unfinished.
    await ingest(token, [event('agent.disconnected', 10, { reason: 'session_end' })]);
    expect(status(await read(session))).toMatchObject({
      toolu_open: 'unfinished',
      toolu_late: 'completed',
    });

    // Scope must be exactly one of agent / connection + session.
    for (const bad of [
      '',
      `agentInstanceId=x&connectionId=${main.connectionId}`,
      'connectionId=c',
    ]) {
      expect(
        (await app.inject({ method: 'GET', url: `/workspaces/local/tool-calls?${bad}` }))
          .statusCode,
      ).toBe(400);
    }

    // Live == replay.
    const live = await readProjections(db, 'local');
    expect(live.toolCalls).toHaveLength(3);
    await replayProjections(eventStore, 'local');
    expect(await readProjections(db, 'local')).toEqual(live);
  });

  it('rejects unknown workspaces, invalid queries and foreign Host or Origin', async () => {
    expect(
      (await app.inject({ method: 'GET', url: '/workspaces/nope/agents' })).json(),
    ).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/workspaces/nope/tool-calls?connectionId=c&externalSessionId=s',
        })
      ).statusCode,
    ).toBe(404);
    await connect();
    for (const query of [
      'after=-1',
      'after=abc',
      'after=9223372036854775808',
      'limit=0',
      'limit=501',
      'limit=1e2',
      'extra=1',
    ]) {
      const response = await app.inject({
        method: 'GET',
        url: `/workspaces/local/events?${query}`,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    }
    for (const path of ['/workspaces/local/agents', '/workspaces/local/stream']) {
      const badHost = await app.inject({
        method: 'GET',
        url: path,
        headers: { host: 'evil.example' },
      });
      expect(badHost.statusCode).toBe(403);
      // Through the dashboard proxy: Host is the API, the browser's Host is forwarded.
      const rebound = await app.inject({
        method: 'GET',
        url: path,
        headers: { host: '127.0.0.1:4000', 'x-forwarded-host': 'evil.example:3000' },
      });
      expect(rebound.statusCode).toBe(403);
      const badOrigin = await app.inject({
        method: 'GET',
        url: path,
        headers: { origin: 'https://evil.example' },
      });
      expect(badOrigin.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    }
  });
});

describe('realtime stream (SSE)', () => {
  it('replays from Last-Event-ID after a disconnect with no gap and no duplicate', async () => {
    const token = await connect();
    await ingest(token, batch('a', 1));
    const before = await allSequences();

    const first = openStream('/workspaces/local/stream?after=0');
    expect(await first.ready()).toEqual({
      status: 200,
      contentType: 'text/event-stream; charset=utf-8',
    });
    await first.waitFor(before.length);

    // Live: delivered through the outbox relay while connected.
    await ingest(token, batch('b', 2));
    const live = await allSequences();
    await first.waitFor(live.length);
    const firstIds = ids(first.messages);
    expect(firstIds).toEqual(live);
    first.close();

    // Events committed while no client was connected.
    await ingest(token, batch('c', 3));
    await ingest(token, batch('d', 4));

    const second = openStream('/workspaces/local/stream', { 'last-event-id': firstIds.at(-1)! });
    const all = await allSequences();
    await second.waitFor(all.length - firstIds.length);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const resumed = ids(second.messages);
    second.close();

    expect([...firstIds, ...resumed]).toEqual(all);
    expect(new Set([...firstIds, ...resumed]).size).toBe(all.length);
    for (const message of second.messages) {
      expect(message.event).toBe('agent-event');
      expect(eventViewSchema.parse(message.data).storeSequence).toBe(message.id);
    }
  });

  it('delivers every event exactly once while batches are ingested concurrently', async () => {
    const token = await connect();
    const stream = openStream('/workspaces/local/stream?after=0');
    await stream.ready();
    await Promise.all(Array.from({ length: 6 }, (_, i) => ingest(token, batch(`p${i}`, 10 + i))));
    const all = await allSequences();
    await stream.waitFor(all.length);
    await new Promise((resolve) => setTimeout(resolve, 200));
    stream.close();
    expect(ids(stream.messages)).toEqual(all);
  });

  it('starts at the head when no cursor is given and rejects a bad Last-Event-ID', async () => {
    const token = await connect();
    await ingest(token, batch('old', 1));
    const stream = openStream('/workspaces/local/stream');
    await stream.ready();
    await ingest(token, batch('new', 2));
    const fresh = (await eventStore.readFrom('local', 0n, 1000)).filter((e) =>
      e.idempotencyKey.startsWith('new:'),
    );
    await stream.waitFor(fresh.length);
    stream.close();
    expect(ids(stream.messages)).toEqual(fresh.map((e) => e.storeSequence.toString()));

    const bad = await app.inject({
      method: 'GET',
      url: '/workspaces/local/stream',
      headers: { 'last-event-id': 'x1' },
    });
    expect(bad.statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/workspaces/nope/stream' })).statusCode).toBe(
      404,
    );
  });

  it('prefers Last-Event-ID over ?after, and rejects cursors past the head or int64', async () => {
    const token = await connect();
    await ingest(token, batch('a', 1));
    const all = await allSequences();
    const middle = all[2]!;
    const stream = openStream('/workspaces/local/stream?after=0', { 'last-event-id': middle });
    await stream.waitFor(all.length - 3);
    await new Promise((resolve) => setTimeout(resolve, 200));
    stream.close();
    expect(ids(stream.messages)).toEqual(all.slice(3));

    const ahead = await app.inject({
      method: 'GET',
      url: '/workspaces/local/stream',
      headers: { 'last-event-id': String(BigInt(all.at(-1)!) + 1n) },
    });
    expect(ahead.statusCode).toBe(409);
    expect(ahead.json()).toMatchObject({ error: { code: 'CONFLICT' } });
    const huge = await app.inject({
      method: 'GET',
      url: '/workspaces/local/stream',
      headers: { 'last-event-id': '9999999999999999999' },
    });
    expect(huge.statusCode).toBe(400);
  });

  it('does not keep a stream for a client that left before it started', async () => {
    await connect();
    const streams = app.get(StreamService);
    const before = streams.activeStreams;
    const port = Number(new URL(baseUrl).port);
    for (let i = 0; i < 10; i++) {
      await new Promise<void>((resolve) => {
        const socket = tcpConnect(port, '127.0.0.1', () => {
          socket.write('GET /workspaces/local/stream HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
          setTimeout(() => {
            socket.destroy();
            resolve();
          }, 1);
        });
      });
    }
    const deadline = Date.now() + 2000;
    while (streams.activeStreams > before && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(streams.activeStreams).toBe(before);
  });

  it('releases a stream when the client goes away', async () => {
    await connect();
    const streams = app.get(StreamService);
    const before = streams.activeStreams;
    const stream = openStream('/workspaces/local/stream');
    await stream.ready();
    expect(streams.activeStreams).toBe(before + 1);
    stream.close();
    const deadline = Date.now() + 2000;
    while (streams.activeStreams > before && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(streams.activeStreams).toBe(before);
  });
});
