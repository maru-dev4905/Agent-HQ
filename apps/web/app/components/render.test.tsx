import type { AgentView, ConnectionView, EventView } from '@agent-hq/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ConnectionList } from './connections';
import { AgentRoster } from './roster';
import { EventTimeline } from './timeline';
import { EventDetail } from './event-detail';
import { ToolCallList } from './tool-calls';

// Strings an agent could put in its name, task title or tool summary (HQ-109 AC, security T5).
const XSS = [
  '<img src=x onerror=alert(1)>',
  '<script>alert(1)</script>',
  '"><svg onload=alert(1)>',
  'javascript:alert(1)',
];

const agent = (name: string): AgentView => ({
  agentInstanceId: 'a1',
  connectionId: 'c1',
  observedStatus: 'unknown',
  reportedStatus: 'working',
  rawStatus: name,
  agentName: name,
  roleHint: name,
  parentExternalAgentId: null,
  executionLocation: null,
  lastEventType: 'tool.call.started',
  lastEventAt: '2026-11-25T00:00:00.000Z',
  lastReceivedAt: '2026-11-25T00:00:00.000Z',
  lastStoreSequence: '1',
  connectionLostAt: '2026-11-25T00:01:00.000Z',
  stale: false,
});

const event = (text: string): EventView => ({
  storeSequence: '1',
  id: 'e1',
  workspaceId: 'local',
  connectionId: 'c1',
  type: 'tool.call.started',
  schemaVersion: 1,
  occurredAt: '2026-11-25T00:00:00.000Z',
  receivedAt: '2026-11-25T00:00:00.000Z',
  idempotencyKey: 'k',
  correlationId: 'r',
  agentInstanceId: 'a1',
  source: {},
  payload: { toolName: text, summary: text },
});

describe('rendering agent content', () => {
  it('escapes agent-provided text instead of interpreting it as HTML', () => {
    for (const text of XSS) {
      const html =
        renderToStaticMarkup(
          <AgentRoster agents={[agent(text)]} tasks={[]} staleThresholdMs={60_000} now={0} />,
        ) +
        renderToStaticMarkup(<EventTimeline events={[event(text)]} agents={[agent(text)]} />) +
        renderToStaticMarkup(<EventDetail event={{ ...event(text), type: text }} />) +
        renderToStaticMarkup(
          <ToolCallList
            truncated={false}
            toolCalls={[
              {
                connectionId: 'c1',
                externalToolCallId: text,
                externalSessionId: null,
                agentInstanceId: 'a1',
                toolName: text,
                serverName: text,
                status: 'failed',
                errorCode: text,
                startedAt: null,
                endedAt: null,
                durationMs: null,
                notExecutedAt: null,
                lastStoreSequence: '1',
              },
            ]}
          />,
        );
      // No element or attribute came from the text: it is shown, escaped, as text.
      expect(html).not.toMatch(/<(img|script|svg)\b/i);
      expect(html).not.toMatch(/<[^>]*\son(error|load)=/i);
      expect(html).not.toContain('href="javascript:');
      expect(html).toContain(
        text
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;')
          .replaceAll('"', '&quot;'),
      );
    }
  });

  it('shows a task waiting for approval as the current task', () => {
    const task = {
      taskId: 't1',
      connectionId: 'c1',
      agentInstanceId: 'a1',
      status: 'waiting_approval' as const,
      title: 'Deploy',
      parentExternalTaskId: null,
      lastEventType: 'task.started',
      lastEventAt: '2026-11-25T00:00:00.000Z',
      lastReceivedAt: '2026-11-25T00:00:00.000Z',
      lastStoreSequence: '2',
    };
    const html = renderToStaticMarkup(
      <AgentRoster agents={[agent('main')]} tasks={[task]} staleThresholdMs={60_000} now={0} />,
    );
    expect(html).toContain('승인 대기');
    expect(html).toContain('Deploy');
  });

  it('shows status with icon and text, and explains unknown', () => {
    const html = renderToStaticMarkup(
      <AgentRoster agents={[agent('main')]} tasks={[]} staleThresholdMs={60_000} now={0} />,
    );
    expect(html).toContain('알 수 없음');
    expect(html).toContain('연결이 끊긴 뒤 소식이 없음');
  });
});

const connection = (capabilities: ConnectionView['capabilities']): ConnectionView => ({
  connectionId: 'c1',
  adapterId: 'claude-code',
  runtime: 'claude-code',
  displayName: null,
  status: 'connected',
  lastHeartbeatAt: '2026-12-09T00:00:00.000Z',
  tokenExpiresAt: '2027-01-01T00:00:00.000Z',
  revokedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  capabilities,
  capabilitiesReportedAt: capabilities === null ? null : '2026-12-09T00:00:00.000Z',
});

describe('ConnectionList capabilities (HQ-210)', () => {
  it('shows a connection that never declared capabilities as unknown', () => {
    const html = renderToStaticMarkup(<ConnectionList connections={[connection(null)]} />);
    expect(html).toContain('알 수 없음 (선언 안 함)');
    expect(html).not.toContain('지원 안 함');
  });

  it('lists each declared item as supported or not, and never shows a control as available', () => {
    const html = renderToStaticMarkup(
      <ConnectionList
        connections={[
          connection({
            adapterVersion: '0.1.0',
            modes: { attached: true, managed: false },
            events: ['agent.connected'],
            controls: { pause: 'unsupported', resume: 'unsupported', cancel: 'unsupported' },
            features: {
              subagents: true,
              toolEvents: true,
              messageEvents: false,
              tokenUsage: false,
              artifacts: false,
              replay: false,
              reconciliation: false,
            },
          }),
        ]}
      />,
    );
    expect(html).toMatch(
      /Subagent <span class="badge tone-ok"><span aria-hidden="true">✔<\/span> 지원/,
    );
    expect(html).toMatch(
      /토큰 사용량 <span class="badge tone-off"><span aria-hidden="true">✖<\/span> 지원 안 함/,
    );
    for (const control of ['일시정지', '재개', '취소']) {
      expect(html).toMatch(
        new RegExp(
          `${control} <span class="badge tone-off"><span aria-hidden="true">✖</span> 지원 안 함`,
        ),
      );
    }
    // No button or link: controls are text only.
    expect(html).not.toMatch(/<button|<a /);
    expect(html).toContain('adapter 0.1.0');
  });

  it('never shows an adapter-supported control as an available action', () => {
    const html = renderToStaticMarkup(
      <ConnectionList
        connections={[
          connection({
            modes: { attached: true, managed: false },
            events: [],
            controls: { pause: 'supported', resume: 'conditional', cancel: 'unsupported' },
            features: {
              subagents: false,
              toolEvents: false,
              messageEvents: false,
              tokenUsage: false,
              artifacts: false,
              replay: false,
              reconciliation: false,
            },
          }),
        ]}
      />,
    );
    expect(html).toContain('Adapter 지원 · HQ 제어 없음');
    expect(html).toContain('Adapter 조건부 · HQ 제어 없음');
    expect(html).not.toMatch(/일시정지 <span class="badge tone-ok"/);
  });

  it('renders source-declared version strings as text only (security T5)', () => {
    const html = renderToStaticMarkup(
      <ConnectionList
        connections={[
          connection({
            adapterVersion: '<img src=x onerror=alert(1)>',
            runtimeVersion: '<script>x</script>',
            modes: { attached: true, managed: false },
            events: [],
            controls: { pause: 'unsupported', resume: 'unsupported', cancel: 'unsupported' },
            features: {
              subagents: false,
              toolEvents: false,
              messageEvents: false,
              tokenUsage: false,
              artifacts: false,
              replay: false,
              reconciliation: false,
            },
          }),
        ]}
      />,
    );
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script>');
    expect(html).toContain(
      'adapter &lt;img src=x onerror=alert(1)&gt; · runtime &lt;script&gt;x&lt;/script&gt;',
    );
  });

  describe('long timelines (HQ-308)', () => {
    it('renders rows in proportion to the window, not to the number of events', () => {
      const many = Array.from({ length: 10_000 }, (_, i) => ({
        ...event('x'),
        storeSequence: String(10_000 - i),
      }));
      const html = renderToStaticMarkup(<EventTimeline events={many} agents={[]} />);
      const rows = html.match(/<li\b/g)?.length ?? 0;
      expect(rows).toBeGreaterThan(0);
      expect(rows).toBeLessThan(40);
      expect(html).toContain('data-total="10000"');
      expect(html).toContain('aria-setsize="10000"');
      // A short list is rendered in full.
      const few = renderToStaticMarkup(<EventTimeline events={many.slice(0, 50)} agents={[]} />);
      expect(few.match(/<li\b/g)).toHaveLength(50);
    });
  });
});
