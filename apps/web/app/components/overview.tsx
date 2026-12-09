import type { Overview } from '../../lib/overview';
import { agentLook, connectionLook, STALE_LOOK } from '../../lib/status';
import { StatusBadge } from './status-badge';

function Metric(props: { id: string; label: string; value: number; note?: string }) {
  return (
    <div className="metric" data-metric={props.id}>
      <dt>{props.label}</dt>
      <dd>
        <span className="value">{props.value}</span>
        {props.note !== undefined && <span className="sub"> {props.note}</span>}
      </dd>
    </div>
  );
}

/** Overview summary (HQ-304, ui-ux §4). Counts only; every status is icon + text. */
export function OverviewSummary({ summary }: { summary: Overview }) {
  return (
    <>
      <dl className="metrics">
        <Metric
          id="active"
          label="활성 Agent"
          value={summary.active}
          note={`/ 전체 ${summary.agents} (연결됨·작업 중·대기·유휴, 오래됨 제외)`}
        />
        <Metric id="unknown" label="알 수 없음" value={summary.unknown} />
        <Metric id="stale" label="오래됨" value={summary.stale} note="(최근 수신 없음)" />
        <Metric id="failed-tasks" label="실패 Task" value={summary.failedTasks} note="(누적)" />
        <Metric id="connections" label="Connection" value={summary.connections} />
      </dl>
      <h3>Agent 상태별</h3>
      <ul className="counts" aria-label="Agent 상태별 개수">
        {summary.byStatus.map(([status, count]) => (
          <li key={status} data-status={status}>
            <StatusBadge look={agentLook(status)} /> <span className="value">{count}</span>
          </li>
        ))}
        <li data-derived="stale">
          <StatusBadge look={STALE_LOOK} /> <span className="value">{summary.stale}</span>
        </li>
      </ul>
      <h3>Connection 상태별</h3>
      {summary.connectionsByStatus.length === 0 ? (
        <p className="empty">등록된 Connection이 없습니다.</p>
      ) : (
        <ul className="counts" aria-label="Connection 상태별 개수">
          {summary.connectionsByStatus.map(([status, count]) => (
            <li key={status} data-connection-status={status}>
              <StatusBadge look={connectionLook(status)} /> <span className="value">{count}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
