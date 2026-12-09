import type { AgentView, TaskView } from '@agent-hq/contracts';
import Link from 'next/link';
import { agentLook, isStale, STALE_LOOK, taskLook, unknownReason } from '../../lib/status';
import { StatusBadge } from './status-badge';

const CURRENT_TASK = new Set(['running', 'waiting_approval', 'waiting_external']);

const time = (iso: string) => new Date(iso).toLocaleTimeString('ko-KR');

export function AgentRoster(props: {
  agents: AgentView[];
  tasks: TaskView[];
  staleThresholdMs: number;
  now: number;
}) {
  if (props.agents.length === 0) {
    return <p className="empty">아직 관찰된 Agent가 없습니다.</p>;
  }
  return (
    <table className="stack" role="table">
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader">Agent</th>
          <th role="columnheader">상태</th>
          <th role="columnheader">현재 Task</th>
          <th role="columnheader">마지막 수신</th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {props.agents.map((agent) => {
          const reason = unknownReason(agent);
          const stale = isStale(agent.lastReceivedAt, props.staleThresholdMs, props.now);
          // Waiting for an approval or an external answer is still the agent's current task.
          const task = props.tasks.find(
            (t) => t.agentInstanceId === agent.agentInstanceId && CURRENT_TASK.has(t.status),
          );
          return (
            <tr key={agent.agentInstanceId} role="row">
              <td role="cell" data-label="Agent">
                <div className="name">
                  <Link href={`/agents/${encodeURIComponent(agent.agentInstanceId)}`}>
                    {agent.agentName ?? agent.agentInstanceId}
                  </Link>
                </div>
                {agent.roleHint !== null && <div className="sub">{agent.roleHint}</div>}
              </td>
              <td role="cell" data-label="상태">
                <StatusBadge look={agentLook(agent.observedStatus)} />
                {stale && <StatusBadge look={STALE_LOOK} />}
                {reason !== null && <div className="sub">{reason}</div>}
                {agent.rawStatus !== null && <div className="sub">원본: {agent.rawStatus}</div>}
              </td>
              <td role="cell" data-label="현재 Task">
                {task === undefined ? (
                  <span className="sub">—</span>
                ) : (
                  <>
                    <StatusBadge look={taskLook(task.status)} /> {task.title ?? task.taskId}
                  </>
                )}
              </td>
              <td role="cell" data-label="마지막 수신">
                <time dateTime={agent.lastReceivedAt}>{time(agent.lastReceivedAt)}</time>
                <div className="sub">{agent.lastEventType}</div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
