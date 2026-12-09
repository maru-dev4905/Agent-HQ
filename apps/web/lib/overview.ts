import type { AgentView, ConnectionView, TaskView } from '@agent-hq/contracts';
import { AGENT_STATUSES, isStale } from './status';

/**
 * Overview numbers (HQ-304). Every number is counted from the read models exactly as the
 * Query API returns them, so the dashboard and the API always agree (M3 exit condition 5).
 * Nothing is inferred: "active" is a fixed set of reported statuses, and an agent with no
 * news is counted under what it last reported (or `unknown`), never as idle.
 */

/**
 * Statuses that count as active: the agent reported it is there and can work. An agent we have
 * not heard from for longer than the stale threshold is NOT active, whatever it last said.
 */
export const ACTIVE_STATUSES = new Set(['connected', 'working', 'waiting', 'idle']);

export interface Overview {
  agents: number;
  active: number;
  unknown: number;
  stale: number;
  /** Count per shown status, display order first, then unexpected values as they come. */
  byStatus: [status: string, count: number][];
  failedTasks: number;
  connections: number;
  /** Count per connection status, in order of first appearance. */
  connectionsByStatus: [status: string, count: number][];
}

function countBy(values: string[], order: string[] = []): [string, number][] {
  const counts = new Map<string, number>(order.map((key) => [key, 0]));
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()];
}

export function overview(input: {
  agents: AgentView[];
  tasks: TaskView[];
  connections: ConnectionView[];
  staleThresholdMs: number;
  now: number;
}): Overview {
  const statuses = input.agents.map((a) => a.observedStatus);
  return {
    agents: input.agents.length,
    active: input.agents.filter(
      (a) =>
        ACTIVE_STATUSES.has(a.observedStatus) &&
        !isStale(a.lastReceivedAt, input.staleThresholdMs, input.now),
    ).length,
    unknown: statuses.filter((s) => s === 'unknown').length,
    stale: input.agents.filter((a) => isStale(a.lastReceivedAt, input.staleThresholdMs, input.now))
      .length,
    byStatus: countBy(statuses, AGENT_STATUSES),
    failedTasks: input.tasks.filter((t) => t.status === 'failed').length,
    connections: input.connections.length,
    connectionsByStatus: countBy(input.connections.map((c) => c.status)),
  };
}
