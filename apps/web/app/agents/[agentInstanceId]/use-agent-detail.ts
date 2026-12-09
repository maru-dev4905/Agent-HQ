'use client';

import type { AgentDetail, EventView, ToolCallView } from '@agent-hq/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { browserStreamDeps, parseEvent, throttle } from '../../../lib/stream';
import { API, useWorkspace } from '../../workspace';

export const AGENT_EVENT_LIMIT = 50;
export const AGENT_TOOL_LIMIT = 50;

export interface AgentDetailData {
  detail: AgentDetail | null;
  /** Agent's tool calls, newest change first. */
  toolCalls: ToolCallView[];
  toolCallsTruncated: boolean;
  /** Agent's most recent events, newest first. */
  events: EventView[];
  notFound: boolean;
  error: string | null;
}

const EMPTY: AgentDetailData = {
  detail: null,
  toolCalls: [],
  toolCallsTruncated: false,
  events: [],
  notFound: false,
  error: null,
};

async function get(path: string): Promise<Response> {
  return fetch(`${API}${path}`, { cache: 'no-store' });
}

async function json(path: string): Promise<unknown> {
  const response = await get(path);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

/** Boundary check: the lists the page iterates must be arrays (as in the workspace loader). */
function list<T>(body: unknown, key: string): T[] {
  const value = (body as Record<string, unknown> | null)?.[key];
  if (!Array.isArray(value)) throw new Error(`unexpected response: ${key} is not a list`);
  return value as T[];
}

/**
 * Agent detail, tool calls and recent events of one agent (HQ-305). Refetched, at most every
 * 500 ms and one read at a time, whenever the shared stream delivers something new: the stream
 * stays the single subscription (HQ-304); this only reads.
 */
export function useAgentDetail(agentInstanceId: string): AgentDetailData {
  const { events: live } = useWorkspace();
  const [data, setData] = useState<AgentDetailData>(EMPTY);
  const inFlight = useRef(false);
  const again = useRef(false);
  const active = useRef(true);

  const load = useCallback(() => {
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    const id = encodeURIComponent(agentInstanceId);
    (async () => {
      const response = await get(`/agents/${id}`);
      if (response.status === 404) {
        if (active.current) setData((d) => ({ ...d, detail: null, notFound: true, error: null }));
        return;
      }
      if (!response.ok) throw new Error(`/agents: HTTP ${response.status}`);
      const detail = (await response.json()) as AgentDetail;
      if (typeof detail?.agent?.agentInstanceId !== 'string' || !Array.isArray(detail.children)) {
        throw new Error('unexpected response: agent detail');
      }
      const [tools, page] = await Promise.all([
        json(`/tool-calls?agentInstanceId=${id}&limit=${AGENT_TOOL_LIMIT}`),
        json(`/events?agentInstanceId=${id}&before=head&limit=${AGENT_EVENT_LIMIT}`),
      ]);
      // Events are checked like stream messages; anything malformed is dropped, not shown.
      const events = list<unknown>(page, 'events')
        .map((e) => parseEvent(JSON.stringify(e)))
        .filter((e): e is EventView => e !== null)
        .reverse();
      if (!active.current) return;
      setData({
        detail,
        toolCalls: list<ToolCallView>(tools, 'toolCalls'),
        toolCallsTruncated: (tools as { truncated?: unknown }).truncated === true,
        events,
        notFound: false,
        error: null,
      });
    })()
      .catch((error: unknown) => {
        if (active.current) {
          setData((d) => ({ ...d, error: error instanceof Error ? error.message : String(error) }));
        }
      })
      .finally(() => {
        inFlight.current = false;
        if (again.current) {
          again.current = false;
          load();
        }
      });
  }, [agentInstanceId]);

  const schedule = useRef<ReturnType<typeof throttle> | null>(null);
  useEffect(() => {
    active.current = true;
    // Another agent's page: never show the previous agent's data meanwhile.
    setData(EMPTY);
    const scheduled = throttle(load, 500, browserStreamDeps());
    schedule.current = scheduled;
    load();
    return () => {
      active.current = false;
      scheduled.cancel();
      schedule.current = null;
    };
  }, [load]);

  // Anything new on the stream may concern this agent (its events, children, tool calls).
  const newest = live[0]?.storeSequence;
  useEffect(() => {
    if (newest !== undefined) schedule.current?.();
  }, [newest]);

  return data;
}
