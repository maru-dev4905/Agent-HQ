import { test } from '@playwright/test';
import { API_PORT, startApi, stopApi } from '../harness.js';
import { SEED_SETTINGS, seedEvents } from './seed.js';

/**
 * TD-013 / HQ-312: Query API response times on a 100k-event log (sessions, session-scoped
 * event pages and tool calls, agent list and detail). Reports p50 / p95 of 10 calls each.
 */
const TOTAL = Number(process.env['MEASURE_EVENTS'] ?? 100_000);
const SAMPLES = 10;
const BASE = `http://127.0.0.1:${API_PORT}/workspaces/local`;

test.afterAll(async () => {
  await stopApi();
});

async function timed(path: string): Promise<{ p50: number; p95: number; status: number }> {
  const samples: number[] = [];
  let status = 0;
  for (let i = 0; i < SAMPLES; i += 1) {
    const started = performance.now();
    const response = await fetch(`${BASE}${path}`);
    await response.arrayBuffer();
    status = response.status;
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  const at = (q: number) =>
    Math.round(samples[Math.min(samples.length - 1, Math.floor(q * samples.length))]!);
  return { p50: at(0.5), p95: at(0.95), status };
}

test(`query API response times with ${TOTAL} events`, async () => {
  const api = await startApi(SEED_SETTINGS);
  await seedEvents(api, TOTAL);
  const sessions = (await (await fetch(`${BASE}/sessions?limit=200`)).json()) as {
    sessions: {
      connectionId: string;
      externalSessionId: string;
      mainAgentInstanceId: string | null;
    }[];
  };
  const mid = sessions.sessions[Math.floor(sessions.sessions.length / 2)]!;
  const scope = `connectionId=${mid.connectionId}&externalSessionId=${encodeURIComponent(mid.externalSessionId)}`;
  const agent = mid.mainAgentInstanceId!;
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
