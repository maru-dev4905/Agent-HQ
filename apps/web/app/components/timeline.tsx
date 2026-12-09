'use client';

import type { AgentView, EventView } from '@agent-hq/contracts';
import { useState } from 'react';
import { isGap, summarize } from '../../lib/events';
import { EvidenceLink } from '../developer-mode';

/** Above this many events the list renders only the rows in view (HQ-308, ui-ux §8). */
export const VIRTUALIZE_AT = 200;
/** Fixed row height of the virtual list (CSS `.timeline.virtual li`). */
export const ROW_PX = 40;
const VIEW_PX = 480;
const OVERSCAN = 10;

function Item(props: {
  event: EventView;
  names: Map<string, string | null>;
  position?: { index: number; total: number };
}) {
  const { event } = props;
  return (
    <li
      className={isGap(event) ? 'gap' : undefined}
      {...(props.position === undefined
        ? {}
        : { 'aria-posinset': props.position.index + 1, 'aria-setsize': props.position.total })}
    >
      <time dateTime={event.occurredAt}>
        {new Date(event.occurredAt).toLocaleTimeString('ko-KR')}
      </time>
      <span className="type">
        {isGap(event) && <span aria-hidden="true">⚠ </span>}
        {event.type}
      </span>
      <span className="agent">
        {event.agentInstanceId === undefined
          ? ''
          : (props.names.get(event.agentInstanceId) ?? event.agentInstanceId)}
      </span>
      <span className="summary">
        {summarize(event)} <EvidenceLink sequence={event.storeSequence} label="원본" />
      </span>
    </li>
  );
}

/**
 * Renders only the rows in view plus a margin, so the DOM stays proportional to the window,
 * not to the number of events. Rows keep their order and expose their position to assistive
 * technology (aria-posinset / aria-setsize).
 */
function VirtualList(props: { events: EventView[]; names: Map<string, string | null> }) {
  const [top, setTop] = useState(0);
  const total = props.events.length;
  const first = Math.max(0, Math.floor(top / ROW_PX) - OVERSCAN);
  const last = Math.min(total, Math.ceil((top + VIEW_PX) / ROW_PX) + OVERSCAN);
  return (
    <div
      className="timeline-window"
      style={{ height: VIEW_PX }}
      onScroll={(e) => setTop(e.currentTarget.scrollTop)}
      tabIndex={0}
      role="region"
      aria-label={`Event Timeline, ${total}건 (스크롤해서 보기)`}
    >
      <ol
        className="timeline virtual"
        data-total={total}
        style={{ height: total * ROW_PX, paddingTop: first * ROW_PX }}
      >
        {props.events.slice(first, last).map((event, i) => (
          <Item
            key={event.storeSequence}
            event={event}
            names={props.names}
            position={{ index: first + i, total }}
          />
        ))}
      </ol>
    </div>
  );
}

export function EventTimeline(props: { events: EventView[]; agents: AgentView[] }) {
  if (props.events.length === 0) return <p className="empty">아직 받은 Event가 없습니다.</p>;
  const names = new Map(props.agents.map((a) => [a.agentInstanceId, a.agentName]));
  if (props.events.length > VIRTUALIZE_AT) {
    return <VirtualList events={props.events} names={names} />;
  }
  return (
    <ol className="timeline" data-total={props.events.length}>
      {props.events.map((event) => (
        <Item key={event.storeSequence} event={event} names={names} />
      ))}
    </ol>
  );
}
