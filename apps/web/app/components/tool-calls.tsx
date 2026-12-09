import type { ToolCallView } from '@agent-hq/contracts';
import { toolLook } from '../../lib/status';
import { StatusBadge } from './status-badge';

const time = (iso: string | null) =>
  iso === null ? '—' : new Date(iso).toLocaleTimeString('ko-KR');

/** Duration as the runtime reported it; never computed from timestamps (HQ-301 contract). */
const duration = (ms: number | null) =>
  ms === null ? '보고 없음' : ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;

/** Tool activity of one agent (HQ-305), newest change first. */
export function ToolCallList(props: { toolCalls: ToolCallView[]; truncated: boolean }) {
  if (props.toolCalls.length === 0) return <p className="empty">관찰된 Tool 호출이 없습니다.</p>;
  return (
    <>
      <table className="stack" role="table">
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">Tool</th>
            <th role="columnheader">상태</th>
            <th role="columnheader">시작</th>
            <th role="columnheader">종료</th>
            <th role="columnheader">소요 시간</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {props.toolCalls.map((call) => (
            <tr key={`${call.connectionId}/${call.externalToolCallId}`} role="row" data-tool-call>
              <td role="cell" data-label="Tool">
                <span className="name">{call.toolName}</span>
                {call.serverName !== null && <span className="sub"> · {call.serverName}</span>}
                <div className="sub">{call.externalToolCallId}</div>
              </td>
              <td role="cell" data-label="상태">
                <StatusBadge look={toolLook(call.status)} />
                {call.errorCode !== null && call.status !== 'not_executed' && (
                  <div className="sub">오류: {call.errorCode}</div>
                )}
                {call.notExecutedAt !== null && call.status !== 'not_executed' && (
                  <div className="sub">
                    한때 &quot;실행 안 됨&quot;으로 기록됐다가 실제 결과가 늦게 도착함
                  </div>
                )}
              </td>
              <td role="cell" data-label="시작">
                {time(call.startedAt)}
              </td>
              <td role="cell" data-label="종료">
                {time(call.endedAt)}
              </td>
              <td role="cell" data-label="소요 시간">
                {duration(call.durationMs)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {props.truncated && <p className="sub">최근 {props.toolCalls.length}건만 보여 줍니다.</p>}
    </>
  );
}
