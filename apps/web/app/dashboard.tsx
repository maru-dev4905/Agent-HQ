'use client';

import { overview } from '../lib/overview';
import { ConnectionList as Connections } from './components/connections';
import { OverviewSummary } from './components/overview';
import { AgentRoster } from './components/roster';
import { EventTimeline } from './components/timeline';
import { TIMELINE_LIMIT, useWorkspace } from './workspace';

/** Operations overview (HQ-304): summary, agents, connections and the live timeline. */
export function Dashboard() {
  const { models, loadError, events, stream, now, hasOlder, olderCapped, loadingOlder, loadOlder } =
    useWorkspace();
  const live = stream === 'live';
  const notLive = !live && models !== null && (
    <p className="sub">실시간 연결이 없어 마지막으로 받은 내용을 보여 주고 있습니다.</p>
  );
  const pending = (
    <p className="empty">{loadError === null ? '불러오는 중…' : '조회하지 못했습니다.'}</p>
  );
  return (
    <>
      <h1>Operations</h1>
      <section aria-labelledby="overview-title">
        <h2 id="overview-title">Overview</h2>
        {notLive}
        {models === null ? (
          pending
        ) : (
          <OverviewSummary
            summary={overview({
              agents: models.agents.agents,
              tasks: models.tasks.tasks,
              connections: models.connections.connections,
              staleThresholdMs: models.agents.staleThresholdMs,
              now,
            })}
          />
        )}
      </section>
      <section aria-labelledby="agents-title">
        <h2 id="agents-title">Agent</h2>
        {models === null ? (
          pending
        ) : (
          <AgentRoster
            agents={models.agents.agents}
            tasks={models.tasks.tasks}
            staleThresholdMs={models.agents.staleThresholdMs}
            now={now}
          />
        )}
      </section>
      <section aria-labelledby="connections-title">
        <h2 id="connections-title">Connection</h2>
        {models !== null && <Connections connections={models.connections.connections} />}
      </section>
      <section aria-labelledby="timeline-title">
        <h2 id="timeline-title">Event Timeline</h2>
        <p className="sub">
          최근 {TIMELINE_LIMIT}건부터 보여 주고 새 Event를 이어 받습니다. 지금 {events.length}건.
        </p>
        <EventTimeline events={events} agents={models?.agents.agents ?? []} />
        {olderCapped && (
          <p className="sub">
            이 화면에 보관하는 Event 수의 상한({events.length}건)에 닿아 더 오래된 Event는 불러오지
            않습니다. 세션별 Event는 Trace에서 볼 수 있습니다.
          </p>
        )}
        {hasOlder && (
          <button type="button" onClick={loadOlder} disabled={loadingOlder}>
            {loadingOlder ? '불러오는 중…' : `이전 Event ${TIMELINE_LIMIT}건 더 보기`}
          </button>
        )}
      </section>
    </>
  );
}
