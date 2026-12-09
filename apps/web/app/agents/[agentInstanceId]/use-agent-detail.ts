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

const isString = (v: unknown) => typeof v === 'string';

/** Minimal boundary check of the detail answer: fields the page reads as text or keys. */
function checkDetail(body: unknown): AgentDetail {
  const detail = body as AgentDetail | null;
  const agentOk = (a: unknown) =>
    typeof a === 'object' &&
    a !== null &&
    isString((a as { agentInstanceId?: unknown }).agentInstanceId) &&
    isString((a as { observedStatus?: unknown }).observedStatus);
  if (
    !agentOk(detail?.agent) ||
    !(detail?.parent === null || agentOk(detail?.parent)) ||
    !Array.isArray(detail?.children) ||
    !detail.children.every(agentOk)
  ) {
    throw new Error('unexpected response: agent detail');
  }
  return detail;
}

/** A tool call row the page can render; malformed rows are dropped. */
function isToolCall(value: unknown): value is ToolCallView {
  const call = value as Record<string, unknown> | null;
  return (
    typeof call === 'object' &&
    call !== null &&
    ['connectionId', 'externalToolCallId', 'toolName', 'status'].every((k) => isString(call[k]))
  );
}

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
  /**
   * One generation per agent page (effect run). A response, an error or a queued re-read of
   * an older generation is dropped, so a slow answer for agent A can never land on B's page.
   */
  const generation = useRef(0);
  const inFlight = useRef(false);
  const again = useRef(false);
  const connectionId = useRef<string | null>(null);

  const load = useCallback(() => {
    const mine = generation.current;
    const current = () => generation.current === mine;
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    const id = encodeURIComponent(agentInstanceId);
    (async () => {
      const response = await get(`/agents/${id}`);
      if (response.status === 404) {
        if (current()) setData({ ...EMPTY, notFound: true });
        return;
      }
      if (!response.ok) throw new Error(`/agents: HTTP ${response.status}`);
      const detail = checkDetail(await response.json());
      const [tools, page] = await Promise.all([
        json(`/tool-calls?agentInstanceId=${id}&limit=${AGENT_TOOL_LIMIT}`),
        json(`/events?agentInstanceId=${id}&before=head&limit=${AGENT_EVENT_LIMIT}`),
      ]);
      // Events are checked like stream messages; anything malformed is dropped, not shown.
      const events = list<unknown>(page, 'events')
        .map((e) => parseEvent(JSON.stringify(e)))
        .filter((e): e is EventView => e !== null)
        .reverse();
      if (!current()) return;
      connectionId.current = detail.agent.connectionId;
      setData({
        detail,
        toolCalls: list<unknown>(tools, 'toolCalls').filter(isToolCall),
        toolCallsTruncated: (tools as { truncated?: unknown }).truncated === true,
        events,
        notFound: false,
        error: null,
      });
    })()
      .catch((error: unknown) => {
        if (current()) {
          setData((d) => ({ ...d, error: error instanceof Error ? error.message : String(error) }));
        }
      })
      .finally(() => {
        if (!current()) return; // the new generation reset the flags already
        inFlight.current = false;
        if (again.current) {
          again.current = false;
          load();
        }
      });
  }, [agentInstanceId]);

  const schedule = useRef<ReturnType<typeof throttle> | null>(null);
  useEffect(() => {
    generation.current += 1;
    inFlight.current = false;
    again.current = false;
    connectionId.current = null;
    // Another agent's page: never show the previous agent's data meanwhile.
    setData(EMPTY);
    const scheduled = throttle(load, 500, browserStreamDeps());
    schedule.current = scheduled;
    load();
    return () => {
      generation.current += 1; // drops whatever is still in flight
      scheduled.cancel();
      schedule.current = null;
    };
  }, [load]);

  // New events of this agent's connection may concern it (its events, children, tool calls).
  const newest = live[0];
  useEffect(() => {
    if (newest === undefined) return;
    if (connectionId.current === null || newest.connectionId === connectionId.current) {
      schedule.current?.();
    }
  }, [newest]);

  return data;
}
