import type { EventView, ToolCallView } from '@agent-hq/contracts';

/**
 * Trace of one session (HQ-306). Spans are computed in the browser from the session's events
 * and its tool calls; the server adds no aggregation (M3 "Trace 데이터 결정"):
 * - agent span: its first event until its last `agent.completed` / `agent.failed` /
 *   `agent.disconnected`, if nothing of the agent came after that; otherwise still open;
 * - task span: its first event until `task.completed` / `task.failed` (same rule);
 * - tool span: the tool call read model's start and end;
 * - gap: each missing range once, placed where the hole is (projector order).
 * Open spans are never closed by guessing: they stay open (shown as "끝나지 않음").
 */

export type SpanKind = 'agent' | 'task' | 'tool' | 'gap';

export interface TraceRow {
  kind: SpanKind;
  key: string;
  depth: number;
  label: string;
  /** Agent / task / tool status as reported, or `gap`. */
  status: string;
  /** Epoch ms (source time); null when the start was never observed. */
  start: number | null;
  /** Epoch ms; null while the span is open (no end observed). */
  end: number | null;
  /** Runtime-reported duration (tool calls only). */
  reportedDurationMs: number | null;
  agentInstanceId: string | null;
  /** Label of the enclosing agent row, for readers that do not see indentation. */
  parent: string | null;
  /**
   * `storeSequence` of the event behind the row (HQ-307): the latest status event of an agent
   * or task (projector order), the last stored change of a tool call (not necessarily the one
   * that set its status), the gap record itself.
   */
  evidence: string | null;
}

export interface Trace {
  rows: TraceRow[];
  /** Time range of the whole trace (epoch ms), for drawing bars. */
  from: number;
  to: number;
}

const HQ = 'hq';
const AGENT_END = new Set(['agent.completed', 'agent.failed', 'agent.disconnected']);
const TASK_END = new Set(['task.completed', 'task.failed']);

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const seq = (e: EventView): number | null => {
  const s = (e as { sequence?: unknown }).sequence;
  return typeof s === 'number' ? s : null;
};

const sessionOf = (e: EventView): string | null => str(e.source['externalSessionId']);

/**
 * Projector order (apps/api `isNewer`): occurredAt, then session, then sequence (a missing
 * session or sequence first), then idempotency key.
 */
export function compareEvents(a: EventView, b: EventView): number {
  const t = Date.parse(a.occurredAt) - Date.parse(b.occurredAt);
  if (t !== 0) return t;
  const ga = sessionOf(a);
  const gb = sessionOf(b);
  if (ga !== gb) {
    if (ga === null) return -1;
    if (gb === null) return 1;
    return ga < gb ? -1 : 1;
  }
  const sa = seq(a);
  const sb = seq(b);
  if (sa !== sb) {
    if (sa === null) return -1;
    if (sb === null) return 1;
    return sa - sb;
  }
  return a.idempotencyKey < b.idempotencyKey ? -1 : a.idempotencyKey > b.idempotencyKey ? 1 : 0;
}

const isHqGap = (e: EventView) => e.type === 'event.gap.detected' && e.source['adapterId'] === HQ;

interface AgentAcc {
  id: string;
  externalAgentId: string | null;
  name: string | null;
  parentExternalAgentId: string | null;
  start: number;
  end: number | null;
  lastStatus: string;
  evidence: string | null;
}

function agentStatusOf(type: string, payload: Record<string, unknown>): string | null {
  switch (type) {
    case 'agent.connected':
    case 'agent.started':
      return 'connected';
    case 'agent.status.changed':
      return str(payload['status']);
    case 'agent.completed':
      return 'idle';
    case 'agent.failed':
      return 'failed';
    case 'agent.disconnected':
      return 'disconnected';
    default:
      return null;
  }
}

function taskStatusOf(type: string): string | null {
  switch (type) {
    case 'task.created':
      return 'queued';
    case 'task.started':
      return 'running';
    case 'task.completed':
      return 'succeeded';
    case 'task.failed':
      return 'failed';
    default:
      return null;
  }
}

export function buildTrace(input: {
  events: EventView[];
  toolCalls: ToolCallView[];
  /** Status shown elsewhere for an agent (read model), preferred over what events say. */
  agentStatus?: Map<string, string>;
}): Trace {
  const events = [...input.events].sort(compareEvents);
  const agents = new Map<string, AgentAcc>();
  const tasks = new Map<
    string,
    {
      id: string;
      owner: string | null;
      title: string | null;
      start: number;
      end: number | null;
      status: string;
      evidence: string;
    }
  >();
  const gaps = new Map<
    string,
    {
      key: string;
      at: number;
      label: string;
      agent: string | null;
      affected: Set<string>;
      evidence: string;
    }
  >();

  for (const event of events) {
    const at = Date.parse(event.occurredAt);
    if (event.type === 'event.gap.detected') {
      const from = event.payload['fromSequence'];
      const to = event.payload['toSequence'];
      const range = typeof from === 'number' && typeof to === 'number' ? `${from}–${to}` : null;
      // HQ writes one record per affected agent: one gap per range. Source-side gaps
      // (e.g. quarantined events) are kept one per event.
      const key = isHqGap(event) && range !== null ? `hq:${range}` : `src:${event.id}`;
      if (!gaps.has(key)) {
        const reason = str(event.payload['reason']);
        gaps.set(key, {
          key,
          at,
          label: range !== null ? `sequence ${range} 누락` : (reason ?? '이벤트 누락'),
          agent: null,
          affected: new Set(),
          evidence: event.storeSequence,
        });
      }
      if (event.agentInstanceId !== undefined) gaps.get(key)!.affected.add(event.agentInstanceId);
      // A gap is not news from the agent: it neither opens nor closes its span.
      continue;
    }
    const id = event.agentInstanceId;
    if (id !== undefined) {
      let agent = agents.get(id);
      if (agent === undefined) {
        agent = {
          id,
          externalAgentId: str(event.source['externalAgentId']),
          name: null,
          parentExternalAgentId: null,
          start: at,
          end: null,
          lastStatus: 'unknown',
          evidence: null,
        };
        agents.set(id, agent);
      }
      if (event.type === 'agent.connected' || event.type === 'agent.started') {
        agent.name = str(event.payload['agentName']) ?? agent.name;
        agent.parentExternalAgentId =
          str(event.payload['parentExternalAgentId']) ?? agent.parentExternalAgentId;
      }
      const status = agentStatusOf(event.type, event.payload);
      if (status !== null) {
        agent.lastStatus = status;
        agent.evidence = event.storeSequence;
      }
      // Any later event of the agent reopens it; an end event closes it at its time.
      agent.end = AGENT_END.has(event.type) ? at : null;
    }
    const taskId = event.taskId;
    const taskStatus = taskStatusOf(event.type);
    if (taskId !== undefined && taskStatus !== null) {
      let task = tasks.get(taskId);
      if (task === undefined) {
        task = {
          id: taskId,
          owner: id ?? null,
          title: null,
          start: at,
          end: null,
          status: taskStatus,
          evidence: event.storeSequence,
        };
        tasks.set(taskId, task);
      }
      task.title = str(event.payload['title']) ?? task.title;
      task.status = taskStatus;
      task.evidence = event.storeSequence;
      task.end = TASK_END.has(event.type) ? at : null;
      if (id !== undefined) task.owner = id;
    }
  }

  // Children by runtime parent ID within the session.
  const byExternal = new Map<string, string>();
  for (const a of agents.values())
    if (a.externalAgentId !== null) byExternal.set(a.externalAgentId, a.id);
  const childrenOf = new Map<string | null, AgentAcc[]>();
  for (const a of agents.values()) {
    const parent =
      a.parentExternalAgentId === null ? null : (byExternal.get(a.parentExternalAgentId) ?? null);
    const list = childrenOf.get(parent) ?? [];
    list.push(a);
    childrenOf.set(parent, list);
  }

  // A gap is drawn once, under the affected agent closest to the root, where the hole is.
  const depthOf = (id: string): number => {
    let depth = 0;
    let current = agents.get(id);
    const visited = new Set<string>();
    while (
      current !== undefined &&
      current.parentExternalAgentId !== null &&
      !visited.has(current.id)
    ) {
      visited.add(current.id);
      const parent = byExternal.get(current.parentExternalAgentId);
      current = parent === undefined ? undefined : agents.get(parent);
      if (current !== undefined) depth += 1;
    }
    return depth;
  };
  for (const g of gaps.values()) {
    const candidates = [...g.affected].filter((id) => agents.has(id));
    candidates.sort((a, b) => depthOf(a) - depthOf(b) || (a < b ? -1 : 1));
    g.agent = candidates[0] ?? null;
  }

  const toolRow = (c: ToolCallView, depth: number): TraceRow => {
    const start = c.startedAt === null ? null : Date.parse(c.startedAt);
    const end = c.endedAt === null ? null : Date.parse(c.endedAt);
    return {
      kind: 'tool',
      key: `tool:${c.connectionId}/${c.externalToolCallId}`,
      depth,
      label: c.serverName === null ? c.toolName : `${c.toolName} · ${c.serverName}`,
      status: c.status,
      start,
      end,
      reportedDurationMs: c.durationMs,
      agentInstanceId: c.agentInstanceId,
      parent: null,
      evidence: c.lastStoreSequence,
    };
  };

  type Item = { at: number | null; order: number; rows: TraceRow[] };
  const rows: TraceRow[] = [];
  let order = 0;
  const byStart = (a: Item, b: Item) =>
    (a.at ?? Number.MAX_SAFE_INTEGER) - (b.at ?? Number.MAX_SAFE_INTEGER) || a.order - b.order;

  const gapRow = (
    g: { key: string; at: number; label: string; evidence: string },
    depth: number,
  ): TraceRow => ({
    kind: 'gap',
    key: `gap:${g.key}`,
    depth,
    label: g.label,
    status: 'gap',
    start: g.at,
    end: g.at,
    reportedDurationMs: null,
    agentInstanceId: null,
    parent: null,
    evidence: g.evidence,
  });

  const emitAgent = (agent: AgentAcc, depth: number, seen: Set<string>): TraceRow[] => {
    if (seen.has(agent.id)) return []; // a parent cycle in reported IDs: never loop
    seen.add(agent.id);
    const out: TraceRow[] = [
      {
        kind: 'agent',
        key: `agent:${agent.id}`,
        depth,
        label: agent.name ?? agent.externalAgentId ?? agent.id,
        status: input.agentStatus?.get(agent.id) ?? agent.lastStatus,
        start: agent.start,
        end: agent.end,
        reportedDurationMs: null,
        agentInstanceId: agent.id,
        parent: null,
        evidence: agent.evidence,
      },
    ];
    const items: Item[] = [];
    for (const t of tasks.values()) {
      if (t.owner !== agent.id) continue;
      items.push({
        at: t.start,
        order: order++,
        rows: [
          {
            kind: 'task',
            key: `task:${t.id}`,
            depth: depth + 1,
            label: t.title ?? t.id,
            status: t.status,
            start: t.start,
            end: t.end,
            reportedDurationMs: null,
            agentInstanceId: agent.id,
            parent: null,
            evidence: t.evidence,
          },
        ],
      });
    }
    for (const c of input.toolCalls) {
      if (c.agentInstanceId !== agent.id) continue;
      const row = toolRow(c, depth + 1);
      items.push({ at: row.start ?? row.end, order: order++, rows: [row] });
    }
    for (const g of gaps.values()) {
      if (g.agent === agent.id)
        items.push({ at: g.at, order: order++, rows: [gapRow(g, depth + 1)] });
    }
    for (const child of childrenOf.get(agent.id) ?? []) {
      items.push({ at: child.start, order: order++, rows: emitAgent(child, depth + 1, seen) });
    }
    for (const item of items.sort(byStart)) out.push(...item.rows);
    return out;
  };

  const top: Item[] = [];
  const seen = new Set<string>();
  for (const root of childrenOf.get(null) ?? []) {
    top.push({ at: root.start, order: order++, rows: emitAgent(root, 0, seen) });
  }
  // Gaps that name no agent of this session go to the top level, in place.
  for (const g of gaps.values()) {
    if (g.agent === null) {
      top.push({ at: g.at, order: order++, rows: [gapRow(g, 0)] });
    }
  }
  // Tasks and tool calls whose agent has no event in this trace are still shown, under an
  // explicit "agent not identified" heading, never dropped.
  const unowned: Item[] = [];
  for (const t of tasks.values()) {
    if (t.owner !== null && agents.has(t.owner)) continue;
    unowned.push({
      at: t.start,
      order: order++,
      rows: [
        {
          kind: 'task',
          key: `task:${t.id}`,
          depth: 1,
          label: t.title ?? t.id,
          status: t.status,
          start: t.start,
          end: t.end,
          reportedDurationMs: null,
          agentInstanceId: t.owner,
          parent: null,
          evidence: t.evidence,
        },
      ],
    });
  }
  for (const c of input.toolCalls) {
    if (agents.has(c.agentInstanceId)) continue;
    const row = toolRow(c, 1);
    unowned.push({ at: row.start ?? row.end, order: order++, rows: [row] });
  }
  if (unowned.length > 0) {
    top.push({
      at: Number.MAX_SAFE_INTEGER,
      order: order++,
      rows: [
        {
          kind: 'agent',
          key: 'agent:unidentified',
          depth: 0,
          label: '이 범위에서 확인되지 않은 Agent',
          status: 'unknown',
          start: null,
          end: null,
          reportedDurationMs: null,
          agentInstanceId: null,
          parent: null,
          evidence: null,
        },
        ...unowned.sort(byStart).flatMap((i) => i.rows),
      ],
    });
  }
  for (const item of top.sort(byStart)) rows.push(...item.rows);
  // Agents only reachable through a parent cycle are still shown, at the top.
  for (const a of agents.values()) if (!seen.has(a.id)) rows.push(...emitAgent(a, 0, seen));

  // Parent labels from the tree order (rows are emitted depth-first).
  const stack: string[] = [];
  for (const row of rows) {
    stack.length = row.depth;
    row.parent = row.depth > 0 ? (stack[row.depth - 1] ?? null) : null;
    if (row.kind === 'agent') stack[row.depth] = row.label;
  }

  const times = rows.flatMap((r) => [r.start, r.end]).filter((t): t is number => t !== null);
  const from = times.length === 0 ? 0 : Math.min(...times);
  const to = times.length === 0 ? 0 : Math.max(...times);
  return { rows, from, to };
}

/**
 * The event an agent's current status rests on, among the given events of that agent: the
 * latest status event in projector order (a recorded gap counts: it made the status unknown).
 * Null when none of them sets a status (HQ-307).
 */
export function statusEvidence(
  events: EventView[],
): { storeSequence: string; status: string } | null {
  let best: { event: EventView; status: string } | null = null;
  for (const event of events) {
    const status =
      event.type === 'event.gap.detected' ? 'unknown' : agentStatusOf(event.type, event.payload);
    if (status !== null && (best === null || compareEvents(event, best.event) > 0)) {
      best = { event, status };
    }
  }
  return best === null ? null : { storeSequence: best.event.storeSequence, status: best.status };
}
