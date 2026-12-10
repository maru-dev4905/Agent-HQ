import type { EventView } from '@agent-hq/contracts';
import { describe, expect, it } from 'vitest';
import {
  capped,
  expand,
  fromRecentPage,
  MAX_KEEP,
  olderCursor,
  withLive,
  withOlder,
} from './timeline';

const ev = (n: number) => ({ storeSequence: String(n), type: 't' }) as EventView;
/** Events a..b ascending, as the API returns a page. */
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => ev(a + i));
const seqs = (events: EventView[]) => events.map((e) => Number(e.storeSequence));

describe('timeline paging (HQ-308)', () => {
  it('reads backward page by page to the start with no gap and no duplicate', () => {
    // A log of 1..450; pages of 200.
    const log = range(1, 450);
    const before = (cursor: number) =>
      log.filter((e) => Number(e.storeSequence) < cursor).slice(-200);
    let state = fromRecentPage(before(451));
    expect(seqs(state.events)).toEqual(seqs(range(251, 450)).reverse());
    let cursor = olderCursor(state);
    let pages = 0;
    while (cursor !== null) {
      state = withOlder(state, before(Number(cursor)));
      cursor = olderCursor(state);
      pages += 1;
    }
    expect(pages).toBe(2);
    expect(seqs(state.events)).toEqual(seqs(range(1, 450)).reverse());
  });

  it('knows a short first page is the whole log', () => {
    const state = fromRecentPage(range(1, 5));
    expect(olderCursor(state)).toBeNull();
    expect(olderCursor(fromRecentPage([]))).toBeNull();
  });

  it('keeps live events on top and drops the oldest beyond the window, then reads them again', () => {
    let state = fromRecentPage(range(1, 200)); // full page: there may be more (there is not)
    state = withLive(state, ev(201));
    expect(state.events).toHaveLength(200);
    expect(seqs(state.events)[0]).toBe(201);
    expect(olderCursor(state)).toBe('2'); // 1 fell out of the window: still reachable
    state = withOlder(state, [ev(1)]);
    expect(seqs(state.events).at(-1)).toBe(1);
    expect(olderCursor(state)).toBeNull();
    // A repeated live event changes nothing.
    expect(withLive(state, ev(201))).toBe(state);
  });

  it('keeps the history the user loaded when live events arrive', () => {
    let state = fromRecentPage(range(51, 250));
    state = withOlder(state, range(1, 50));
    expect(state.events).toHaveLength(250);
    state = withLive(state, ev(251));
    expect(state.events).toHaveLength(251);
    expect(seqs(state.events).at(-1)).toBe(1);
  });

  it('started on an empty log, events pushed out of the window can still be read again', () => {
    let state = fromRecentPage([]);
    for (let n = 1; n <= 201; n += 1) state = withLive(state, ev(n));
    expect(state.events).toHaveLength(200);
    expect(olderCursor(state)).toBe('2');
    state = withOlder(state, [ev(1)]);
    expect(olderCursor(state)).toBeNull();
  });

  it('a live event during an older request cannot open a hole', () => {
    let state = fromRecentPage(range(101, 300)); // window full, oldest 101
    const cursor = olderCursor(state);
    state = expand(state); // request sent
    state = withLive(state, ev(301)); // arrives before the answer
    expect(olderCursor(state)).toBe(cursor);
    state = withOlder(state, range(1, 100));
    expect(seqs(state.events)).toEqual(seqs(range(1, 301)).reverse());
  });

  it('stays bounded at MAX_KEEP and keeps the trimmed past reachable (TD-014)', () => {
    // Expanded and full: MAX_KEEP events held, newest MAX_KEEP * 2.
    const full = {
      events: Array.from({ length: MAX_KEEP }, (_, i) => ev(MAX_KEEP * 2 - i)),
      keep: MAX_KEEP,
      start: null,
    };
    expect(withLive(full, ev(MAX_KEEP * 2 + 1)).events).toHaveLength(MAX_KEEP);
    // At the cap there is no reading back (it would be trimmed at once); the page says so.
    expect(olderCursor(full)).toBeNull();
    expect(capped(full)).toBe(true);
    // A short older page that is trimmed right away does not claim the start of the log.
    const trimmed = withOlder(full, [ev(1)]);
    expect(trimmed.events).toHaveLength(MAX_KEEP);
    expect(trimmed.start).toBeNull();
    // Below the cap with the start reached: nothing more, not capped.
    expect(capped(fromRecentPage([ev(1)]))).toBe(false);
  });
});
