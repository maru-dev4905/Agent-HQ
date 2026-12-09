// The built simulator (as the E2E harness uses it); the root project does not depend on it.
import { generateLoad } from '../../packages/simulator/dist/index.js';
import { expect, test } from '@playwright/test';
import { API_PORT, startApi, stopApi } from '../harness.js';

/**
 * TD-010 / HQ-308: time from opening the dashboard until its timeline shows the newest event
 * of a 100k-event log. The newest event is recognised by its Developer Mode link (`#n`).
 */
const TOTAL = Number(process.env['MEASURE_EVENTS'] ?? 100_000);
const TRIALS = 3;
const API = `http://127.0.0.1:${API_PORT}`;

test.afterAll(async () => {
  await stopApi();
});

test(`first display with ${TOTAL} events`, async ({ browser }) => {
  const api = await startApi({
    INGEST_RATE_EVENTS_PER_SECOND: '1000000',
    INGEST_RATE_BURST_EVENTS: '1000000',
    // Cutting the generated runs leaves sequence holes: keep gap records out of the measure.
    GAP_GRACE_MS: '3600000',
  });
  const connection = await api.register();
  const seedStart = Date.now();
  let sent = 0;
  let seed = 1;
  while (sent < TOTAL) {
    const events = generateLoad({ runs: 40, seed }).slice(0, TOTAL - sent);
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
  const head = (
    (await (await fetch(`${API}/workspaces/local/events?before=head&limit=1`)).json()) as {
      headCursor: string;
    }
  ).headCursor;
  console.log(
    `seeded ${sent} events in ${Math.round((Date.now() - seedStart) / 1000)} s, head ${head}`,
  );

  const results: number[] = [];
  for (let trial = 0; trial < TRIALS; trial += 1) {
    const context = await browser.newContext();
    await context.addInitScript({
      content: "localStorage.setItem('agent-hq:developer-mode', 'on');",
    });
    const page = await context.newPage();
    const started = Date.now();
    await page.goto('/');
    await expect(page.locator('a.evidence', { hasText: `#${head}` }).first()).toBeVisible({
      timeout: 25 * 60_000,
    });
    results.push(Date.now() - started);
    await context.close();
  }
  console.log(`first display (ms): ${results.join(', ')}`);
});
