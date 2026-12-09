'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useMemo } from 'react';
import { agentLook, taskLook, toolLook, type StatusLook } from '../../lib/status';
import { buildTrace, type TraceRow } from '../../lib/trace';
import { StatusBadge } from '../components/status-badge';
import { EvidenceLink } from '../developer-mode';
import { useWorkspace } from '../workspace';
import { MAX_PAGES, useSessionData, useSessions, type SessionRef } from './use-trace';

const GAP_LOOK: StatusLook = { icon: '⚠', label: '누락 구간', tone: 'unknown' };
const OPEN_LOOK: StatusLook = { icon: '…', label: '끝나지 않음', tone: 'unknown' };

const time = (ms: number | null) => (ms === null ? '—' : new Date(ms).toLocaleTimeString('ko-KR'));

function look(row: TraceRow): StatusLook {
  switch (row.kind) {
    case 'agent':
      return agentLook(row.status);
    case 'task':
      return taskLook(row.status);
    case 'tool':
      return toolLook(row.status);
    case 'gap':
      return GAP_LOOK;
  }
}

function seconds(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** Duration text: tools as the runtime reported; other spans from their source times. */
function durationText(row: TraceRow): string | null {
  if (row.kind === 'gap') return null;
  if (row.kind === 'tool') {
    return row.reportedDurationMs === null ? null : `${seconds(row.reportedDurationMs)} (보고값)`;
  }
  if (row.start === null || row.end === null) return null;
  return `${seconds(row.end - row.start)} (시각 차이)`;
}

const KIND: Record<TraceRow['kind'], string> = {
  agent: 'Agent',
  task: 'Task',
  tool: 'Tool',
  gap: '누락',
};

function Row({ row, from, to }: { row: TraceRow; from: number; to: number }) {
  const span = Math.max(1, to - from);
  const start = row.start ?? row.end ?? from;
  const end = row.end ?? to;
  const left = ((start - from) / span) * 100;
  const width = Math.max(0.5, ((end - start) / span) * 100);
  // A heading row (no times at all) has no bar and is not an "open" span.
  const heading = row.start === null && row.end === null;
  const open = !heading && row.kind !== 'gap' && row.end === null;
  const duration = durationText(row);
  return (
    <li
      className={`trace-row kind-${row.kind}`}
      data-kind={row.kind}
      data-start={row.start ?? undefined}
      data-end={row.end ?? undefined}
      style={{ paddingLeft: `${row.depth * 16}px` }}
    >
      <div className="trace-text">
        {row.parent !== null && <span className="sr-only">{row.parent} 아래 </span>}
        <span className="sub">{KIND[row.kind]} · </span>
        {row.kind === 'agent' && row.agentInstanceId !== null ? (
          <Link href={`/agents/${encodeURIComponent(row.agentInstanceId)}`} className="name">
            {row.label}
          </Link>
        ) : (
          <span className="name">{row.label}</span>
        )}{' '}
        <StatusBadge look={look(row)} />
        {open && <StatusBadge look={OPEN_LOOK} />}
        {!heading && (
          <span className="sub">
            {' '}
            {row.kind === 'gap'
              ? time(row.start)
              : `${time(row.start)} → ${open ? '…' : time(row.end)}`}
            {duration !== null && ` · ${duration}`}
          </span>
        )}{' '}
        <EvidenceLink
          sequence={row.evidence}
          label={row.kind === 'tool' ? '마지막 변경 Event' : '근거 Event'}
        />
      </div>
      {!heading && (
        <div className="trace-track" aria-hidden="true">
          <div
            className={`trace-bar tone-${look(row).tone}${open ? ' open' : ''}`}
            style={{ marginLeft: `${left}%`, width: `${Math.min(width, 100 - left)}%` }}
          />
        </div>
      )}
    </li>
  );
}

function SessionTrace({ session }: { session: SessionRef }) {
  const { models } = useWorkspace();
  const { value, error } = useSessionData(session);
  const agentStatus = useMemo(
    () => new Map((models?.agents.agents ?? []).map((a) => [a.agentInstanceId, a.observedStatus])),
    [models],
  );
  const trace = useMemo(
    () =>
      value === null
        ? null
        : buildTrace({ events: value.events, toolCalls: value.toolCalls, agentStatus }),
    [value, agentStatus],
  );
  if (trace === null || value === null) {
    return (
      <p className="empty">{error === null ? '불러오는 중…' : `조회하지 못했습니다: ${error}`}</p>
    );
  }
  return (
    <>
      {error !== null && (
        <p className="error" role="alert">
          새로 고치지 못했습니다 (마지막으로 받은 내용): {error}
        </p>
      )}
      {value.truncated && (
        <p className="sub">
          세션이 길어 앞부분 일부만 그렸습니다 (Event 최대 {MAX_PAGES * 500}건, Tool 호출 최대
          500건).
        </p>
      )}
      {trace.rows.length > 0 && (
        <p className="sub">
          {time(trace.from)} ~ {time(trace.to)} · 막대는 소스 시각 기준이며, 끝나지 않은 span은
          마지막 시각까지 이어 그립니다.
        </p>
      )}
      {trace.rows.length === 0 ? (
        <p className="empty">이 세션에서 그릴 span이 없습니다.</p>
      ) : (
        <ol className="trace" aria-label="Trace">
          {trace.rows.map((row) => (
            <Row key={row.key} row={row} from={trace.from} to={trace.to} />
          ))}
        </ol>
      )}
    </>
  );
}

/** Trace view (HQ-306, ui-ux §4): pick a session, see its spans. */
export function TracePage() {
  const params = useSearchParams();
  const connectionId = params.get('connectionId');
  const externalSessionId = params.get('session');
  const selected =
    connectionId !== null && externalSessionId !== null
      ? { connectionId, externalSessionId }
      : null;
  const { value, error } = useSessions();
  const href = (s: SessionRef) =>
    `/trace?connectionId=${encodeURIComponent(s.connectionId)}&session=${encodeURIComponent(s.externalSessionId)}`;
  return (
    <>
      <h1>Trace</h1>
      <section aria-labelledby="sessions-title">
        <h2 id="sessions-title">세션</h2>
        {value === null ? (
          <p className="empty">
            {error === null ? '불러오는 중…' : `조회하지 못했습니다: ${error}`}
          </p>
        ) : value.sessions.length === 0 ? (
          <p className="empty">아직 관찰된 세션이 없습니다.</p>
        ) : (
          <ul className="plain sessions">
            {value.sessions.map((s) => {
              const isSelected =
                selected?.connectionId === s.connectionId &&
                selected.externalSessionId === s.externalSessionId;
              return (
                <li key={`${s.connectionId}/${s.externalSessionId}`}>
                  <Link href={href(s)} aria-current={isSelected ? 'true' : undefined}>
                    {s.externalSessionId}
                  </Link>{' '}
                  <span className="sub">
                    {new Date(s.lastReceivedAt).toLocaleString('ko-KR')} · Event {s.eventCount}건
                    {s.gapCount > 0 && ` · 누락 구간 ${s.gapCount}개`}
                    {s.ended ? ' · 종료됨' : ''}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {value?.truncated === true && (
          <p className="sub">최근 활동 순으로 세션 {value.sessions.length}개만 보여 줍니다.</p>
        )}
      </section>
      <section aria-labelledby="trace-title">
        <h2 id="trace-title">
          {selected === null ? 'Trace' : `Trace · ${selected.externalSessionId}`}
        </h2>
        {selected === null ? (
          <p className="empty">위에서 세션을 고르세요.</p>
        ) : (
          <SessionTrace session={selected} />
        )}
      </section>
    </>
  );
}
