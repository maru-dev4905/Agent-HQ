import type { AgentView, ConnectionView, TaskView } from '@agent-hq/contracts';
import { describe, expect, it } from 'vitest';
import { overview } from './overview';

const agent = (observedStatus: string, lastReceivedAt = '2026-12-10T00:00:00.000Z') =>
  ({ observedStatus, lastReceivedAt }) as AgentView;
const task = (status: string) => ({ status }) as TaskView;
const connection = (status: string) => ({ status }) as ConnectionView;

describe('overview', () => {
  it('counts statuses as reported, with unknown and stale apart', () => {
    const now = Date.parse('2026-12-10T00:10:00.000Z');
    const result = overview({
      agents: [
        agent('working', '2026-12-10T00:09:59.000Z'),
        agent('idle'),
        agent('unknown'),
        agent('disconnected'),
        agent('failed'),
        agent('mystery'),
      ],
      tasks: [task('failed'), task('running'), task('failed')],
      connections: [connection('connected'), connection('disconnected'), connection('connected')],
      staleThresholdMs: 5 * 60_000,
      now,
    });
    expect(result).toMatchObject({
      agents: 6,
      active: 1, // idle went quiet past the threshold: stale, not active
      unknown: 1,
      stale: 5,
      failedTasks: 2,
      connections: 3,
      connectionsByStatus: [
        ['connected', 2],
        ['disconnected', 1],
      ],
    });
    // Every known status is listed (zero included), and an unexpected one is kept, not hidden.
    expect(result.byStatus).toEqual([
      ['connected', 0],
      ['working', 1],
      ['waiting', 0],
      ['idle', 1],
      ['failed', 1],
      ['disconnected', 1],
      ['unknown', 1],
      ['mystery', 1],
    ]);
  });

  it('is all zeros for an empty workspace', () => {
    const result = overview({
      agents: [],
      tasks: [],
      connections: [],
      staleThresholdMs: 1,
      now: 0,
    });
    expect(result).toMatchObject({ agents: 0, active: 0, unknown: 0, stale: 0, failedTasks: 0 });
  });
});
