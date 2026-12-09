import { describe, expect, it } from 'vitest';
import { connectionViewSchema } from '../query/index.js';
import { capabilitySnapshotSchema, reportCapabilitiesRequestSchema } from './index.js';

const valid = {
  adapterVersion: '0.1.0',
  modes: { attached: true, managed: false },
  events: ['agent.connected', 'tool.call.started'],
  controls: { pause: 'unsupported', resume: 'unsupported', cancel: 'unsupported' },
  features: {
    subagents: true,
    toolEvents: true,
    messageEvents: false,
    tokenUsage: false,
    artifacts: false,
    replay: false,
    reconciliation: false,
  },
};

describe('capability snapshot contract (HQ-208)', () => {
  it('accepts a complete snapshot', () => {
    expect(capabilitySnapshotSchema.parse(valid)).toEqual(valid);
    expect(reportCapabilitiesRequestSchema.safeParse({ capabilities: valid }).success).toBe(true);
  });

  it.each([
    ['an unknown control value', { ...valid, controls: { ...valid.controls, pause: 'yes' } }],
    ['an unknown key (no typo can read as supported)', { ...valid, featurs: {} }],
    ['an unknown event type', { ...valid, events: ['agent.teleported'] }],
    ['a repeated event type', { ...valid, events: ['agent.connected', 'agent.connected'] }],
    ['a missing feature', { ...valid, features: { subagents: true } }],
    ['a non-boolean mode', { ...valid, modes: { attached: 'yes', managed: false } }],
    ['an empty version', { ...valid, adapterVersion: '' }],
  ])('refuses %s', (_label, snapshot) => {
    expect(capabilitySnapshotSchema.safeParse(snapshot).success).toBe(false);
  });

  it('distinguishes "never declared" (null) from "all unsupported"', () => {
    const base = {
      connectionId: 'c',
      adapterId: 'a',
      runtime: 'r',
      displayName: null,
      status: 'connected',
      lastHeartbeatAt: null,
      tokenExpiresAt: '2026-12-31T00:00:00.000Z',
      revokedAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      capabilitiesReportedAt: null,
    };
    expect(connectionViewSchema.parse({ ...base, capabilities: null }).capabilities).toBeNull();
    const none = {
      ...valid,
      features: Object.fromEntries(Object.keys(valid.features).map((k) => [k, false])),
    };
    expect(connectionViewSchema.parse({ ...base, capabilities: none }).capabilities).toEqual(none);
  });
});
