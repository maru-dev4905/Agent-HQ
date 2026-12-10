import { expect, test } from '@playwright/test';
import { API_PORT, startApi, stopApi } from '../harness.js';
import { SEED_SETTINGS, seedEvents } from './seed.js';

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
  const api = await startApi(SEED_SETTINGS);
  await seedEvents(api, TOTAL);
  const head = (
    (await (await fetch(`${API}/workspaces/local/events?before=head&limit=1`)).json()) as {
      headCursor: string;
    }
  ).headCursor;
  console.log(`head ${head}`);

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
