import type { ConnectionStatus } from '@agent-hq/domain';
import { Prisma } from './generated/prisma/client.js';
import { toStoredEvent, type StoredEvent } from './event-store.js';
import type { DatabaseClient } from './index.js';
import { toolCallFromDb, type ToolCallStateRow } from './projection-store.js';

/** A connection as shown to the UI: never the token hash. */
export interface ConnectionView {
  id: string;
  adapterId: string;
  runtime: string;
  displayName: string | null;
  status: ConnectionStatus;
  lastHeartbeatAt: Date | null;
  tokenExpiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
  /** Stored as declared and validated by the API (HQ-209); unknown to this package's types. */
  capabilities: unknown;
  capabilitiesReportedAt: Date | null;
}

/** Read-only queries for the Query API (HQ-107). Read models come from `readProjections`. */
export interface QueryStore {
  workspaceExists(workspaceId: string): Promise<boolean>;
  listConnections(workspaceId: string): Promise<ConnectionView[]>;
  /** Highest storeSequence of the workspace, or 0 when it has no events. */
  headSequence(workspaceId: string): Promise<bigint>;
  /** Filtered event pages (HQ-302): forward from `after`, or backward below `before`. */
  readEventPage(workspaceId: string, page: EventPageRequest): Promise<StoredEvent[]>;
  /** Runtime agent IDs of every agent instance (to resolve parent/child links). */
  agentRefs(workspaceId: string): Promise<AgentRef[]>;
  /** Sessions derived from the event log, most recent activity first (HQ-302). */
  listSessions(workspaceId: string, request: SessionRequest): Promise<SessionRow[]>;
  /** Tool calls of an agent or a session, newest change first (HQ-303). */
  listToolCalls(workspaceId: string, request: ToolCallRequest): Promise<ToolCallStateRow[]>;
  /**
   * Which of the given sessions have ended: the session's main agent (first `agent.connected`
   * in projector order, as in `listSessions`) last reported `agent.disconnected`.
   * Returns `JSON.stringify([connectionId, externalSessionId])` keys.
   */
  endedSessions(workspaceId: string, sessions: SessionKey[]): Promise<Set<string>>;
}

export type ToolCallRequest = (
  { agentInstanceId: string } | { connectionId: string; externalSessionId: string }
) & { limit: number };

export interface SessionKey {
  connectionId: string;
  externalSessionId: string;
}

export const sessionKey = (s: SessionKey) => JSON.stringify([s.connectionId, s.externalSessionId]);

export interface EventFilter {
  agentInstanceId?: string;
  connectionId?: string;
  externalSessionId?: string;
}

export type EventPageRequest = EventFilter &
  (
    | { direction: 'forward'; after: bigint; limit: number }
    | {
        direction: 'backward';
        /** Exclusive upper bound; the caller passes head + 1 for "most recent". */
        before: bigint;
        limit: number;
      }
  );

export interface AgentRef {
  agentInstanceId: string;
  connectionId: string;
  externalAgentId: string;
}

export interface SessionRequest {
  connectionId?: string;
  limit: number;
}

export interface SessionRow {
  connectionId: string;
  externalSessionId: string;
  firstEventAt: Date;
  lastEventAt: Date;
  lastReceivedAt: Date;
  eventCount: number;
  gapCount: number;
  mainAgentInstanceId: string | null;
  ended: boolean;
}

interface SessionSqlRow {
  connection_id: string;
  external_session_id: string;
  first_event_at: Date;
  last_event_at: Date;
  last_received_at: Date;
  event_count: bigint;
  gap_count: bigint;
  main_agent_instance_id: string | null;
  ended: boolean | null;
}

export function createQueryStore(db: DatabaseClient): QueryStore {
  return {
    async workspaceExists(workspaceId) {
      return (await db.workspace.count({ where: { id: workspaceId } })) > 0;
    },
    async listConnections(workspaceId) {
      const rows = await db.connection.findMany({
        where: { workspaceId },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          adapterId: true,
          runtime: true,
          displayName: true,
          status: true,
          lastHeartbeatAt: true,
          tokenExpiresAt: true,
          revokedAt: true,
          createdAt: true,
          capabilities: true,
          capabilitiesReportedAt: true,
        },
      });
      // Safe: status is only ever written from ConnectionStatus values (HQ-103).
      return rows.map((row) => ({ ...row, status: row.status as ConnectionStatus }));
    },
    async headSequence(workspaceId) {
      const head = await db.event.aggregate({
        where: { workspaceId },
        _max: { storeSequence: true },
      });
      return head._max.storeSequence ?? 0n;
    },

    async readEventPage(workspaceId, page) {
      const where = {
        workspaceId,
        ...(page.agentInstanceId === undefined ? {} : { agentInstanceId: page.agentInstanceId }),
        ...(page.connectionId === undefined ? {} : { connectionId: page.connectionId }),
        ...(page.externalSessionId === undefined
          ? {}
          : { externalSessionId: page.externalSessionId }),
      };
      if (page.direction === 'forward') {
        const rows = await db.event.findMany({
          where: { ...where, storeSequence: { gt: page.after } },
          orderBy: { storeSequence: 'asc' },
          take: page.limit,
        });
        return rows.map(toStoredEvent);
      }
      const rows = await db.event.findMany({
        where: { ...where, storeSequence: { lt: page.before } },
        orderBy: { storeSequence: 'desc' },
        take: page.limit,
      });
      // Newest N, returned oldest first.
      return rows.reverse().map(toStoredEvent);
    },

    async agentRefs(workspaceId) {
      const rows = await db.agentInstance.findMany({
        where: { workspaceId },
        select: { id: true, connectionId: true, externalAgentId: true },
      });
      return rows.map((r) => ({
        agentInstanceId: r.id,
        connectionId: r.connectionId,
        externalAgentId: r.externalAgentId,
      }));
    },

    async listSessions(workspaceId, request) {
      const connection =
        request.connectionId === undefined
          ? Prisma.empty
          : Prisma.sql`AND e.connection_id = ${request.connectionId}`;
      // One pass over the workspace's session events. Order inside a session follows the
      // projector (occurred_at, sequence, idempotency key), not storage order. HQ's own gap
      // records are counted as ranges, not events (one record per affected agent).
      const rows = await db.$queryRaw<SessionSqlRow[]>`
        WITH session_events AS (
          SELECT e.connection_id, e.external_session_id, e.type, e.occurred_at, e.received_at,
                 e.sequence, e.idempotency_key, e.agent_instance_id,
                 COALESCE(e.type = 'event.gap.detected' AND e.source->>'adapterId' = 'hq', false)
                   AS hq_gap,
                 -- Only the gap range is needed from payloads; never carry whole payloads.
                 CASE WHEN e.type = 'event.gap.detected'
                      THEN e.payload->>'fromSequence' END AS gap_from,
                 CASE WHEN e.type = 'event.gap.detected'
                      THEN e.payload->>'toSequence' END AS gap_to
          FROM events e
          WHERE e.workspace_id = ${workspaceId} AND e.external_session_id IS NOT NULL ${connection}
        ),
        summary AS (
          SELECT connection_id, external_session_id,
                 min(occurred_at) FILTER (WHERE NOT hq_gap) AS first_event_at,
                 max(occurred_at) FILTER (WHERE NOT hq_gap) AS last_event_at,
                 -- HQ gap records carry detection time, not receipt of source events.
                 max(received_at) FILTER (WHERE NOT hq_gap) AS last_received_at,
                 count(*) FILTER (WHERE NOT hq_gap) AS event_count,
                 count(DISTINCT (gap_from, gap_to)) FILTER (WHERE hq_gap)
                   + count(*) FILTER (WHERE type = 'event.gap.detected' AND NOT hq_gap) AS gap_count
          FROM session_events
          GROUP BY connection_id, external_session_id
        ),
        main_agent AS (
          SELECT DISTINCT ON (connection_id, external_session_id)
                 connection_id, external_session_id, agent_instance_id
          FROM session_events
          WHERE type = 'agent.connected' AND agent_instance_id IS NOT NULL
          -- Projector order: a missing sequence sorts first, keys compare by code point.
          ORDER BY connection_id, external_session_id, occurred_at, sequence NULLS FIRST,
                   idempotency_key COLLATE "C"
        )
        SELECT s.connection_id, s.external_session_id, s.first_event_at, s.last_event_at,
               s.last_received_at, s.event_count, s.gap_count,
               m.agent_instance_id AS main_agent_instance_id,
               (a.last_event_type = 'agent.disconnected') AS ended
        FROM summary s
        LEFT JOIN main_agent m
          ON m.connection_id = s.connection_id AND m.external_session_id = s.external_session_id
        LEFT JOIN agent_current_state a
          ON a.agent_instance_id = m.agent_instance_id AND a.workspace_id = ${workspaceId}
        WHERE s.event_count > 0
        ORDER BY s.last_received_at DESC, s.connection_id, s.external_session_id
        LIMIT ${request.limit}
      `;
      return rows.map((r) => ({
        connectionId: r.connection_id,
        externalSessionId: r.external_session_id,
        firstEventAt: r.first_event_at,
        lastEventAt: r.last_event_at,
        lastReceivedAt: r.last_received_at,
        eventCount: Number(r.event_count),
        gapCount: Number(r.gap_count),
        mainAgentInstanceId: r.main_agent_instance_id,
        ended: r.ended === true,
      }));
    },

    async listToolCalls(workspaceId, request) {
      const scope =
        'agentInstanceId' in request
          ? { agentInstanceId: request.agentInstanceId }
          : { connectionId: request.connectionId, externalSessionId: request.externalSessionId };
      const rows = await db.toolCallState.findMany({
        where: { workspaceId, ...scope },
        orderBy: { lastStoreSequence: 'desc' },
        take: request.limit,
      });
      return rows.map(toolCallFromDb);
    },

    async endedSessions(workspaceId, sessions) {
      if (sessions.length === 0) return new Set();
      const connections = sessions.map((x) => x.connectionId);
      const ids = sessions.map((x) => x.externalSessionId);
      const rows = await db.$queryRaw<{ connection_id: string; external_session_id: string }[]>`
        WITH wanted AS (
          SELECT * FROM unnest(${connections}::text[], ${ids}::text[])
            AS w(connection_id, external_session_id)
        ),
        main_agent AS (
          SELECT DISTINCT ON (e.connection_id, e.external_session_id)
                 e.connection_id, e.external_session_id, e.agent_instance_id
          FROM events e
          JOIN wanted w
            ON w.connection_id = e.connection_id AND w.external_session_id = e.external_session_id
          WHERE e.workspace_id = ${workspaceId} AND e.type = 'agent.connected'
            AND e.agent_instance_id IS NOT NULL
          -- Same order as listSessions (projector order).
          ORDER BY e.connection_id, e.external_session_id, e.occurred_at, e.sequence NULLS FIRST,
                   e.idempotency_key COLLATE "C"
        )
        SELECT m.connection_id, m.external_session_id
        FROM main_agent m
        JOIN agent_current_state a
          ON a.agent_instance_id = m.agent_instance_id AND a.workspace_id = ${workspaceId}
        WHERE a.last_event_type = 'agent.disconnected'
      `;
      return new Set(
        rows.map((r) =>
          sessionKey({ connectionId: r.connection_id, externalSessionId: r.external_session_id }),
        ),
      );
    },
  };
}
