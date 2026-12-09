import { AGENT_OBSERVED_STATUSES, CONNECTION_STATUSES, TASK_STATUSES } from '@agent-hq/domain';
import { capabilitySnapshotSchema } from '../connections/index.js';
import { z } from 'zod';

/**
 * Query API and realtime stream contract (HQ-107). Every path is scoped to a workspace;
 * Phase 1 has one local workspace (`local`) and no user authentication (security §5): the
 * API is protected by loopback binding and the Host/Origin guard.
 */
export const QUERY_PATHS = {
  agents: '/workspaces/:workspaceId/agents',
  tasks: '/workspaces/:workspaceId/tasks',
  connections: '/workspaces/:workspaceId/connections',
  events: '/workspaces/:workspaceId/events',
  stream: '/workspaces/:workspaceId/stream',
  // M3 (HQ-301): detail and trace reads.
  agent: '/workspaces/:workspaceId/agents/:agentInstanceId',
  sessions: '/workspaces/:workspaceId/sessions',
  toolCalls: '/workspaces/:workspaceId/tool-calls',
} as const;

export const QUERY_LIMITS = {
  defaultEventPage: 100,
  /** Bounded so one response stays small even with large events (64 KiB each). */
  maxEventPage: 500,
  defaultSessionPage: 50,
  maxSessionPage: 200,
  defaultToolCallPage: 200,
  maxToolCallPage: 500,
} as const;

const MAX_INT64 = 9_223_372_036_854_775_807n;

/**
 * storeSequence travels as a decimal string: it is a 64-bit integer (PostgreSQL bigint), so
 * values above 2^63-1 are rejected here instead of failing in the database.
 */
export const storeCursorSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,18})$/, 'Must be a non-negative integer')
  .refine(
    // Zod keeps checking after a failed regex, so only parse values that are digits.
    (value) => !/^[0-9]{1,19}$/.test(value) || BigInt(value) <= MAX_INT64,
    'Must not exceed 9223372036854775807',
  );
const cursorSchema = storeCursorSchema;
const isoSchema = z.iso.datetime();

const pageLimit = (max: number) =>
  // Plain decimal digits only (no `1e2`, `0x10` or padding), then range-checked.
  z
    .string()
    .regex(/^[1-9][0-9]{0,3}$/, 'Must be a positive integer')
    .transform(Number)
    .pipe(z.number().max(max));

/** An HQ-assigned or runtime ID in a query string: bounded, no control characters. */
const idParam = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim().length > 0, 'Must not be blank')
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  .regex(/^[^\u0000-\u001F\u007F]+$/, 'Must not contain control characters');

/**
 * Query string of `GET …/events`.
 * - `after` (exclusive) pages forward from a cursor; omitted means from the start.
 * - `before` (exclusive, HQ-301) pages backward: the newest `limit` events older than the
 *   cursor, returned oldest first. `before=head` means "the most recent events". It cannot be
 *   combined with `after`.
 * - Filters (HQ-301), combined with AND: `agentInstanceId`, `connectionId`, and
 *   `externalSessionId` — the runtime's session ID, only unique within a connection, so it
 *   requires `connectionId`.
 */
export const eventsQuerySchema = z
  .strictObject({
    after: cursorSchema.optional(),
    before: z.union([cursorSchema, z.literal('head')]).optional(),
    limit: pageLimit(QUERY_LIMITS.maxEventPage).optional(),
    agentInstanceId: idParam.optional(),
    connectionId: idParam.optional(),
    externalSessionId: idParam.optional(),
  })
  .refine((q) => q.after === undefined || q.before === undefined, {
    message: 'Use either after or before, not both',
    path: ['before'],
  })
  .refine((q) => q.externalSessionId === undefined || q.connectionId !== undefined, {
    message: 'externalSessionId is only unique within a connection: give connectionId too',
    path: ['connectionId'],
  });
export type EventsQuery = z.infer<typeof eventsQuerySchema>;

export const agentViewSchema = z.object({
  agentInstanceId: z.string(),
  connectionId: z.string(),
  /**
   * Status to show. Equals `reportedStatus` unless the agent's connection was lost after
   * HQ last heard from it (then `unknown`, never `idle`; domain-model N5).
   */
  observedStatus: z.enum(AGENT_OBSERVED_STATUSES),
  /** Latest status derived from the agent's own events (domain-model N4). */
  reportedStatus: z.enum(AGENT_OBSERVED_STATUSES),
  rawStatus: z.string().nullable(),
  agentName: z.string().nullable(),
  roleHint: z.string().nullable(),
  parentExternalAgentId: z.string().nullable(),
  executionLocation: z.string().nullable(),
  lastEventType: z.string(),
  /** Source time of the latest event (may be skewed); see lastReceivedAt for server time. */
  lastEventAt: isoSchema,
  lastReceivedAt: isoSchema,
  lastStoreSequence: cursorSchema,
  /** Server time the agent's connection was last lost, if ever (HQ-108). */
  connectionLostAt: isoSchema.nullable(),
  /**
   * Derived display attribute: nothing about this agent was received for longer than the
   * list's `staleThresholdMs` (server time). `observedStatus` is never changed by it.
   */
  stale: z.boolean(),
});
export type AgentView = z.infer<typeof agentViewSchema>;

export const taskViewSchema = z.object({
  taskId: z.string(),
  connectionId: z.string(),
  agentInstanceId: z.string().nullable(),
  status: z.enum(TASK_STATUSES),
  title: z.string().nullable(),
  parentExternalTaskId: z.string().nullable(),
  lastEventType: z.string(),
  lastEventAt: isoSchema,
  lastReceivedAt: isoSchema,
  lastStoreSequence: cursorSchema,
});
export type TaskView = z.infer<typeof taskViewSchema>;

export const connectionViewSchema = z.object({
  connectionId: z.string(),
  adapterId: z.string(),
  runtime: z.string(),
  displayName: z.string().nullable(),
  status: z.enum(CONNECTION_STATUSES),
  lastHeartbeatAt: isoSchema.nullable(),
  tokenExpiresAt: isoSchema,
  revokedAt: isoSchema.nullable(),
  createdAt: isoSchema,
  /** Latest declared snapshot; null when the source never declared one (shown as unknown). */
  capabilities: capabilitySnapshotSchema.nullable(),
  capabilitiesReportedAt: isoSchema.nullable(),
});
export type ConnectionView = z.infer<typeof connectionViewSchema>;

/**
 * A stored event as served to clients. Payloads are what ingestion stored: parsed, with
 * unknown fields dropped and secrets masked (HQ-105) — never the raw source input.
 */
export const eventViewSchema = z
  .object({
    storeSequence: cursorSchema,
    id: z.string(),
    workspaceId: z.string(),
    connectionId: z.string(),
    type: z.string(),
    schemaVersion: z.number().int(),
    occurredAt: isoSchema,
    receivedAt: isoSchema,
    idempotencyKey: z.string(),
    correlationId: z.string(),
    agentInstanceId: z.string().optional(),
    taskId: z.string().optional(),
    source: z.record(z.string(), z.unknown()),
    payload: z.record(z.string(), z.unknown()),
  })
  // Further optional envelope fields (sequence, causationId, …) pass through unchanged.
  .loose();
export type EventView = z.infer<typeof eventViewSchema>;

export const agentListSchema = z.object({
  agents: z.array(agentViewSchema),
  /** The threshold `stale` was computed with, so a client can re-evaluate it over time. */
  staleThresholdMs: z.number().int().positive(),
});
export const taskListSchema = z.object({ tasks: z.array(taskViewSchema) });
export const connectionListSchema = z.object({ connections: z.array(connectionViewSchema) });
export const eventPageSchema = z.object({
  events: z.array(eventViewSchema),
  /**
   * Pass as `after` to read the next page; equals the request's `after` when the page is
   * empty. A page shorter than `limit` means the reader has caught up.
   */
  nextCursor: cursorSchema,
  /**
   * Backward pages only (`before`): the oldest `storeSequence` in the page — pass it as
   * `before` to read the next older page. When the page is empty it repeats the request's
   * `before` (`"0"` for `before=head` on an empty result). A page shorter than `limit` means
   * the start of the (filtered) log was reached. On backward pages `nextCursor` is the newest
   * event of the page, or `headCursor` when the page is empty.
   */
  prevCursor: cursorSchema.optional(),
  /**
   * Backward pages only: the newest stored event of the whole workspace (not the filtered
   * view) when the page was read, `"0"` for an empty log. Open the stream with
   * `after=<headCursor>` (or `Last-Event-ID`) to continue without gaps or duplicates.
   */
  headCursor: cursorSchema.optional(),
});

/** `GET …/agents/:agentInstanceId` (HQ-301): one agent with its family (same connection). */
export const agentDetailSchema = z.object({
  agent: agentViewSchema,
  /** The agent whose runtime ID is this agent's `parentExternalAgentId`, if HQ knows it. */
  parent: agentViewSchema.nullable(),
  /** Direct children only: agents that name this agent as their parent. */
  children: z.array(agentViewSchema),
  staleThresholdMs: z.number().int().positive(),
});
export type AgentDetail = z.infer<typeof agentDetailSchema>;

/** Query string of `GET …/sessions`: newest activity first. */
export const sessionsQuerySchema = z.strictObject({
  connectionId: idParam.optional(),
  limit: pageLimit(QUERY_LIMITS.maxSessionPage).optional(),
});
export type SessionsQuery = z.infer<typeof sessionsQuerySchema>;

/**
 * One runtime session as seen in the event log (HQ-301). Derived; nothing is stored for it.
 * Order within a session follows the projector's total order (event-schema N8), not storage
 * order, so late or HQ-recorded events never count as "latest".
 */
export const sessionSummarySchema = z.object({
  connectionId: z.string(),
  externalSessionId: z.string(),
  /** Source time of the first and last event (may be skewed; see receivedAt). */
  firstEventAt: isoSchema,
  lastEventAt: isoSchema,
  lastReceivedAt: isoSchema,
  /** Events the source sent for this session (HQ's own gap records are not counted). */
  eventCount: z.number().int().nonnegative(),
  /**
   * Distinct missing ranges: HQ records one gap event per affected agent for the same range,
   * so ranges (`fromSequence`..`toSequence`) are counted, not events. Source-sent gaps
   * (e.g. `bridge_quarantined`, `hook_dropped`) are counted once each.
   */
  gapCount: z.number().int().nonnegative(),
  /**
   * The first agent to send `agent.connected` in the session (the main agent). Null when that
   * signal never arrived (then `ended` is false and tool calls are never `unfinished`).
   */
  mainAgentInstanceId: z.string().nullable(),
  /** The main agent's read model says its latest event is `agent.disconnected`. */
  ended: z.boolean(),
});
export const sessionListSchema = z.object({
  /** Most recent activity (`lastReceivedAt`) first. */
  sessions: z.array(sessionSummarySchema),
  /** More sessions exist than `limit` returned. */
  truncated: z.boolean(),
});
export type SessionSummary = z.infer<typeof sessionSummarySchema>;
export type SessionList = z.infer<typeof sessionListSchema>;

/**
 * Query string of `GET …/tool-calls`: exactly one scope — an agent, or a session
 * (`connectionId` + `externalSessionId`).
 */
export const toolCallsQuerySchema = z
  .strictObject({
    agentInstanceId: idParam.optional(),
    connectionId: idParam.optional(),
    externalSessionId: idParam.optional(),
    limit: pageLimit(QUERY_LIMITS.maxToolCallPage).optional(),
  })
  .refine(
    (q) =>
      q.agentInstanceId !== undefined
        ? q.connectionId === undefined && q.externalSessionId === undefined
        : q.connectionId !== undefined && q.externalSessionId !== undefined,
    {
      message: 'Give either agentInstanceId alone, or connectionId with externalSessionId',
      path: ['agentInstanceId'],
    },
  );
export type ToolCallsQuery = z.infer<typeof toolCallsQuerySchema>;

/**
 * Status shown for a tool call, derived from `tool.call.*` events in the projector's total
 * order:
 * - `running`: `tool.call.started` and nothing after it;
 * - `completed` / `failed`: the latest real result (`tool.call.completed` / `tool.call.failed`
 *   whose `errorCode` is not `not_executed`);
 * - `not_executed`: the adapter's convention `tool.call.failed` with
 *   `errorCode: "not_executed"` (RES-002 §5.4) and no later real result;
 * - `unfinished` (derived when read): `running` while its session has `ended`.
 */
export const TOOL_CALL_STATUSES = [
  'running',
  'completed',
  'failed',
  'not_executed',
  'unfinished',
] as const;

/** One tool call (HQ-301; stored by HQ-303 per connection and runtime call ID). */
export const toolCallViewSchema = z.object({
  connectionId: z.string(),
  externalToolCallId: z.string(),
  externalSessionId: z.string().nullable(),
  agentInstanceId: z.string(),
  toolName: z.string(),
  serverName: z.string().nullable(),
  status: z.enum(TOOL_CALL_STATUSES),
  /** `errorCode` of the event that set the status (e.g. `interrupted`, `not_executed`). */
  errorCode: z.string().nullable(),
  /** Source time of `tool.call.started`, if it arrived. */
  startedAt: isoSchema.nullable(),
  /** Source time of the event that set a final status (including `not_executed`). */
  endedAt: isoSchema.nullable(),
  /** As reported by the runtime (payload `durationMs`); never computed from timestamps. */
  durationMs: z.number().int().nonnegative().nullable(),
  /**
   * Source time of the `not_executed` record (the adapter decided it, RES-002 §5.4); kept even
   * when a late real result follows.
   */
  notExecutedAt: isoSchema.nullable(),
  lastStoreSequence: cursorSchema,
});
export const toolCallListSchema = z.object({
  /** Newest change (`lastStoreSequence`) first. */
  toolCalls: z.array(toolCallViewSchema),
  /** More tool calls exist than `limit` returned. */
  truncated: z.boolean(),
});
export type ToolCallView = z.infer<typeof toolCallViewSchema>;
export type ToolCallList = z.infer<typeof toolCallListSchema>;
export type AgentList = z.infer<typeof agentListSchema>;
export type TaskList = z.infer<typeof taskListSchema>;
export type ConnectionList = z.infer<typeof connectionListSchema>;
export type EventPage = z.infer<typeof eventPageSchema>;

/**
 * Server-Sent Events stream (`GET …/stream`). Each stored event is one SSE message:
 * `id: <storeSequence>`, `event: agent-event`, `data: <EventView JSON>`. On reconnect the
 * client sends `Last-Event-ID` (browsers do this automatically) and receives every event
 * after it, in order, exactly once. Without a cursor the stream starts at the current head
 * (new events only); `?after=0` replays the whole log. A cursor beyond the newest stored
 * event (e.g. after the database was reset) is answered with 409 so the client reloads instead
 * of waiting silently. Comment lines (`: keep-alive`) keep idle connections open.
 */
export const STREAM_EVENT_NAME = 'agent-event';
export const streamQuerySchema = z.strictObject({ after: cursorSchema.optional() });
