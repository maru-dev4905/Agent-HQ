import { INGEST_LIMITS, ingestResponseSchema } from '@agent-hq/contracts';
import type { IncomingAgentEvent } from '@agent-hq/events';
import type { Credentials } from './credentials.js';
import { backoffMs, MAX_RETRY_AFTER_MS } from './heartbeat.js';
import type { Outbox, PendingEvent } from './outbox.js';

/**
 * Sends outbox events to `POST /events` (ADR-0007 §5, §6). At-least-once delivery plus
 * idempotency keys: a batch that may or may not have arrived is simply sent again.
 * Responses that will never change are quarantined event by event (counts and codes only),
 * and the loss is shown in HQ as a source-side gap.
 */

export const BATCH_LIMITS = {
  maxEvents: INGEST_LIMITS.maxBatchEvents,
  maxBytes: 256 * 1024,
} as const;

export type SendOutcome =
  | { kind: 'idle' }
  | { kind: 'sent'; count: number }
  /** Some events were set aside; the rest is sent on the next step. */
  | { kind: 'quarantined'; count: number; code: string }
  | { kind: 'split' }
  | { kind: 'wait'; ms: number; reason: string }
  | { kind: 'config_error'; ms: number }
  | { kind: 'unauthorized' };

export interface QuarantineRecord {
  at: string;
  count: number;
  /** HTTP status and error code, e.g. `400 VALIDATION_FAILED`. Never an event value. */
  code: string;
  types: string[];
}

export interface SenderDeps {
  outbox: Outbox;
  credentials: Credentials;
  fetch: typeof fetch;
  now: () => Date;
  random: () => number;
  /** Called with the quarantined events, to record the gap and the counts. */
  onQuarantine: (events: IncomingAgentEvent[], record: QuarantineRecord) => void;
  cancel?: AbortSignal;
}

const MAX_BACKOFF_MS = 60_000;
const TIMEOUT_MS = 15_000;

/** Takes the head of the queue up to the batch limits (at least one event). */
function takeBatch(pending: readonly PendingEvent[], limitEvents: number): PendingEvent[] {
  const batch: PendingEvent[] = [];
  let bytes = 2;
  for (const item of pending) {
    const size = Buffer.byteLength(JSON.stringify(item.event)) + 1;
    if (batch.length > 0 && (batch.length >= limitEvents || bytes + size > BATCH_LIMITS.maxBytes))
      break;
    batch.push(item);
    bytes += size;
  }
  return batch;
}

interface ErrorBody {
  code?: string;
  indexes: number[];
}

/** Reads only the error code and the `events.N` indexes of an error response. */
async function errorBody(response: Response): Promise<ErrorBody | null> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    // The body never arrived (connection dropped): that is not a refusal of the events.
    return null;
  }
  try {
    const body = JSON.parse(text) as { error?: { code?: unknown; issues?: unknown } };
    const issues = Array.isArray(body.error?.issues)
      ? (body.error.issues as { path?: unknown }[])
      : [];
    const indexes = issues.flatMap((issue) => {
      const m = typeof issue.path === 'string' ? /^events\.(\d+)(\.|$)/.exec(issue.path) : null;
      return m === null ? [] : [Number(m[1])];
    });
    return {
      ...(typeof body.error?.code === 'string' ? { code: body.error.code } : {}),
      indexes: [...new Set(indexes)],
    };
  } catch {
    return { indexes: [] };
  }
}

export class Sender {
  private failures = 0;
  /** Shrinks after 413 or an unexplained 400, so an oversized or bad event is isolated. */
  private limit: number = BATCH_LIMITS.maxEvents;

  constructor(private readonly deps: SenderDeps) {}

  private quarantine(batch: PendingEvent[], indexes: number[], code: string): SendOutcome {
    const chosen = new Set(indexes.filter((i) => i >= 0 && i < batch.length));
    // Indexes outside the batch explain nothing: narrow down as if none were given.
    if (chosen.size === 0) return this.narrow(batch, code);
    // Only the head can be advanced past: quarantine the leading chosen events, then the
    // rest of the batch is retried on the next step without them.
    let lead = 0;
    while (lead < batch.length && chosen.has(lead)) lead += 1;
    if (lead === 0) {
      // The first event is fine: send the events before the first bad one on their own.
      this.limit = Math.max(1, Math.min(...chosen));
      return { kind: 'split' };
    }
    const events = batch.slice(0, lead).map((p) => p.event);
    // Record first, then move past: a crash in between shows the loss twice rather than
    // not at all (ADR-0007 §5: a duplicate display is better than a hidden one).
    this.deps.onQuarantine(events, {
      at: this.deps.now().toISOString(),
      count: events.length,
      code,
      types: [...new Set(events.map((e) => e.type))],
    });
    this.deps.outbox.advance(lead);
    return { kind: 'quarantined', count: lead, code };
  }

  /** Halves the batch; a single event that is still refused is quarantined. */
  private narrow(batch: PendingEvent[], code: string): SendOutcome {
    if (batch.length > 1) {
      this.limit = Math.max(1, Math.floor(batch.length / 2));
      return { kind: 'split' };
    }
    return this.quarantine(batch, [0], code);
  }

  /** One step: send the head batch and act on the answer. */
  async step(): Promise<SendOutcome> {
    const batch = takeBatch(this.deps.outbox.peek(), this.limit);
    if (batch.length === 0) return { kind: 'idle' };
    const { credentials } = this.deps;
    let response: Response;
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    try {
      response = await this.deps.fetch(`${credentials.apiUrl}/events`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          authorization: `Bearer ${credentials.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ events: batch.map((p) => p.event) }),
        signal:
          this.deps.cancel === undefined ? timeout : AbortSignal.any([this.deps.cancel, timeout]),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : 'Error';
      return this.backoff(name === 'TimeoutError' ? 'timeout' : 'unreachable');
    }

    if (response.ok) {
      // Only HQ's own answer counts as delivered: another server on the address must not
      // make the Bridge drop events it never stored.
      let accepted: boolean;
      try {
        const body = ingestResponseSchema.safeParse(await response.json());
        // Each result must answer the event sent at that place, key for key.
        accepted =
          body.success &&
          body.data.results.length === batch.length &&
          body.data.results.every((r, i) => r.idempotencyKey === batch[i]?.event.idempotencyKey);
      } catch {
        accepted = false;
      }
      if (!accepted) return { kind: 'config_error', ms: MAX_BACKOFF_MS };
      this.deps.outbox.advance(batch.length);
      this.failures = 0;
      // Grow back gradually after a split, so the oversized batch is not resent at once.
      this.limit = Math.min(BATCH_LIMITS.maxEvents, this.limit * 2);
      return { kind: 'sent', count: batch.length };
    }
    const status = response.status;
    if (status === 401) {
      await response.body?.cancel();
      return { kind: 'unauthorized' };
    }
    if (status === 429 || status === 503) {
      const header = response.headers.get('retry-after');
      await response.body?.cancel();
      if (header !== null && /^\d{1,5}$/.test(header)) {
        return {
          kind: 'wait',
          ms: Math.max(1000, Math.min(Number(header) * 1000, MAX_RETRY_AFTER_MS)),
          reason: `HTTP ${status}`,
        };
      }
      return this.backoff(`HTTP ${status}`);
    }
    if (status >= 500) {
      await response.body?.cancel();
      return this.backoff(`HTTP ${status}`);
    }
    const body = await errorBody(response);
    if (body === null) return this.backoff(`HTTP ${status} (no body)`);
    // The code comes from the server: keep it only if it looks like one of ours.
    const safeCode =
      body.code !== undefined && /^[A-Z_]{1,40}$/.test(body.code) ? body.code : 'UNKNOWN';
    const code = `${status} ${safeCode}`;
    if (body.indexes.length > 0 && (status === 400 || status === 403 || status === 409)) {
      return this.quarantine(batch, body.indexes, code);
    }
    // Too large, or invalid without naming an event: narrow it down by halving (ADR-0007 §5).
    if (status === 413 || status === 400 || status === 409) return this.narrow(batch, code);
    // Anything else (403 Host/Origin, 404, 405, 415, …) says nothing about the events: the
    // address or the server is wrong. Keep everything and retry slowly.
    return { kind: 'config_error', ms: MAX_BACKOFF_MS };
  }

  private backoff(reason: string): SendOutcome {
    const ms = backoffMs(this.failures, MAX_BACKOFF_MS, this.deps.random);
    this.failures += 1;
    return { kind: 'wait', ms, reason };
  }
}
