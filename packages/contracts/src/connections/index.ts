import { CONNECTION_STATUSES } from '@agent-hq/domain';
import { EVENT_TYPES, type EventType } from '@agent-hq/events';
import { z } from 'zod';

const shortText = z.string().trim().min(1).max(100);

/** POST /connections — register a source with a one-time registration code (HQ-103). */
export const registerConnectionRequestSchema = z.strictObject({
  registrationCode: z.string().min(1).max(200),
  adapterId: shortText,
  runtime: shortText,
  displayName: shortText.optional(),
});
export type RegisterConnectionRequest = z.infer<typeof registerConnectionRequestSchema>;

export const registerConnectionResponseSchema = z.object({
  connectionId: z.string(),
  workspaceId: z.string(),
  /** Shown exactly once. Send it as `Authorization: Bearer <token>`; HQ stores only a hash. */
  token: z.string(),
  tokenExpiresAt: z.iso.datetime(),
});
export type RegisterConnectionResponse = z.infer<typeof registerConnectionResponseSchema>;

/** POST /connections/:id/heartbeat — authenticated with the connection token. */
export const heartbeatResponseSchema = z.object({
  connectionId: z.string(),
  status: z.enum(CONNECTION_STATUSES),
  lastHeartbeatAt: z.iso.datetime(),
});
export type HeartbeatResponse = z.infer<typeof heartbeatResponseSchema>;

const controlSupport = z.enum(['supported', 'unsupported', 'conditional']);
const version = z.string().trim().min(1).max(64);

/**
 * What a connection's adapter can observe and control (adapter-spec §4, HQ-208). Declared by
 * the source; HQ stores the latest snapshot and the UI shows unsupported features as such.
 * Strict: an unknown key or value is refused, so a typo can never read as "supported".
 * No snapshot at all (a source that never declared one) is distinct from "all unsupported".
 */
export const capabilitySnapshotSchema = z.strictObject({
  /** Version of the adapter/bridge that made the declaration. */
  adapterVersion: version.optional(),
  /** Version of the observed runtime, when the adapter can tell (Claude Code cannot today). */
  runtimeVersion: version.optional(),
  modes: z.strictObject({ attached: z.boolean(), managed: z.boolean() }),
  /** Event types the adapter may emit. */
  events: z
    .array(z.enum(EVENT_TYPES as [EventType, ...EventType[]]))
    .max(EVENT_TYPES.length)
    .refine((list) => new Set(list).size === list.length, 'Event types must not repeat'),
  controls: z.strictObject({
    pause: controlSupport,
    resume: controlSupport,
    cancel: controlSupport,
  }),
  features: z.strictObject({
    subagents: z.boolean(),
    toolEvents: z.boolean(),
    messageEvents: z.boolean(),
    tokenUsage: z.boolean(),
    artifacts: z.boolean(),
    replay: z.boolean(),
    reconciliation: z.boolean(),
  }),
});
export type CapabilitySnapshot = z.infer<typeof capabilitySnapshotSchema>;

/**
 * PUT /connections/:id/capabilities — authenticated with the connection token. Replaces the
 * stored snapshot; sources send it when they start (a bridge upgrade may change it).
 */
export const reportCapabilitiesRequestSchema = z.strictObject({
  capabilities: capabilitySnapshotSchema,
});
export type ReportCapabilitiesRequest = z.infer<typeof reportCapabilitiesRequestSchema>;

export const reportCapabilitiesResponseSchema = z.object({
  connectionId: z.string(),
  capabilitiesReportedAt: z.iso.datetime(),
});
export type ReportCapabilitiesResponse = z.infer<typeof reportCapabilitiesResponseSchema>;
