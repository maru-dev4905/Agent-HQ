'use client';

import type { AgentView, TaskView } from '@agent-hq/contracts';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  agentLook,
  connectionLook,
  connectionReason,
  STALE_LOOK,
  staleReason,
  taskLook,
  unknownReason,
} from '../../../lib/status';
import { statusEvidence } from '../../../lib/trace';
import { Capabilities } from '../../components/connections';
import { EvidenceLink } from '../../developer-mode';
import { StatusBadge } from '../../components/status-badge';
import { EventTimeline } from '../../components/timeline';
import { ToolCallList } from '../../components/tool-calls';
import { useWorkspace } from '../../workspace';
import { AGENT_EVENT_LIMIT, useAgentDetail } from './use-agent-detail';

/** Route values arrive encoded; a malformed one is shown as-is instead of crashing. */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Only these mean a task is over; anything else (including unknown, draft) is not "past". */
const FINISHED_TASK = new Set(['succeeded', 'failed', 'cancelled', 'skipped']);
const when = (iso: string) => new Date(iso).toLocaleString('ko-KR');
const agentHref = (id: string) => `/agents/${encodeURIComponent(id)}`;

function AgentLink({ agent }: { agent: AgentView }) {
  return (
    <>
      <Link href={agentHref(agent.agentInstanceId)}>
        {agent.agentName ?? agent.agentInstanceId}
      </Link>{' '}
      <StatusBadge look={agentLook(agent.observedStatus)} />
      {agent.roleHint !== null && <span className="sub">{agent.roleHint}</span>}
    </>
  );
}

function TaskItems({ tasks }: { tasks: TaskView[] }) {
  return (
    <ul className="plain">
      {tasks.map((t) => (
        <li key={t.taskId}>
          <StatusBadge look={taskLook(t.status)} /> {t.title ?? t.taskId}{' '}
          <span className="sub">· {when(t.lastEventAt)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Agent detail (HQ-305, ui-ux §4 Agent Detail). */
export function AgentPage() {
  const params = useParams<{ agentInstanceId: string }>();
  const id = safeDecode(params.agentInstanceId);
  const { models, now } = useWorkspace();
  const data = useAgentDetail(id);
  const back = (
    <p>
      <Link href="/">← Operations로</Link>
    </p>
  );

  if (data.notFound) {
    return (
      <>
        {back}
        <h1>Agent</h1>
        <p className="empty">이 Workspace에서 관찰한 적 없는 Agent입니다.</p>
      </>
    );
  }
  if (data.detail === null) {
    return (
      <>
        {back}
        <h1>Agent</h1>
        <p className="empty">{data.error === null ? '불러오는 중…' : '조회하지 못했습니다.'}</p>
        {data.error !== null && (
          <p className="error" role="alert">
            조회 실패: {data.error}
          </p>
        )}
      </>
    );
  }

  const { agent, parent, children, staleThresholdMs } = data.detail;
  const unknown = unknownReason(agent);
  const stale = staleReason(agent.lastReceivedAt, staleThresholdMs, now);
  const connection = models?.connections.connections.find(
    (c) => c.connectionId === agent.connectionId,
  );
  const connectionText = connection === undefined ? null : connectionReason(connection);
  const tasks = (models?.tasks.tasks ?? []).filter((t) => t.agentInstanceId === id);
  const current = tasks.filter((t) => !FINISHED_TASK.has(t.status));
  const past = tasks.filter((t) => FINISHED_TASK.has(t.status));
  const explicitDisconnect = agent.observedStatus === 'disconnected';
  // Called "the evidence" only when it explains the status shown; otherwise (status decided
  // outside the recent events, or by a connection loss) it is just the agent's latest event.
  const found = statusEvidence(data.events);
  const evidence =
    found !== null && found.status === agent.observedStatus ? found.storeSequence : null;
  const reasons = [
    unknown,
    stale,
    explicitDisconnect
      ? `Agent가 스스로 연결 해제를 알렸습니다${agent.rawStatus !== null ? ` (사유: ${agent.rawStatus})` : ''}.`
      : null,
    connectionText,
  ].filter((r): r is string => r !== null);
  const names = [agent, ...(parent === null ? [] : [parent]), ...children];

  return (
    <>
      {back}
      <h1>{agent.agentName ?? agent.agentInstanceId}</h1>
      {data.error !== null && (
        <p className="error" role="alert">
          새로 고치지 못했습니다 (마지막으로 받은 내용): {data.error}
        </p>
      )}

      <section aria-labelledby="state-title">
        <h2 id="state-title">현재 상태</h2>
        <p data-agent-state>
          <StatusBadge look={agentLook(agent.observedStatus)} />
          {stale !== null && <StatusBadge look={STALE_LOOK} />}{' '}
          <EvidenceLink
            sequence={evidence ?? agent.lastStoreSequence}
            label={evidence === null ? '마지막 Event' : '상태의 근거 Event'}
          />
        </p>
        {reasons.length > 0 && (
          <ul className="plain reasons">
            {reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        )}

        {agent.rawStatus !== null && !explicitDisconnect && (
          <p className="sub">원본 상태: {agent.rawStatus}</p>
        )}
        <dl className="facts">
          <dt>역할</dt>
          <dd>{agent.roleHint ?? '보고 없음'}</dd>
          <dt>Runtime</dt>
          <dd>
            {connection === undefined
              ? '—'
              : `${connection.runtime} (${connection.displayName ?? connection.adapterId})`}
          </dd>
          <dt>실행 위치</dt>
          <dd>{agent.executionLocation ?? '보고 없음'}</dd>
          <dt>마지막 수신</dt>
          <dd>
            <time dateTime={agent.lastReceivedAt}>{when(agent.lastReceivedAt)}</time> ·{' '}
            {agent.lastEventType}
          </dd>
        </dl>
      </section>

      <section aria-labelledby="relations-title">
        <h2 id="relations-title">부모 / 자식</h2>
        <p>
          <span className="sub">부모 · </span>
          {parent !== null ? (
            <AgentLink agent={parent} />
          ) : agent.parentExternalAgentId !== null ? (
            <span className="sub">
              보고된 부모({agent.parentExternalAgentId})를 아직 관찰하지 못함
            </span>
          ) : (
            <span className="sub">없음 (최상위 Agent)</span>
          )}
        </p>
        {children.length === 0 ? (
          <p className="sub">자식 Agent 없음</p>
        ) : (
          <ul className="plain" aria-label="자식 Agent">
            {children.map((child) => (
              <li key={child.agentInstanceId}>
                <AgentLink agent={child} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="tasks-title">
        <h2 id="tasks-title">Task</h2>
        <h3>진행 중이거나 끝나지 않은 Task</h3>
        {current.length === 0 ? <p className="sub">없음</p> : <TaskItems tasks={current} />}
        <h3>끝난 Task</h3>
        {past.length === 0 ? <p className="sub">없음</p> : <TaskItems tasks={past} />}
      </section>

      <section aria-labelledby="tools-title">
        <h2 id="tools-title">Tool 활동</h2>
        <ToolCallList toolCalls={data.toolCalls} truncated={data.toolCallsTruncated} />
      </section>

      <section aria-labelledby="connection-title">
        <h2 id="connection-title">Connection</h2>
        {connection === undefined ? (
          <p className="sub">—</p>
        ) : (
          <>
            <p>
              <StatusBadge look={connectionLook(connection.status)} />{' '}
              <span className="name">{connection.displayName ?? connection.adapterId}</span>
            </p>
            <Capabilities connection={connection} />
          </>
        )}
      </section>

      <section aria-labelledby="agent-timeline-title">
        <h2 id="agent-timeline-title">Event Timeline (이 Agent의 최근 {AGENT_EVENT_LIMIT}건)</h2>
        <EventTimeline events={data.events} agents={names} />
      </section>
    </>
  );
}
