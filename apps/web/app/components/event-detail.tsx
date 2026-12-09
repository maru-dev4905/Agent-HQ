import type { EventView } from '@agent-hq/contracts';

/**
 * A stored event exactly as the API returns it (after masking and field removal at ingest;
 * the original is never collected). Rendered only as text: React escapes it, and nothing of
 * it goes into attributes, URLs or HTML (HQ-307, security T5).
 */
export function EventDetail({ event }: { event: EventView }) {
  return (
    <>
      <dl className="facts">
        <dt>storeSequence</dt>
        <dd>{event.storeSequence}</dd>
        <dt>type</dt>
        <dd>{event.type}</dd>
        <dt>occurredAt</dt>
        <dd>{event.occurredAt}</dd>
        <dt>receivedAt</dt>
        <dd>{event.receivedAt}</dd>
      </dl>
      <pre className="raw" tabIndex={0} aria-label="저장된 Event JSON">
        {JSON.stringify(event, null, 2)}
      </pre>
    </>
  );
}
