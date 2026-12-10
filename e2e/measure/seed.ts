// The built simulator (as the E2E harness uses it); the root project does not depend on it.
import { generateLoad } from '../../packages/simulator/dist/index.js';
import { expect } from '@playwright/test';
import { API_PORT, type RunningApi } from '../harness.js';

const API = `http://127.0.0.1:${API_PORT}`;

/** API settings for seeding: no rate limit, and no gap records from cut runs. */
export const SEED_SETTINGS = {
  INGEST_RATE_EVENTS_PER_SECOND: '1000000',
  INGEST_RATE_BURST_EVENTS: '1000000',
  // Cutting the generated runs leaves sequence holes: keep gap records out of the measure.
  GAP_GRACE_MS: '3600000',
};

/** Sends `total` simulator load events in 500-event batches; returns the connection. */
export async function seedEvents(api: RunningApi, total: number) {
  const connection = await api.register();
  const seedStart = Date.now();
  let sent = 0;
  let seed = 1;
  while (sent < total) {
    const events = generateLoad({ runs: 40, seed }).slice(0, total - sent);
    seed += 40;
    for (let i = 0; i < events.length; i += 500) {
      const batch = events.slice(i, i + 500);
      // 503 means the workspace lock is busy (HQ-113): wait as told and send again.
      for (let attempt = 0; ; attempt += 1) {
        const response = await fetch(`${API}/events`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${connection.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ events: batch }),
        });
        if (response.status === 503 && attempt < 20) {
          const wait = Number(response.headers.get('retry-after') ?? '1') * 1000;
          await new Promise((resolve) => setTimeout(resolve, wait));
          continue;
        }
        expect(response.status).toBe(200);
        break;
      }
      sent += batch.length;
      if (sent % 10_000 === 0) console.log(`seeded ${sent}`);
    }
  }
  console.log(`seeded ${sent} events in ${Math.round((Date.now() - seedStart) / 1000)} s`);
  return connection;
}
