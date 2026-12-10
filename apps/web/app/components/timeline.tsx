'use client';

import type { AgentView, EventView } from '@agent-hq/contracts';
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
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
  style?: CSSProperties;
}) {
  const { event } = props;
  return (
    <li
      className={isGap(event) ? 'gap' : undefined}
      style={props.style}
      data-seq={event.storeSequence}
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

/** How far down the list a row that was on top can have moved after new events (anchoring). */
const ANCHOR_SEARCH = 1000;

/**
 * Renders only the rows in view plus a margin, so the DOM stays proportional to the window,
 * not to the number of events. Rows are absolutely positioned, keep their order in the DOM and
 * expose their position to assistive technology (aria-posinset / aria-setsize).
 * TD-014: the row holding keyboard focus stays rendered when scrolled out of view, and new
 * events arriving on top do not move what the reader is looking at once scrolled down.
 */
function VirtualList(props: { events: EventView[]; names: Map<string, string | null> }) {
  const [top, setTop] = useState(0);
  const [focused, setFocused] = useState<string | null>(null);
  const windowRef = useRef<HTMLDivElement>(null);
  const firstSeq = useRef<string | undefined>(undefined);
  const total = props.events.length;

  // Anchoring: if the reader has scrolled down and events were added above, scroll by as many
  // rows so the same events stay in view.
  useLayoutEffect(() => {
    const previous = firstSeq.current;
    firstSeq.current = props.events[0]?.storeSequence;
    const el = windowRef.current;
    if (el === null || previous === undefined || el.scrollTop === 0) return;
    if (props.events[0]?.storeSequence === previous) return; // nothing added on top
    const limit = Math.min(ANCHOR_SEARCH, props.events.length);
    for (let i = 1; i < limit; i += 1) {
      if (props.events[i]!.storeSequence === previous) {
        el.scrollTop += i * ROW_PX;
        setTop(el.scrollTop);
        return;
      }
    }
  }, [props.events]);

  const first = Math.max(0, Math.floor(top / ROW_PX) - OVERSCAN);
  const last = Math.min(total, Math.ceil((top + VIEW_PX) / ROW_PX) + OVERSCAN);
  const indexes: number[] = [];
  for (let i = first; i < last; i += 1) indexes.push(i);
  if (focused !== null) {
    const at = props.events.findIndex((e) => e.storeSequence === focused);
    if (at !== -1 && (at < first || at >= last)) {
      indexes.push(at);
      indexes.sort((a, b) => a - b);
    }
  }
  return (
    <div
      ref={windowRef}
      className="timeline-window"
      style={{ height: VIEW_PX }}
      onScroll={(e) => setTop(e.currentTarget.scrollTop)}
      onFocus={(e) => {
        const row = (e.target as HTMLElement).closest('li[data-seq]');
        setFocused(row?.getAttribute('data-seq') ?? null);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(null);
      }}
      tabIndex={0}
      role="region"
      aria-label={`Event Timeline, ${total}건 (스크롤해서 보기)`}
    >
      <ol className="timeline virtual" data-total={total} style={{ height: total * ROW_PX }}>
        {indexes.map((index) => {
          const event = props.events[index]!;
          return (
            <Item
              key={event.storeSequence}
              event={event}
              names={props.names}
              position={{ index, total }}
              style={{ top: index * ROW_PX }}
            />
          );
        })}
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
