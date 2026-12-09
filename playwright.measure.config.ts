import { defineConfig } from '@playwright/test';
import base from './playwright.config.js';

/**
 * First-display measurement (HQ-308, TD-010). Not part of `pnpm test:e2e`: it seeds 100k
 * events and takes minutes. Run: `pnpm build && pnpm exec playwright test -c
 * playwright.measure.config.ts` (Compose services up). Results go to stdout.
 */
export default defineConfig({
  ...base,
  testDir: './e2e/measure',
  testMatch: '*.measure.ts',
  timeout: 30 * 60_000,
});
