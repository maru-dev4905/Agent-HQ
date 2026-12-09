import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  errorBody,
  eventsQuerySchema,
  QUERY_LIMITS,
  sessionsQuerySchema,
  toolCallsQuerySchema,
  type AgentDetail,
  type AgentList,
  type ConnectionList,
  type EventPage,
  type SessionList,
  type TaskList,
  type ToolCallList,
} from '@agent-hq/contracts';
import {
  readProjections,
  sessionKey,
  type DatabaseClient,
  type EventStore,
  type QueryStore,
} from '@agent-hq/database';
import { DATABASE_CLIENT, EVENT_STORE } from '../tokens.js';
import type { QuerySettings } from '../config.js';
import { QUERY_CLOCK, QUERY_SETTINGS, QUERY_STORE } from './tokens.js';
import { agentView, connectionView, eventView, taskView, toolCallView } from './views.js';

/** Parses a validated decimal cursor; `undefined` means "from the start". */
export function toCursor(value: string | undefined): bigint {
  return value === undefined ? 0n : BigInt(value);
}

export function invalidQuery(issues: { path: (string | number | symbol)[]; message: string }[]) {
  return new BadRequestException(
    errorBody(
      'VALIDATION_FAILED',
      'Invalid query parameters',
      issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message })),
    ),
  );
}

@Injectable()
export class QueryService {
  constructor(
    @Inject(QUERY_STORE) private readonly store: QueryStore,
    @Inject(EVENT_STORE) private readonly events: EventStore,
    @Inject(DATABASE_CLIENT) private readonly db: DatabaseClient,
    @Inject(QUERY_SETTINGS) private readonly settings: QuerySettings,
    @Inject(QUERY_CLOCK) private readonly clock: () => Date,
  ) {}

  /** 404 for an unknown workspace, without telling whether it ever existed. */
  async assertWorkspace(workspaceId: string): Promise<void> {
    if (!(await this.store.workspaceExists(workspaceId))) {
      throw new NotFoundException(errorBody('NOT_FOUND', 'Workspace not found'));
    }
  }

  async agents(workspaceId: string): Promise<AgentList> {
    await this.assertWorkspace(workspaceId);
    const { agents } = await readProjections(this.db, workspaceId);
    const now = this.clock();
    const { staleThresholdMs } = this.settings;
    return {
      agents: agents.map((row) => agentView(row, now, staleThresholdMs)),
      staleThresholdMs,
    };
  }

  async tasks(workspaceId: string): Promise<TaskList> {
    await this.assertWorkspace(workspaceId);
    const { tasks } = await readProjections(this.db, workspaceId);
    return { tasks: tasks.map(taskView) };
  }

  async connections(workspaceId: string): Promise<ConnectionList> {
    await this.assertWorkspace(workspaceId);
    const rows = await this.store.listConnections(workspaceId);
    return { connections: rows.map(connectionView) };
  }

  async eventPage(workspaceId: string, query: unknown): Promise<EventPage> {
    const parsed = eventsQuerySchema.safeParse(query);
    if (!parsed.success) throw invalidQuery(parsed.error.issues);
    await this.assertWorkspace(workspaceId);
    const { before, agentInstanceId, connectionId, externalSessionId } = parsed.data;
    const limit = parsed.data.limit ?? QUERY_LIMITS.defaultEventPage;
    const filter = {
      ...(agentInstanceId === undefined ? {} : { agentInstanceId }),
      ...(connectionId === undefined ? {} : { connectionId }),
      ...(externalSessionId === undefined ? {} : { externalSessionId }),
    };
    if (before === undefined) {
      const after = toCursor(parsed.data.after);
      const page = await this.store.readEventPage(workspaceId, {
        direction: 'forward',
        after,
        limit,
        ...filter,
      });
      const last = page.at(-1);
      return {
        events: page.map(eventView),
        nextCursor: (last?.storeSequence ?? after).toString(),
      };
    }
    // The head is read first and bounds the page, so the stream opened at `headCursor` never
    // skips an event committed while the page was read (writes are serialized per workspace).
    const head = await this.store.headSequence(workspaceId);
    const upper = before === 'head' ? head + 1n : BigInt(before);
    const page = await this.store.readEventPage(workspaceId, {
      direction: 'backward',
      before: upper > head + 1n ? head + 1n : upper,
      limit,
      ...filter,
    });
    const oldest = page[0];
    const newest = page.at(-1);
    return {
      events: page.map(eventView),
      nextCursor: (newest?.storeSequence ?? head).toString(),
      prevCursor:
        oldest === undefined ? (before === 'head' ? '0' : before) : oldest.storeSequence.toString(),
      headCursor: head.toString(),
    };
  }

  async agentDetail(workspaceId: string, agentInstanceId: string): Promise<AgentDetail> {
    await this.assertWorkspace(workspaceId);
    const [{ agents }, refs] = await Promise.all([
      readProjections(this.db, workspaceId),
      this.store.agentRefs(workspaceId),
    ]);
    const row = agents.find((a) => a.agentInstanceId === agentInstanceId);
    if (row === undefined) throw new NotFoundException(errorBody('NOT_FOUND', 'Agent not found'));
    const now = this.clock();
    const { staleThresholdMs } = this.settings;
    const view = (r: (typeof agents)[number]) => agentView(r, now, staleThresholdMs);
    const external = new Map(refs.map((r) => [r.agentInstanceId, r]));
    const own = external.get(agentInstanceId);
    // Parent and children are linked by runtime agent IDs within the same connection.
    const parentRef =
      row.parentExternalAgentId === null
        ? undefined
        : refs.find(
            (r) =>
              r.connectionId === row.connectionId &&
              r.externalAgentId === row.parentExternalAgentId,
          );
    const parent =
      parentRef === undefined
        ? undefined
        : agents.find((a) => a.agentInstanceId === parentRef.agentInstanceId);
    const children =
      own === undefined
        ? []
        : agents.filter(
            (a) =>
              a.connectionId === row.connectionId &&
              a.parentExternalAgentId === own.externalAgentId,
          );
    return {
      agent: view(row),
      parent: parent === undefined ? null : view(parent),
      children: children.map(view),
      staleThresholdMs,
    };
  }

  async sessions(workspaceId: string, query: unknown): Promise<SessionList> {
    const parsed = sessionsQuerySchema.safeParse(query);
    if (!parsed.success) throw invalidQuery(parsed.error.issues);
    await this.assertWorkspace(workspaceId);
    const limit = parsed.data.limit ?? QUERY_LIMITS.defaultSessionPage;
    const rows = await this.store.listSessions(workspaceId, {
      limit: limit + 1,
      ...(parsed.data.connectionId === undefined ? {} : { connectionId: parsed.data.connectionId }),
    });
    return {
      sessions: rows.slice(0, limit).map((r) => ({
        connectionId: r.connectionId,
        externalSessionId: r.externalSessionId,
        firstEventAt: r.firstEventAt.toISOString(),
        lastEventAt: r.lastEventAt.toISOString(),
        lastReceivedAt: r.lastReceivedAt.toISOString(),
        eventCount: r.eventCount,
        gapCount: r.gapCount,
        mainAgentInstanceId: r.mainAgentInstanceId,
        ended: r.ended,
      })),
      truncated: rows.length > limit,
    };
  }

  /** Tool calls of an agent or a session (HQ-303); `unfinished` is derived here. */
  async toolCalls(workspaceId: string, query: unknown): Promise<ToolCallList> {
    const parsed = toolCallsQuerySchema.safeParse(query);
    if (!parsed.success) throw invalidQuery(parsed.error.issues);
    await this.assertWorkspace(workspaceId);
    const { agentInstanceId, connectionId, externalSessionId } = parsed.data;
    const limit = parsed.data.limit ?? QUERY_LIMITS.defaultToolCallPage;
    const rows = await this.store.listToolCalls(workspaceId, {
      // The schema guarantees one scope: an agent, or connection + session.
      ...(agentInstanceId !== undefined
        ? { agentInstanceId }
        : { connectionId: connectionId!, externalSessionId: externalSessionId! }),
      limit: limit + 1,
    });
    const page = rows.slice(0, limit);
    const running = new Map<string, { connectionId: string; externalSessionId: string }>();
    for (const row of page) {
      if (row.status === 'running' && row.externalSessionId !== null) {
        const key = { connectionId: row.connectionId, externalSessionId: row.externalSessionId };
        running.set(sessionKey(key), key);
      }
    }
    const ended = await this.store.endedSessions(workspaceId, [...running.values()]);
    return {
      toolCalls: page.map((row) => toolCallView(row, ended)),
      truncated: rows.length > limit,
    };
  }
}
