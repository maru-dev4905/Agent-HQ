import { describe, expect, it } from 'vitest';
import {
  eventPageSchema,
  eventsQuerySchema,
  sessionsQuerySchema,
  toolCallsQuerySchema,
  toolCallViewSchema,
} from './index.js';

describe('events query (HQ-301)', () => {
  it('keeps the existing forms valid', () => {
    expect(eventsQuerySchema.safeParse({}).success).toBe(true);
    expect(eventsQuerySchema.safeParse({ after: '10', limit: '50' }).success).toBe(true);
  });

  it('accepts backward pages, head and filters', () => {
    expect(eventsQuerySchema.parse({ before: 'head', limit: '100' })).toEqual({
      before: 'head',
      limit: 100,
    });
    expect(eventsQuerySchema.safeParse({ before: '500', agentInstanceId: 'a1' }).success).toBe(
      true,
    );
    expect(
      eventsQuerySchema.safeParse({ connectionId: 'c1', externalSessionId: 'sess-1' }).success,
    ).toBe(true);
  });

  it.each([
    ['after with before', { after: '1', before: '9' }],
    ['a session without its connection', { externalSessionId: 'sess-1' }],
    ['a cursor word other than head', { before: 'tail' }],
    ['a control character in an ID', { agentInstanceId: 'a\u0000' }],
    ['an unknown parameter', { since: '1' }],
    ['a blank ID', { agentInstanceId: '   ' }],
  ])('refuses %s', (_label, query) => {
    expect(eventsQuerySchema.safeParse(query).success).toBe(false);
  });

  it('page cursors for backward reading are optional additions', () => {
    expect(eventPageSchema.safeParse({ events: [], nextCursor: '0' }).success).toBe(true);
    expect(
      eventPageSchema.safeParse({ events: [], nextCursor: '0', prevCursor: '5', headCursor: '9' })
        .success,
    ).toBe(true);
  });
});

describe('sessions and tool calls (HQ-301)', () => {
  it('limits session pages', () => {
    expect(sessionsQuerySchema.safeParse({ limit: '200' }).success).toBe(true);
    expect(sessionsQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
  });

  it('requires exactly one tool call scope', () => {
    expect(toolCallsQuerySchema.safeParse({ agentInstanceId: 'a1' }).success).toBe(true);
    expect(
      toolCallsQuerySchema.safeParse({ connectionId: 'c1', externalSessionId: 's1' }).success,
    ).toBe(true);
    expect(toolCallsQuerySchema.safeParse({}).success).toBe(false);
    expect(toolCallsQuerySchema.safeParse({ connectionId: 'c1' }).success).toBe(false);
    expect(
      toolCallsQuerySchema.safeParse({
        agentInstanceId: 'a1',
        connectionId: 'c1',
        externalSessionId: 's1',
      }).success,
    ).toBe(false);
  });

  it('describes a tool call with derived unfinished and a kept not-executed mark', () => {
    const view = {
      connectionId: 'c1',
      externalToolCallId: 'toolu_1',
      externalSessionId: 's1',
      agentInstanceId: 'a1',
      toolName: 'Bash',
      serverName: null,
      status: 'completed',
      errorCode: null,
      startedAt: '2026-12-09T00:00:00.000Z',
      endedAt: '2026-12-09T00:00:06.000Z',
      durationMs: 6000,
      notExecutedAt: '2026-12-09T00:00:05.000Z',
      lastStoreSequence: '42',
    };
    expect(toolCallViewSchema.parse(view)).toEqual(view);
    expect(toolCallViewSchema.safeParse({ ...view, status: 'unfinished' }).success).toBe(true);
    expect(toolCallViewSchema.safeParse({ ...view, status: 'cancelled' }).success).toBe(false);
  });
});
