import type { EventView } from '@agent-hq/contracts';
import { mergeEvents } from './events';

/**
 * Dashboard timeline state (HQ-308, TD-010). The page starts from the most recent events
 * (`before=head`) and the stream continues from `headCursor`; older events are read on demand
 * with `before=<oldest held>`. Newest first, no duplicates (by storeSequence).
 */
export interface TimelineState {
  events: EventView[];
  /** Most events kept: the recent window plus everything the user asked to load. */
  keep: number;
  /** storeSequence of the oldest event of the log, once a short page showed it ('' = empty). */
  start: string | null;
}

export const RECENT = 200;
/** Most events held even after loading older pages (TD-014: a long-open tab stays bounded). */
export const MAX_KEEP = 50_000;

export const emptyTimeline = (): TimelineState => ({ events: [], keep: RECENT, start: null });

/** The first (most recent) page: events oldest → newest, as the API returns them. */
export function fromRecentPage(page: EventView[], limit = RECENT): TimelineState {
  const events = [...page].reverse();
  const reachedStart = page.length < limit;
  return {
    events,
    keep: Math.max(RECENT, events.length),
    start: reachedStart ? (events.at(-1)?.storeSequence ?? '') : null,
  };
}

/**
 * A live event from the stream. The default window stays at RECENT events (the oldest falls
 * out, still reachable through "older"); once the user has read older pages, the history they
 * asked for is kept and the window grows with live events.
 */
export function withLive(state: TimelineState, event: EventView): TimelineState {
  const expanded = state.keep > RECENT;
  const keep = expanded ? Math.min(MAX_KEEP, state.keep + 1) : state.keep;
  const events = mergeEvents(state.events, [event], keep);
  if (events === state.events) return state;
  // The log was empty when the page opened: its first live event is the start of the log.
  const start = state.start === '' ? (events.at(-1)?.storeSequence ?? '') : state.start;
  return { events, keep, start };
}

/**
 * Called when an older page is requested: from now on nothing held is dropped, so the
 * requested cursor stays the oldest event until the page arrives (no hole can open).
 */
export function expand(state: TimelineState): TimelineState {
  const keep = Math.min(MAX_KEEP, Math.max(state.keep, state.events.length) + 1);
  return keep === state.keep ? state : { ...state, keep };
}

/** Cursor for the next older page, or null when there is nothing older. */
export function olderCursor(state: TimelineState): string | null {
  const oldest = state.events.at(-1);
  if (oldest === undefined) return null;
  // At the cap an older page would be trimmed right away: no more reading back (see `capped`).
  if (state.events.length >= MAX_KEEP) return null;
  if (state.start !== null && (state.start === '' || state.start === oldest.storeSequence)) {
    return null;
  }
  return oldest.storeSequence;
}

/** An older page (oldest → newest, as returned) appended below what is held. */
export function withOlder(state: TimelineState, page: EventView[], limit = RECENT): TimelineState {
  const keep = Math.min(MAX_KEEP, state.keep + page.length);
  const events = mergeEvents(state.events, page, keep);
  // The start is reached only if the short page's oldest event is still held (at MAX_KEEP the
  // oldest events are trimmed again and stay reachable).
  const oldest = events.at(-1)?.storeSequence ?? '';
  const reached = page.length < limit && (page.length === 0 || page[0]!.storeSequence === oldest);
  return { events, keep, start: reached ? oldest : state.start };
}

/** The history is at MAX_KEEP and older events exist: say so instead of offering more. */
export function capped(state: TimelineState): boolean {
  const oldest = state.events.at(-1);
  return (
    state.events.length >= MAX_KEEP &&
    oldest !== undefined &&
    !(state.start !== null && (state.start === '' || state.start === oldest.storeSequence))
  );
}
