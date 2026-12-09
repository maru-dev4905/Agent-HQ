import type { EventView } from '@agent-hq/contracts';
import { describe, expect, it } from 'vitest';
import { fromRecentPage, olderCursor, withLive, withOlder } from './timeline';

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
});
