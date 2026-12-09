import type { EventView, ToolCallView } from '@agent-hq/contracts';
import { describe, expect, it } from 'vitest';
import { buildTrace, statusEvidence } from './trace';

let n = 0;
const T = (s: number) => new Date(Date.UTC(2026, 11, 10, 0, 0, s)).toISOString();
function ev(
  type: string,
  second: number,
  agent: string,
  payload: Record<string, unknown> = {},
  extra: Partial<EventView> & { sequence?: number; adapterId?: string } = {},
): EventView {
  n += 1;
  const { adapterId, ...rest } = extra;
  return {
    storeSequence: String(n),
    id: `e${n}`,
    workspaceId: 'local',
    connectionId: 'c1',
    type,
    schemaVersion: 1,
    occurredAt: T(second),
    receivedAt: T(second),
    idempotencyKey: `k${String(n).padStart(4, '0')}`,
    correlationId: 'r',
    agentInstanceId: `id_${agent}`,
    source: { adapterId: adapterId ?? 'sim', externalAgentId: agent, externalSessionId: 's1' },
    payload,
    ...rest,
  };
}
const tool = (agent: string, id: string, start: number, end: number | null, status: string) =>
  ({
    connectionId: 'c1',
    externalToolCallId: id,
    externalSessionId: 's1',
    agentInstanceId: `id_${agent}`,
    toolName: id,
    serverName: null,
    status,
    errorCode: null,
    startedAt: T(start),
    endedAt: end === null ? null : T(end),
    durationMs: end === null ? null : (end - start) * 1000,
    notExecutedAt: null,
    lastStoreSequence: '1',
  }) as ToolCallView;

function delegation() {
  return [
    ev('agent.connected', 0, 'main', { agentName: 'main' }),
    ev('task.created', 1, 'main', { title: 'Feature' }, { taskId: 't1' }),
    ev('agent.connected', 2, 'worker', { agentName: 'worker', parentExternalAgentId: 'main' }),
    ev('agent.connected', 6, 'reviewer', { agentName: 'reviewer', parentExternalAgentId: 'main' }),
    ev('agent.completed', 5, 'worker'),
    ev('agent.completed', 9, 'reviewer'),
    ev('task.completed', 10, 'main', {}, { taskId: 't1' }),
  ];
}
const tools = [
  tool('worker', 'w1', 3, 4, 'completed'),
  tool('reviewer', 'r1', 7, 8, 'failed'),
  tool('main', 'm1', 11, null, 'running'),
];

const shape = (events: EventView[], calls = tools) =>
  buildTrace({ events, toolCalls: calls }).rows.map(
    (r) =>
      `${'  '.repeat(r.depth)}${r.kind}:${r.label}:${r.status}:${r.end === null ? 'open' : 'closed'}`,
  );

describe('buildTrace', () => {
  it('nests subagents under their parent with their tool spans in time order', () => {
    expect(shape(delegation())).toEqual([
      'agent:main:connected:open',
      '  task:Feature:succeeded:closed',
      '  agent:worker:idle:closed',
      '    tool:w1:completed:closed',
      '  agent:reviewer:idle:closed',
      '    tool:r1:failed:closed',
      '  tool:m1:running:open',
    ]);
  });

  it('gives the same trace for any arrival order', () => {
    const events = delegation();
    const expected = shape(events);
    for (let i = 0; i < 20; i += 1) {
      const shuffled = [...events].sort(() => Math.random() - 0.5);
      expect(shape(shuffled, [...tools].reverse())).toEqual(expected);
    }
  });

  it('keeps a span open when nothing ended it, and reopens one that went on after ending', () => {
    const events = [
      ev('agent.connected', 0, 'main', { agentName: 'main' }),
      ev('agent.completed', 2, 'main'),
      ev('agent.status.changed', 3, 'main', { status: 'working' }),
      ev('agent.connected', 1, 'solo', { agentName: 'solo' }),
    ];
    const rows = buildTrace({ events, toolCalls: [] }).rows;
    expect(rows.map((r) => [r.label, r.end, r.status])).toEqual([
      ['main', null, 'working'],
      ['solo', null, 'connected'],
    ]);
  });

  it('shows one gap per range, between the spans around the hole', () => {
    const events = [
      ev('agent.connected', 0, 'main', { agentName: 'main' }, { sequence: 1 }),
      ev(
        'agent.connected',
        1,
        'worker',
        { agentName: 'worker', parentExternalAgentId: 'main' },
        { sequence: 2 },
      ),
      // HQ records the hole (sequences 3–4) once per affected agent, at the next known event.
      ev(
        'event.gap.detected',
        6,
        'main',
        { fromSequence: 3, toSequence: 4 },
        { sequence: 4, adapterId: 'hq' },
      ),
      ev(
        'event.gap.detected',
        6,
        'worker',
        { fromSequence: 3, toSequence: 4 },
        { sequence: 4, adapterId: 'hq' },
      ),
      ev('agent.completed', 6, 'main', {}, { sequence: 5 }),
    ];
    const calls = [
      tool('main', 'before', 2, 3, 'completed'),
      tool('main', 'after', 7, 8, 'completed'),
    ];
    expect(shape(events, calls)).toEqual([
      'agent:main:idle:closed',
      '  agent:worker:connected:open',
      '  tool:before:completed:closed',
      '  gap:sequence 3–4 누락:gap:closed',
      '  tool:after:completed:closed',
    ]);
  });

  it('prefers the read model status when given, and survives a parent cycle', () => {
    const events = [
      ev('agent.connected', 0, 'a', { agentName: 'a', parentExternalAgentId: 'b' }),
      ev('agent.connected', 1, 'b', { agentName: 'b', parentExternalAgentId: 'a' }),
    ];
    const rows = buildTrace({
      events,
      toolCalls: [],
      agentStatus: new Map([['id_a', 'unknown']]),
    }).rows;
    expect(rows.map((r) => r.label).sort()).toEqual(['a', 'b']);
    expect(rows.find((r) => r.label === 'a')?.status).toBe('unknown');
  });

  it('keeps tasks and tool calls whose agent has no event here, under an explicit heading', () => {
    const events = [
      ev('agent.connected', 0, 'main', { agentName: 'main' }),
      {
        ...ev('task.created', 1, 'x', { title: 'Orphan' }, { taskId: 't9' }),
        agentInstanceId: undefined,
      },
    ] as EventView[];
    const rows = shape(events, [tool('ghost', 'g1', 2, 3, 'completed')]);
    expect(rows).toEqual([
      'agent:main:connected:open',
      'agent:이 범위에서 확인되지 않은 Agent:unknown:open',
      '  task:Orphan:queued:open',
      '  tool:g1:completed:closed',
    ]);
  });

  it('puts a gap that names no agent at the top level, in time order, and names parents', () => {
    const gap = ev(
      'event.gap.detected',
      5,
      'x',
      { fromSequence: 2, toSequence: 3 },
      { adapterId: 'hq' },
    );
    const events = [
      ev('agent.connected', 0, 'main', { agentName: 'main' }),
      { ...gap, agentInstanceId: undefined } as EventView,
      ev('agent.connected', 9, 'late', { agentName: 'late' }),
    ];
    const trace = buildTrace({ events, toolCalls: [tool('main', 'm', 1, 2, 'completed')] });
    expect(trace.rows.map((r) => `${r.kind}:${r.parent ?? '-'}`)).toEqual([
      'agent:-',
      'tool:main',
      'gap:-',
      'agent:-',
    ]);
  });

  it('does not reopen a finished agent span for a source gap record', () => {
    const events = [
      ev('agent.connected', 0, 'main', { agentName: 'main' }),
      ev('agent.completed', 1, 'main'),
      ev('event.gap.detected', 2, 'main', { reason: 'bridge_quarantined' }),
    ];
    expect(shape(events, [])).toEqual([
      'agent:main:idle:closed',
      '  gap:bridge_quarantined:gap:closed',
    ]);
  });

  it('points each span at the event its status rests on (HQ-307)', () => {
    const events = delegation();
    const trace = buildTrace({ events, toolCalls: tools });
    const byLabel = new Map(trace.rows.map((r) => [r.label, r.evidence]));
    const seqOf = (type: string, agent: string) =>
      events.find((e) => e.type === type && e.agentInstanceId === `id_${agent}`)!.storeSequence;
    expect(byLabel.get('worker')).toBe(seqOf('agent.completed', 'worker'));
    expect(byLabel.get('main')).toBe(seqOf('agent.connected', 'main'));
    expect(byLabel.get('Feature')).toBe(
      events.find((e) => e.type === 'task.completed')!.storeSequence,
    );
    expect(byLabel.get('w1')).toBe('1'); // the tool call's lastStoreSequence
  });

  it('finds the latest status event of an agent, in projector order', () => {
    const connected = ev('agent.connected', 0, 'main', { agentName: 'main' });
    const working = ev('agent.status.changed', 5, 'main', { status: 'working' });
    const tool = ev('tool.call.started', 6, 'main', { toolName: 'Bash', externalToolCallId: 'x' });
    const late = ev('agent.status.changed', 3, 'main', { status: 'waiting' }); // arrives last
    expect(statusEvidence([connected, working, tool, late])).toEqual({
      storeSequence: working.storeSequence,
      status: 'working',
    });
    expect(statusEvidence([tool])).toBeNull();
    const gap = ev('event.gap.detected', 9, 'main', { fromSequence: 1, toSequence: 2 });
    expect(statusEvidence([working, gap])?.status).toBe('unknown');
  });
});
