'use client';

import type { AgentList, ConnectionList, EventView, TaskList } from '@agent-hq/contracts';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { parseEvent } from '../lib/stream';
import {
  emptyTimeline,
  fromRecentPage,
  olderCursor,
  RECENT,
  withLive,
  withOlder,
  type TimelineState,
} from '../lib/timeline';
import { browserStreamDeps, throttle, WorkspaceStream, type StreamState } from '../lib/stream';

/** Same-origin prefix that next.config.ts rewrites to the API (no CORS needed). */
export const API = '/hq-api/workspaces/local';
export const TIMELINE_LIMIT = RECENT;

export interface ReadModels {
  agents: AgentList;
  tasks: TaskList;
  connections: ConnectionList;
}

export interface WorkspaceData {
  models: ReadModels | null;
  loadError: string | null;
  /** Timeline events, newest first: the recent window plus older pages read on demand. */
  events: EventView[];
  /** There are older events than the oldest held (HQ-308). */
  hasOlder: boolean;
  loadingOlder: boolean;
  loadOlder: () => void;
  stream: StreamState;
  /** Clock for derived, time-based display (stale); ticks every 10 s. */
  now: number;
  resetStream: () => void;
}

const WorkspaceContext = createContext<WorkspaceData | null>(null);

/** The workspace data of the current page (inside `WorkspaceProvider`). */
export function useWorkspace(): WorkspaceData {
  const value = useContext(WorkspaceContext);
  if (value === null) throw new Error('useWorkspace outside WorkspaceProvider');
  return value;
}

async function getJson(path: string): Promise<unknown> {
  const response = await fetch(`${API}${path}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

/**
 * Boundary check of the read-model responses: the lists the view iterates must be arrays.
 * A malformed answer is reported like a failed request and the last good view is kept.
 */
/** An event page (`GET …/events`), its events checked like stream messages. */
async function eventPage(query: string): Promise<{ events: EventView[]; headCursor: string }> {
  const body = (await getJson(`/events?${query}`)) as Record<string, unknown> | null;
  const raw = body?.['events'];
  const head = body?.['headCursor'];
  if (!Array.isArray(raw) || typeof head !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(head)) {
    throw new Error('unexpected response: event page');
  }
  const events = raw.map((e) => parseEvent(JSON.stringify(e)));
  if (events.some((e) => e === null)) throw new Error('unexpected response: event page');
  return { events: events as EventView[], headCursor: head };
}

function listOf<T>(body: unknown, key: string): T {
  const value = (body as Record<string, unknown> | null)?.[key];
  if (!Array.isArray(value)) throw new Error(`unexpected response: ${key} is not a list`);
  return body as T;
}

/**
 * Holds ONE stream and the read models for every page (HQ-304). It lives in the root layout,
 * which Next.js keeps mounted across client-side navigation, so moving between pages neither
 * reopens the stream nor loses what was received.
 */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [models, setModels] = useState<ReadModels | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<TimelineState>(emptyTimeline);
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [stream, setStream] = useState<StreamState>('connecting');
  const [now, setNow] = useState(() => Date.now());
  const streamRef = useRef<WorkspaceStream | undefined>(undefined);

  const inFlight = useRef(false);
  const again = useRef(false);
  const olderInFlight = useRef(false);
  const startRecentRef = useRef<() => () => void>(() => () => undefined);
  const stopRecentRef = useRef<() => void>(() => undefined);

  /**
   * HQ-308 (TD-010): show the most recent events first, then stream from `headCursor` — the
   * contract guarantees nothing is missed or repeated between the page and the stream. A
   * failed read is retried with backoff. Returns a function that cancels a pending start.
   */
  const startFromRecent = useCallback((target: WorkspaceStream) => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (n: number) => {
      eventPage(`before=head&limit=${RECENT}`)
        .then(({ events, headCursor }) => {
          if (cancelled) return;
          setTimeline(fromRecentPage(events));
          target.restart(BigInt(headCursor));
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          setStream('reconnecting');
          setLoadError(error instanceof Error ? error.message : String(error));
          timer = setTimeout(() => attempt(n + 1), Math.min(30_000, 1000 * 2 ** n));
        });
    };
    attempt(0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  // One read at a time: a refresh asked for meanwhile runs once when it ends. Slow answers
  // are therefore always applied, and an older answer can never overwrite a newer one.
  const refresh = useCallback(() => {
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    Promise.all([getJson('/agents'), getJson('/tasks'), getJson('/connections')])
      .then(([agents, tasks, connections]) => {
        setModels({
          agents: listOf<AgentList>(agents, 'agents'),
          tasks: listOf<TaskList>(tasks, 'tasks'),
          connections: listOf<ConnectionList>(connections, 'connections'),
        });
        setLoadError(null);
      })
      .catch((error: unknown) =>
        setLoadError(error instanceof Error ? error.message : String(error)),
      )
      .finally(() => {
        inFlight.current = false;
        if (again.current) {
          again.current = false;
          refresh();
        }
      });
  }, []);

  useEffect(() => {
    // Stale is a function of time: re-evaluate it even when nothing arrives.
    const tick = setInterval(() => setNow(Date.now()), 10_000);
    const deps = browserStreamDeps();
    // Read models change with every event: refresh at most every 500 ms during bursts.
    const scheduleRefresh = throttle(refresh, 500, deps);
    const workspaceStream = new WorkspaceStream(API, deps, {
      onEvent: (event) => {
        setTimeline((current) => withLive(current, event));
        scheduleRefresh();
      },
      onState: setStream,
      onOpen: refresh,
      onInvalid: setLoadError,
    });
    streamRef.current = workspaceStream;
    refresh();
    const stopRecent = startFromRecent(workspaceStream);
    startRecentRef.current = () => startFromRecent(workspaceStream);
    return () => {
      clearInterval(tick);
      scheduleRefresh.cancel();
      stopRecent();
      stopRecentRef.current();
      workspaceStream.stop();
    };
  }, [refresh, startFromRecent]);

  const resetStream = useCallback(() => {
    setTimeline(emptyTimeline());
    setModels(null);
    stopRecentRef.current();
    stopRecentRef.current = startRecentRef.current();
  }, []);

  const loadOlder = useCallback(() => {
    const cursor = olderCursor(timelineRef.current);
    if (cursor === null || olderInFlight.current) return;
    olderInFlight.current = true;
    setLoadingOlder(true);
    eventPage(`before=${cursor}&limit=${RECENT}`)
      .then(({ events }) => setTimeline((current) => withOlder(current, events)))
      .catch((error: unknown) =>
        setLoadError(error instanceof Error ? error.message : String(error)),
      )
      .finally(() => {
        olderInFlight.current = false;
        setLoadingOlder(false);
      });
  }, []);

  return (
    <WorkspaceContext.Provider
      value={{
        models,
        loadError,
        events: timeline.events,
        hasOlder: olderCursor(timeline) !== null,
        loadingOlder,
        loadOlder,
        stream,
        now,
        resetStream,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}
