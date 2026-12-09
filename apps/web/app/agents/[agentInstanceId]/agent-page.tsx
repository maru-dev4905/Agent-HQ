'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { agentLook, isStale, STALE_LOOK, unknownReason } from '../../../lib/status';
import { StatusBadge } from '../../components/status-badge';
import { useWorkspace } from '../../workspace';

/** Route values arrive encoded; a malformed one is shown as-is instead of crashing. */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Agent page (HQ-304: route and current state from the shared read models). Parent/child,
 * tasks, tool activity and its own timeline come with HQ-305 and are not shown before then.
 */
export function AgentPage() {
  const params = useParams<{ agentInstanceId: string }>();
  const id = safeDecode(params.agentInstanceId);
  const { models, loadError, now } = useWorkspace();
  const back = <Link href="/">← Operations로</Link>;
  if (models === null) {
    return (
      <>
        <p>{back}</p>
        <h1>Agent</h1>
        <p className="empty">{loadError === null ? '불러오는 중…' : '조회하지 못했습니다.'}</p>
      </>
    );
  }
  const agent = models.agents.agents.find((a) => a.agentInstanceId === id);
  if (agent === undefined) {
    return (
      <>
        <p>{back}</p>
        <h1>Agent</h1>
        <p className="empty">이 Workspace에서 관찰한 적 없는 Agent입니다.</p>
      </>
    );
  }
  const reason = unknownReason(agent);
  const stale = isStale(agent.lastReceivedAt, models.agents.staleThresholdMs, now);
  return (
    <>
      <p>{back}</p>
      <h1>{agent.agentName ?? agent.agentInstanceId}</h1>
      <section aria-labelledby="state-title">
        <h2 id="state-title">현재 상태</h2>
        <p>
          <StatusBadge look={agentLook(agent.observedStatus)} />
          {stale && <StatusBadge look={STALE_LOOK} />}
        </p>
        {reason !== null && <p className="sub">{reason}</p>}
        {agent.rawStatus !== null && <p className="sub">원본: {agent.rawStatus}</p>}
        <p className="sub">
          마지막 수신{' '}
          <time dateTime={agent.lastReceivedAt}>
            {new Date(agent.lastReceivedAt).toLocaleString('ko-KR')}
          </time>{' '}
          · {agent.lastEventType}
        </p>
      </section>
    </>
  );
}
