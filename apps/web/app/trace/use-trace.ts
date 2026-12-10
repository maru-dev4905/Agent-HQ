'use client';

import type { EventView, SessionSummary, ToolCallView } from '@agent-hq/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { browserStreamDeps, parseEvent, throttle } from '../../lib/stream';
import { API, useWorkspace } from '../workspace';

const PAGE = 500;
/** Longest session read at once (pages × PAGE events); beyond it the trace says so. */
export const MAX_PAGES = 20;
export const SESSION_LIMIT = 50;

export interface SessionRef {
  connectionId: string;
  externalSessionId: string;
}

async function json(path: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${API}${path}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${path.split('?')[0]}: HTTP ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

function array(body: Record<string, unknown>, key: string): unknown[] {
  const value = body[key];
  if (!Array.isArray(value)) throw new Error(`unexpected response: ${key} is not a list`);
  return value;
}

const isString = (v: unknown) => typeof v === 'string';
const isSession = (v: unknown): v is SessionSummary =>
  typeof v === 'object' &&
  v !== null &&
  isString((v as SessionRef).connectionId) &&
  isString((v as SessionRef).externalSessionId);
const isToolCall = (v: unknown): v is ToolCallView => {
  const c = v as Record<string, unknown> | null;
  return (
    typeof c === 'object' &&
    c !== null &&
    ['connectionId', 'externalToolCallId', 'toolName', 'status', 'agentInstanceId'].every((k) =>
      isString(c[k]),
    )
  );
};

/** Generation-guarded, one-at-a-time loader re-run (throttled) on stream activity. */
function useLoader<T>(
  key: string,
  read: () => Promise<T>,
  relevant: (event: EventView) => boolean,
  /** Least time between re-reads while events keep coming. */
  intervalMs = 1000,
): { value: T | null; error: string | null } {
  const { events: live } = useWorkspace();
  const [state, setState] = useState<{ value: T | null; error: string | null }>({
    value: null,
    error: null,
  });
  const generation = useRef(0);
  const inFlight = useRef(false);
  const again = useRef(false);
  const readRef = useRef(read);
  readRef.current = read;

  const load = useCallback(() => {
    const mine = generation.current;
    const current = () => generation.current === mine;
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    readRef
      .current()
      .then((value) => {
        if (current()) setState({ value, error: null });
      })
      .catch((error: unknown) => {
        if (current()) {
          setState((s) => ({
            ...s,
            error: error instanceof Error ? error.message : String(error),
          }));
        }
      })
      .finally(() => {
        if (!current()) return;
        inFlight.current = false;
        if (again.current) {
          again.current = false;
          load();
        }
      });
  }, []);

  const schedule = useRef<ReturnType<typeof throttle> | null>(null);
  useEffect(() => {
    generation.current += 1;
    inFlight.current = false;
    again.current = false;
    setState({ value: null, error: null });
    const scheduled = throttle(load, intervalMs, browserStreamDeps());
    schedule.current = scheduled;
    load();
    return () => {
      generation.current += 1;
      scheduled.cancel();
      schedule.current = null;
    };
  }, [key, load, intervalMs]);

  // Every event that arrived since the last check, not only the newest (a reconnect can
  // deliver many at once).
  const relevantRef = useRef(relevant);
  relevantRef.current = relevant;
  const seen = useRef<string | null>(null);
  useEffect(() => {
    const last = seen.current;
    seen.current = live[0]?.storeSequence ?? last;
    if (last === null) return;
    const fresh = live.filter((e) => BigInt(e.storeSequence) > BigInt(last));
    if (fresh.some((e) => relevantRef.current(e))) schedule.current?.();
  }, [live]);

  return state;
}

/** Recent sessions of the workspace (HQ-302). */
export function useSessions() {
  return useLoader(
    'sessions',
    async () => {
      const body = await json(`/sessions?limit=${SESSION_LIMIT}`);
      return {
        sessions: array(body, 'sessions').filter(isSession),
        truncated: body['truncated'] === true,
      };
    },
    () => true,
    // The session list aggregates the whole log (p50 ~0.27 s at 100k events, TD-013): every
    // 5 s at most while events keep coming is enough to show new and ended sessions.
    5000,
  );
}

export interface SessionData {
  events: EventView[];
  toolCalls: ToolCallView[];
  /** The session has more events than one read takes, or more tool calls than one page. */
  truncated: boolean;
}

/** All events (up to MAX_PAGES pages) and tool calls of one session. */
export function useSessionData(session: SessionRef | null) {
  const key =
    session === null ? '' : JSON.stringify([session.connectionId, session.externalSessionId]);
  return useLoader<SessionData | null>(
    key,
    async () => {
      if (session === null) return null;
      const scope =
        `connectionId=${encodeURIComponent(session.connectionId)}` +
        `&externalSessionId=${encodeURIComponent(session.externalSessionId)}`;
      const events: EventView[] = [];
      let after = '0';
      let truncated = false;
      for (let page = 0; ; page += 1) {
        if (page === MAX_PAGES) {
          truncated = true;
          break;
        }
        const body = await json(`/events?${scope}&after=${after}&limit=${PAGE}`);
        const raw = array(body, 'events');
        events.push(
          ...raw
            .map((e) => parseEvent(JSON.stringify(e)))
            .filter((e): e is EventView => e !== null),
        );
        const next = body['nextCursor'];
        // A short page (before dropping malformed entries) is the end of the session.
        if (raw.length < PAGE || !isString(next)) break;
        after = next;
      }
      const tools = await json(`/tool-calls?${scope}&limit=500`);
      return {
        events,
        toolCalls: array(tools, 'toolCalls').filter(isToolCall),
        truncated: truncated || tools['truncated'] === true,
      };
    },
    // Only events of this session (or HQ's gap records for it) change the trace.
    (event) =>
      session !== null &&
      event.connectionId === session.connectionId &&
      event.source['externalSessionId'] === session.externalSessionId,
  );
}
