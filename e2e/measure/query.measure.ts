import { expect, test } from '@playwright/test';
import { API_PORT, startApi, stopApi } from '../harness.js';
import { SEED_SETTINGS, seedEvents } from './seed.js';

/**
 * TD-013 / HQ-312: Query API response times on a 100k-event log (sessions, session-scoped
 * event pages and tool calls, agent list and detail). Each request: one warm-up call (reported apart as `cold`), then
 * 20 calls for p50 / p95. Every call must answer 200.
 */
const TOTAL = Number(process.env['MEASURE_EVENTS'] ?? 100_000);
const SAMPLES = 20;
const BASE = `http://127.0.0.1:${API_PORT}/workspaces/local`;

test.afterAll(async () => {
  await stopApi();
});

async function call(path: string): Promise<number> {
  const started = performance.now();
  const response = await fetch(`${BASE}${path}`);
  await response.arrayBuffer();
  expect(response.status, path).toBe(200);
  return performance.now() - started;
}

async function timed(path: string): Promise<{ cold: number; p50: number; p95: number }> {
  const cold = Math.round(await call(path));
  const samples: number[] = [];
  for (let i = 0; i < SAMPLES; i += 1) samples.push(await call(path));
  samples.sort((a, b) => a - b);
  // Nearest-rank percentile: with 20 samples p95 is the 19th value, not the maximum.
  const at = (q: number) => Math.round(samples[Math.ceil(q * samples.length) - 1]!);
  return { cold, p50: at(0.5), p95: at(0.95) };
}

test(`query API response times with ${TOTAL} events`, async () => {
  const api = await startApi(SEED_SETTINGS);
  await seedEvents(api, TOTAL);
  const sessions = (await (await fetch(`${BASE}/sessions?limit=200`)).json()) as {
    sessions: {
      connectionId: string;
      externalSessionId: string;
      mainAgentInstanceId: string | null;
      eventCount: number;
    }[];
  };
  const withMain = sessions.sessions.filter((x) => x.mainAgentInstanceId !== null);
  const mid = withMain[Math.floor(withMain.length / 2)];
  if (mid === undefined) throw new Error('no session with a main agent to measure');
  const scope = `connectionId=${mid.connectionId}&externalSessionId=${encodeURIComponent(mid.externalSessionId)}`;
  const agent = mid.mainAgentInstanceId!;
  console.log(`measured session: ${mid.eventCount} events`);
  const report: Record<string, unknown> = {
    'GET /sessions?limit=50': await timed('/sessions?limit=50'),
    'GET /events (session, before=head)': await timed(`/events?${scope}&before=head&limit=200`),
    'GET /events (session, after=0)': await timed(`/events?${scope}&after=0&limit=500`),
    'GET /events (agent, before=head)': await timed(
      `/events?agentInstanceId=${agent}&before=head&limit=50`,
    ),
    'GET /tool-calls (session)': await timed(`/tool-calls?${scope}&limit=500`),
    'GET /tool-calls (agent)': await timed(`/tool-calls?agentInstanceId=${agent}&limit=50`),
    'GET /agents': await timed('/agents'),
    'GET /agents/:id': await timed(`/agents/${agent}`),
    'GET /events (before=head)': await timed('/events?before=head&limit=200'),
  };
  console.log(JSON.stringify(report, null, 2));
});
