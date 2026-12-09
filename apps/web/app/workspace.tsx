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
import { mergeEvents } from '../lib/events';
import { browserStreamDeps, throttle, WorkspaceStream, type StreamState } from '../lib/stream';

/** Same-origin prefix that next.config.ts rewrites to the API (no CORS needed). */
export const API = '/hq-api/workspaces/local';
export const TIMELINE_LIMIT = 200;

export interface ReadModels {
  agents: AgentList;
  tasks: TaskList;
  connections: ConnectionList;
}

export interface WorkspaceData {
  models: ReadModels | null;
  loadError: string | null;
  events: EventView[];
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
  const [events, setEvents] = useState<EventView[]>([]);
  const [stream, setStream] = useState<StreamState>('connecting');
  const [now, setNow] = useState(() => Date.now());
  const streamRef = useRef<WorkspaceStream | undefined>(undefined);

  const inFlight = useRef(false);
  const again = useRef(false);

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
        setEvents((current) => mergeEvents(current, [event], TIMELINE_LIMIT));
        scheduleRefresh();
      },
      onState: setStream,
      onOpen: refresh,
      onInvalid: setLoadError,
    });
    streamRef.current = workspaceStream;
    refresh();
    workspaceStream.start(0n);
    return () => {
      clearInterval(tick);
      scheduleRefresh.cancel();
      workspaceStream.stop();
    };
  }, [refresh]);

  const resetStream = useCallback(() => {
    setEvents([]);
    setModels(null);
    streamRef.current?.reset();
  }, []);

  return (
    <WorkspaceContext.Provider value={{ models, loadError, events, stream, now, resetStream }}>
      {children}
    </WorkspaceContext.Provider>
  );
}
