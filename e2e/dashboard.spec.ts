import { expect, test, type Page } from '@playwright/test';
import { scenarioLength, simulate, startApi, stopApi } from './harness.js';

/**
 * TS-06 (HQ-111): simulator → ingestion → dashboard, in a real browser. The page is opened
 * before the events are sent, so what it shows arrives over the live stream.
 */
test.afterEach(async () => {
  await stopApi();
});

const agentRows = (page: Page) =>
  page
    .locator('section', { has: page.getByRole('heading', { name: 'Agent', exact: true }) })
    .locator('tbody tr');

const agentRow = (page: Page, name: string) =>
  agentRows(page).filter({ has: page.locator('.name').getByText(name, { exact: true }) });

const connectionSection = (page: Page) =>
  page.locator('section', { has: page.getByRole('heading', { name: 'Connection', exact: true }) });

const timelineItems = (page: Page) => page.locator('ol.timeline > li');

async function openDashboard(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByText('실시간 수신 중')).toBeVisible();
  await expect(page.getByText('아직 관찰된 Agent가 없습니다.')).toBeVisible();
}

test('delegation: a main agent and its two subagents appear with their final states', async ({
  page,
}) => {
  const api = await startApi();
  const connection = await api.register();
  await openDashboard(page);

  const sent = await simulate(['--scenario', 'delegation', '--seed', '1'], connection);

  await expect(agentRows(page)).toHaveCount(3);
  for (const name of ['main', 'worker', 'reviewer']) {
    const row = agentRow(page, name);
    await expect(row).toHaveCount(1);
    // Every agent completed its work: idle, with the completion as the raw status.
    await expect(row).toContainText('유휴');
    await expect(row).toContainText('원본: completed');
    await expect(row).not.toContainText('알 수 없음');
  }
  // Every event sent shows up in the timeline exactly once.
  await expect(timelineItems(page)).toHaveCount(sent);
  await expect(timelineItems(page).filter({ hasText: 'agent.completed' })).toHaveCount(3);
  // The connection never sent a heartbeat: shown as registered, not as connected.
  await expect(connectionSection(page)).toContainText('등록됨(heartbeat 전)');
  // The simulator never declares capabilities: shown as unknown, not as capable (HQ-210).
  await expect(connectionSection(page)).toContainText('알 수 없음 (선언 안 함)');
});

test('capabilities: a declared snapshot shows each item, controls as not supported', async ({
  page,
}) => {
  const api = await startApi();
  const connection = await api.register();
  await api.declareCapabilities(connection);
  await page.goto('/');
  const section = connectionSection(page);
  await expect(section).toContainText('Subagent ✔ 지원');
  await expect(section).toContainText('토큰 사용량 ✖ 지원 안 함');
  for (const control of ['일시정지', '재개', '취소']) {
    await expect(section).toContainText(`${control} ✖ 지원 안 함`);
  }
  await expect(section.locator('button')).toHaveCount(0);
});

test('disconnect: lost events become a gap and the silent agent becomes unknown', async ({
  page,
}) => {
  const api = await startApi({
    HEARTBEAT_DEGRADED_MS: '1000',
    HEARTBEAT_DISCONNECTED_MS: '2000',
    HEALTH_CHECK_INTERVAL_MS: '500',
    GAP_GRACE_MS: '1000',
    GAP_CHECK_INTERVAL_MS: '500',
  });
  const connection = await api.register();
  await openDashboard(page);

  // The bridge dies mid-run: the scenario's closing agent.disconnected is never sent. The
  // scenario also loses a few events in transit (a sequence hole).
  const scenario = ['--scenario', 'failure-gap', '--seed', '4'];
  const total = await scenarioLength(scenario);
  await simulate([...scenario, '--cut-after', String(total - 1)], connection);
  // Its last heartbeat comes after the events, then silence: the connection loss is always
  // recorded after everything was received (a heartbeat before them could expire first).
  await api.heartbeat(connection);

  const row = agentRow(page, 'main');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('알 수 없음', { timeout: 15_000 });
  await expect(row).toContainText('연결이 끊긴 뒤 소식이 없음');
  await expect(connectionSection(page)).toContainText('⏏ 끊김');

  const gap = timelineItems(page).filter({ hasText: 'event.gap.detected' });
  await expect(gap).toHaveCount(1, { timeout: 15_000 });
  await expect(gap).toHaveClass(/gap/);
  await expect(gap).toContainText('⚠');
});

const API_PATH = '/hq-api/workspaces/local';

test('overview: every number equals the Query API answer at the same moment (HQ-304)', async ({
  page,
}) => {
  // Gap detection is pushed past the test: a late gap record would change the numbers.
  const api = await startApi({ GAP_GRACE_MS: '600000' });
  const connection = await api.register();
  await openDashboard(page);
  const sent = await simulate(['--scenario', 'failure-gap', '--seed', '2'], connection);
  await expect(timelineItems(page)).toHaveCount(sent);

  // The page shows what the read models said; once quiet, both must agree exactly.
  const get = async (path: string) =>
    (await (await page.request.get(`${API_PATH}${path}`)).json()) as Record<string, unknown>;
  const { agents, staleThresholdMs } = (await get('/agents')) as {
    agents: { observedStatus: string; lastReceivedAt: string }[];
    staleThresholdMs: number;
  };
  const { tasks } = (await get('/tasks')) as { tasks: { status: string }[] };
  const { connections } = (await get('/connections')) as { connections: unknown[] };
  const metric = (id: string) => page.locator(`[data-metric="${id}"] .value`);
  const now = Date.now();
  const stale = (a: { lastReceivedAt: string }) =>
    now - Date.parse(a.lastReceivedAt) > staleThresholdMs;
  // Mirrors ACTIVE_STATUSES in apps/web/lib/overview.ts; stale agents are not active.
  const active = agents.filter(
    (a) => ['connected', 'working', 'waiting', 'idle'].includes(a.observedStatus) && !stale(a),
  ).length;
  await expect(metric('active')).toHaveText(String(active));
  await expect(metric('unknown')).toHaveText(
    String(agents.filter((a) => a.observedStatus === 'unknown').length),
  );
  await expect(metric('failed-tasks')).toHaveText(
    String(tasks.filter((t) => t.status === 'failed').length),
  );
  await expect(metric('connections')).toHaveText(String(connections.length));
  await expect(metric('stale')).toHaveText(String(agents.filter(stale).length));
  for (const status of new Set(agents.map((a) => a.observedStatus))) {
    await expect(page.locator(`[data-status="${status}"] .value`)).toHaveText(
      String(agents.filter((a) => a.observedStatus === status).length),
    );
  }
  // The failure scenario fails a task: the number is not trivially zero.
  expect(tasks.some((t) => t.status === 'failed')).toBe(true);
});

test('overview: agents gone quiet past the threshold count as stale, not active (HQ-304)', async ({
  page,
}) => {
  const api = await startApi({ STALE_THRESHOLD_MS: '1000', GAP_GRACE_MS: '600000' });
  const connection = await api.register();
  await openDashboard(page);
  const sent = await simulate(['--scenario', 'single-agent', '--seed', '3'], connection);
  await expect(timelineItems(page)).toHaveCount(sent);
  const { agents } = (await (await page.request.get(`${API_PATH}/agents`)).json()) as {
    agents: unknown[];
  };
  // The page re-evaluates stale every 10 s.
  const metric = (id: string) => page.locator(`[data-metric="${id}"] .value`);
  // Two ticks of margin: a loaded machine can delay timers.
  await expect(metric('stale')).toHaveText(String(agents.length), { timeout: 30_000 });
  await expect(metric('active')).toHaveText('0');
  await expect(page.locator('[data-derived="stale"] .value')).toHaveText(String(agents.length));
});

test('keyboard and navigation: visible focus, agent page, one shared stream (HQ-304)', async ({
  page,
}) => {
  const streams: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/stream')) streams.push(request.url());
  });
  const api = await startApi();
  const connection = await api.register();
  await openDashboard(page);
  await simulate(['--scenario', 'delegation', '--seed', '1'], connection);
  await expect(agentRows(page)).toHaveCount(3);

  // First Tab: the skip link, visible when focused.
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: '본문으로 건너뛰기' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();

  // Tab reaches the agent link; its focus ring is drawn.
  const link = agentRow(page, 'worker').getByRole('link', { name: 'worker' });
  const href = await link.getAttribute('href');
  const focusedHref = () => page.locator(':focus').getAttribute('href', { timeout: 1000 });
  for (let i = 0; i < 20 && (await focusedHref().catch(() => null)) !== href; i++) {
    await page.keyboard.press('Tab');
  }
  await expect(link).toBeFocused();
  // Runs in the browser; the e2e project has no DOM types, hence the cast.
  const outline = await link.evaluate(
    (el) =>
      (
        globalThis as unknown as { getComputedStyle(e: unknown): { outlineStyle: string } }
      ).getComputedStyle(el).outlineStyle,
  );
  expect(outline).not.toBe('none');

  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/agents\/[^/]+$/);
  // Focus moved to the new page's content.
  await expect(page.locator('#content')).toBeFocused();
  await expect(page.getByRole('heading', { level: 1, name: 'worker' })).toBeVisible();
  await expect(page.locator('[data-agent-state]')).toContainText('유휴');

  await page.getByRole('link', { name: '← Operations로' }).click();
  await expect(agentRows(page)).toHaveCount(3);
  // Navigating kept the one stream the layout opened.
  expect(streams).toHaveLength(1);
});

test('narrow screen: 360 px wide reads in one column without horizontal scrolling', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const api = await startApi();
  const connection = await api.register();
  await api.declareCapabilities(connection);
  await openDashboard(page);
  await simulate(['--scenario', 'delegation', '--seed', '1'], connection);
  await expect(agentRows(page)).toHaveCount(3);
  // Evaluated in the browser (string: the e2e project has no DOM types).
  const overflow = await page.evaluate<number>(
    'document.documentElement.scrollWidth - document.documentElement.clientWidth',
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('agent detail: main shows its two children and every tool call status (HQ-305)', async ({
  page,
}) => {
  const api = await startApi();
  const connection = await api.register();
  await openDashboard(page);
  const sent = await simulate(['--scenario', 'delegation', '--seed', '1'], connection);
  await expect(timelineItems(page)).toHaveCount(sent);

  await agentRow(page, 'main').getByRole('link', { name: 'main' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'main' })).toBeVisible();
  const children = page.getByRole('list', { name: '자식 Agent' }).locator('li');
  await expect(children).toHaveCount(2);
  await expect(children.filter({ hasText: 'worker' })).toHaveCount(1);
  await expect(children.filter({ hasText: 'reviewer' })).toHaveCount(1);

  // Each child's page lists its tool calls with the status the API reports.
  const labels: Record<string, string> = {
    running: '실행 중',
    completed: '완료',
    failed: '실패',
    not_executed: '실행 안 됨',
    unfinished: '끝나지 않음',
  };
  for (const name of ['worker', 'reviewer']) {
    await children.filter({ hasText: name }).getByRole('link', { name }).click();
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    const relations = page.locator('section', {
      has: page.getByRole('heading', { name: '부모 / 자식' }),
    });
    await expect(relations.locator('p').first()).toContainText('main');
    const id = decodeURIComponent(page.url().split('/agents/')[1] ?? '');
    const { toolCalls } = (await (
      await page.request.get(
        `${API_PATH}/tool-calls?agentInstanceId=${encodeURIComponent(id)}&limit=50`,
      )
    ).json()) as { toolCalls: { externalToolCallId: string; status: string }[] };
    expect(toolCalls.length).toBeGreaterThan(0);
    await expect(page.locator('[data-tool-call]')).toHaveCount(toolCalls.length);
    for (const call of toolCalls) {
      // Runtime call IDs are shown as text (never put into attributes: untrusted data).
      const row = page.locator('[data-tool-call]').filter({ hasText: call.externalToolCallId });
      await expect(row).toContainText(labels[call.status] ?? call.status);
    }
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: 'main' })).toBeVisible();
  }
});

test('agent detail: unknown, stale and connection loss are explained in words (HQ-305)', async ({
  page,
}) => {
  const api = await startApi({
    HEARTBEAT_DEGRADED_MS: '1000',
    HEARTBEAT_DISCONNECTED_MS: '2000',
    HEALTH_CHECK_INTERVAL_MS: '500',
    GAP_GRACE_MS: '600000',
    STALE_THRESHOLD_MS: '1000',
  });
  const connection = await api.register();
  await openDashboard(page);
  const scenario = ['--scenario', 'failure-gap', '--seed', '4'];
  const total = await scenarioLength(scenario);
  await simulate([...scenario, '--cut-after', String(total - 1)], connection);
  await api.heartbeat(connection);
  await expect(agentRow(page, 'main')).toContainText('알 수 없음', { timeout: 15_000 });

  await agentRow(page, 'main').getByRole('link', { name: 'main' }).click();
  const state = page.locator('section', { has: page.getByRole('heading', { name: '현재 상태' }) });
  await expect(state).toContainText('연결이 끊긴 뒤 소식이 없음');
  await expect(state).toContainText('Connection이 끊겼습니다');
  // The page re-evaluates stale every 10 s.
  await expect(state).toContainText('넘게 소식이 없습니다 (기준 1초)', { timeout: 15_000 });
});

async function openTrace(page: Page, sessionPart: string) {
  await page
    .getByRole('navigation', { name: '주 메뉴' })
    .getByRole('link', { name: 'Trace' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Trace' })).toBeVisible();
  await page.getByRole('link', { name: new RegExp(sessionPart) }).click();
  return page.getByRole('list', { name: 'Trace' }).locator('li');
}

test('trace: the delegation session shows main → worker, reviewer with their tool spans (HQ-306)', async ({
  page,
}) => {
  const api = await startApi();
  const connection = await api.register();
  await openDashboard(page);
  const sent = await simulate(['--scenario', 'delegation', '--seed', '1'], connection);
  await expect(timelineItems(page)).toHaveCount(sent);

  const rows = await openTrace(page, 'delegation');
  await expect(rows.first()).toContainText('main');
  // Each row's own text on one line (it includes a screen-reader-only parent label).
  const text = async () => (await rows.allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
  await expect.poll(async () => (await text()).length).toBeGreaterThan(3);
  const lines = await text();
  const index = (label: string) => lines.findIndex((l) => l.includes(`Agent · ${label}`));
  // Subagents come after main and nest under it, in start order.
  expect(index('main')).toBe(0);
  expect(index('worker')).toBeGreaterThan(0);
  expect(index('reviewer')).toBeGreaterThan(index('worker'));
  const depth = (label: string) =>
    rows
      .filter({ hasText: `Agent · ${label}` })
      .evaluate((el) => (el as { style: { paddingLeft: string } }).style.paddingLeft);
  expect(await depth('main')).toBe('0px');
  expect(await depth('worker')).toBe('16px');
  // Every tool call of the session appears once as a tool span.
  const scenarioTools = (await (await page.request.get(`${API_PATH}/sessions`)).json()) as {
    sessions: { connectionId: string; externalSessionId: string }[];
  };
  const session = scenarioTools.sessions.find((s) => s.externalSessionId.includes('delegation'))!;
  const { toolCalls } = (await (
    await page.request.get(
      `${API_PATH}/tool-calls?connectionId=${session.connectionId}&externalSessionId=${encodeURIComponent(session.externalSessionId)}&limit=500`,
    )
  ).json()) as { toolCalls: unknown[] };
  expect(toolCalls.length).toBeGreaterThan(0);
  await expect(page.locator('[data-kind="tool"]')).toHaveCount(toolCalls.length);
});

test('trace: a missing range is shown once, between the spans around it (HQ-306)', async ({
  page,
}) => {
  const api = await startApi({ GAP_GRACE_MS: '1000', GAP_CHECK_INTERVAL_MS: '500' });
  const connection = await api.register();
  await openDashboard(page);
  await simulate(['--scenario', 'failure-gap', '--seed', '4'], connection);
  await expect(timelineItems(page).filter({ hasText: 'event.gap.detected' }).first()).toBeVisible({
    timeout: 15_000,
  });

  const rows = await openTrace(page, 'failure');
  const gap = page.locator('[data-kind="gap"]');
  await expect(gap).toHaveCount(1);
  await expect(gap).toContainText('누락');
  // In the tree it follows the spans that started before the hole, and it lies inside the
  // spans still running across it (the task and the agent end after it).
  const spans = await rows.evaluateAll((els) =>
    els.map((el) => {
      const d = (el as unknown as { dataset: Record<string, string | undefined> }).dataset;
      return { kind: d['kind'], start: Number(d['start']), end: Number(d['end']) };
    }),
  );
  const hole = spans.find((r) => r.kind === 'gap')!;
  const tools = spans.filter((r) => r.kind === 'tool');
  expect(tools.length).toBeGreaterThan(0);
  expect(spans.indexOf(hole)).toBeGreaterThan(spans.indexOf(tools.at(-1)!));
  for (const tool of tools) expect(tool.end).toBeLessThanOrEqual(hole.start);
  for (const outer of spans.filter((r) => r.kind === 'agent' || r.kind === 'task')) {
    expect(outer.start).toBeLessThanOrEqual(hole.start);
    expect(outer.end).toBeGreaterThanOrEqual(hole.start);
  }
});

test('raw events: hidden until Developer Mode, then reachable from agent state and trace spans (HQ-307)', async ({
  page,
}) => {
  const api = await startApi();
  const connection = await api.register();
  await openDashboard(page);
  const sent = await simulate(['--scenario', 'delegation', '--seed', '1'], connection);
  await expect(timelineItems(page)).toHaveCount(sent);

  // Off by default: no raw links anywhere.
  await expect(page.locator('a.evidence')).toHaveCount(0);
  await page.getByLabel('Developer Mode (원본 Event)').check();
  await expect(page.locator('a.evidence').first()).toBeVisible();

  // From the agent's current state to the event it rests on.
  await agentRow(page, 'worker').getByRole('link', { name: 'worker' }).click();
  await page.getByRole('link', { name: /상태의 근거 Event #\d+/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: /원본 Event #\d+/ })).toBeVisible();
  const raw = page.getByLabel('저장된 Event JSON');
  // worker completed last: its status rests on agent.completed.
  await expect(raw).toContainText('"type": "agent.completed"');
  const seq = /#(\d+)/.exec(
    (await page.getByRole('heading', { level: 1 }).textContent()) ?? '',
  )?.[1];
  const { events } = (await (
    await page.request.get(`${API_PATH}/events?after=${BigInt(seq!) - 1n}&limit=1`)
  ).json()) as { events: { storeSequence: string; type: string }[] };
  expect(events[0]).toMatchObject({ storeSequence: seq, type: 'agent.completed' });

  // From a trace span.
  await page
    .getByRole('navigation', { name: '주 메뉴' })
    .getByRole('link', { name: 'Trace' })
    .click();
  await page.getByRole('link', { name: /delegation/ }).click();
  const toolRow = page.locator('[data-kind="tool"]').first();
  await toolRow.getByRole('link', { name: /마지막 변경 Event #\d+/ }).click();
  await expect(page.getByLabel('저장된 Event JSON')).toContainText('"type": "tool.call.');

  // The preference is remembered; turning it off hides raw data again.
  await page.reload();
  await expect(page.getByLabel('저장된 Event JSON')).toBeVisible();
  await page.getByLabel('Developer Mode (원본 Event)').uncheck();
  await expect(page.getByLabel('저장된 Event JSON')).toHaveCount(0);
  await expect(page.getByText('원본 Event는 Developer Mode에서만 보여 줍니다.')).toBeVisible();
});

test('long log: recent events first, older ones on demand, then live, with nothing missed (HQ-308)', async ({
  page,
}) => {
  const api = await startApi();
  const connection = await api.register();
  let sent = 0;
  for (let seed = 1; sent <= 250; seed += 1) {
    sent += await simulate(['--scenario', 'delegation', '--seed', String(seed)], connection);
  }
  await page.goto('/');
  await expect(page.getByText('실시간 수신 중')).toBeVisible();
  const list = page.locator('ol.timeline');
  // Only the most recent 200 at first.
  await expect(list).toHaveAttribute('data-total', '200');
  const more = page.getByRole('button', { name: /이전 Event 200건 더 보기/ });
  // Each click waits for its page to land (the label changes while loading).
  for (let total = 200; await more.isVisible();) {
    await more.click();
    await expect(list).not.toHaveAttribute('data-total', String(total));
    total = Number(await list.getAttribute('data-total'));
    await expect(page.getByRole('button', { name: '불러오는 중…' })).toHaveCount(0);
  }
  // Everything, once: the virtual list reports its size to assistive technology too.
  await expect(list).toHaveAttribute('data-total', String(sent));
  await expect(list.locator('li').first()).toHaveAttribute('aria-setsize', String(sent));
  // Rows in the DOM stay proportional to the window.
  expect(await list.locator('li').count()).toBeLessThan(40);
  // Both lines of a fixed-height row fit inside it (nothing clipped).
  const row = list.locator('li').first();
  const rowBox = (await row.boundingBox())!;
  const summaryBox = (await row.locator('.summary').boundingBox())!;
  expect(summaryBox.y + summaryBox.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 0.5);

  // The stream continues from the head: a new run adds exactly its events.
  const added = await simulate(['--scenario', 'single-agent', '--seed', '99'], connection);
  await expect(list).toHaveAttribute('data-total', String(sent + added));
});

const AGENT_LABEL: Record<string, string> = {
  connected: '연결됨',
  working: '작업 중',
  waiting: '대기',
  idle: '유휴',
  failed: '실패',
  disconnected: '연결 해제',
  unknown: '알 수 없음',
};

test('live: an open agent page follows new events without reloading (HQ-309, exit 1)', async ({
  page,
}) => {
  const api = await startApi();
  const connection = await api.register();
  await openDashboard(page);
  const scenario = ['--scenario', 'single-agent', '--seed', '5'];
  // First part of the run: the agent is mid-work.
  await simulate([...scenario, '--cut-after', '4'], connection);
  await agentRow(page, 'main').getByRole('link', { name: 'main' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'main' })).toBeVisible();
  const state = page.locator('[data-agent-state]');
  await expect(state).toContainText('작업 중');
  await expect(page.getByText('관찰된 Tool 호출이 없습니다.')).toBeVisible();
  // Marks this document: it must still be the same one at the end (no reload).
  await page.evaluate('window.__hq309 = 1');

  // The rest of the run arrives while the page stays open (the first part is deduplicated).
  await simulate(scenario, connection);
  await expect(state).toContainText('유휴');
  const id = decodeURIComponent(page.url().split('/agents/')[1] ?? '');
  const { toolCalls } = (await (
    await page.request.get(`${API_PATH}/tool-calls?agentInstanceId=${encodeURIComponent(id)}`)
  ).json()) as { toolCalls: unknown[] };
  expect(toolCalls.length).toBeGreaterThan(0);
  await expect(page.locator('[data-tool-call]')).toHaveCount(toolCalls.length);
  expect(await page.evaluate('window.__hq309')).toBe(1);
});

test('dashboard = API: every agent and connection state shown equals the Query API (HQ-309, exit 5)', async ({
  page,
}) => {
  const api = await startApi({
    HEARTBEAT_DEGRADED_MS: '1000',
    HEARTBEAT_DISCONNECTED_MS: '2000',
    HEALTH_CHECK_INTERVAL_MS: '500',
    GAP_GRACE_MS: '1000',
    GAP_CHECK_INTERVAL_MS: '500',
  });
  // Two connections, so several states are compared: A never sends a heartbeat (pending) and
  // its run completes (idle agents); B loses events and its bridge dies (gap, unknown).
  const quiet = await api.register();
  const dying = await api.register();
  await openDashboard(page);
  await simulate(['--scenario', 'delegation', '--seed', '3'], quiet);
  const scenario = ['--scenario', 'failure-gap', '--seed', '4'];
  const total = await scenarioLength(scenario);
  await simulate([...scenario, '--cut-after', String(total - 1)], dying);
  await api.heartbeat(dying);
  await expect(connectionSection(page)).toContainText('⏏ 끊김', { timeout: 15_000 });
  await expect(timelineItems(page).filter({ hasText: 'event.gap.detected' }).first()).toBeVisible({
    timeout: 15_000,
  });

  // Snapshot once the API has settled (two equal reads in a row); the page must converge to it.
  type Agents = { agents: { agentInstanceId: string; observedStatus: string }[] };
  type Connections = { connections: { status: string }[] };
  const read = async () =>
    JSON.stringify([
      await (await page.request.get(`${API_PATH}/agents`)).json(),
      await (await page.request.get(`${API_PATH}/connections`)).json(),
    ]);
  let previous = '';
  await expect
    .poll(async () => {
      const current = await read();
      const settled = current === previous;
      previous = current;
      return settled;
    })
    .toBe(true);
  const [{ agents }, { connections }] = JSON.parse(previous) as [Agents, Connections];
  expect(new Set(agents.map((a) => a.observedStatus)).size).toBeGreaterThanOrEqual(2);
  expect(connections.map((c) => c.status).sort()).toEqual(['disconnected', 'pending']);

  const rows = agentRows(page);
  await expect(rows).toHaveCount(agents.length);
  for (const agent of agents) {
    const row = rows.filter({
      has: page.locator(`a[href="/agents/${encodeURIComponent(agent.agentInstanceId)}"]`),
    });
    await expect(row).toHaveCount(1);
    await expect(row.locator('td').nth(1)).toContainText(
      AGENT_LABEL[agent.observedStatus] ?? agent.observedStatus,
    );
  }
  const CONNECTION_LABEL: Record<string, string> = {
    pending: '등록됨(heartbeat 전)',
    disconnected: '끊김',
  };
  for (const c of connections) {
    await expect(connectionSection(page)).toContainText(CONNECTION_LABEL[c.status] ?? c.status);
  }

  // Agent pages show the same state as the agent detail API, for each kind of state.
  for (const status of new Set(agents.map((a) => a.observedStatus))) {
    const target = agents.find((a) => a.observedStatus === status)!;
    await page.goto(`/agents/${encodeURIComponent(target.agentInstanceId)}`);
    const detail = (await (
      await page.request.get(`${API_PATH}/agents/${encodeURIComponent(target.agentInstanceId)}`)
    ).json()) as { agent: { observedStatus: string } };
    await expect(page.locator('[data-agent-state]')).toContainText(
      AGENT_LABEL[detail.agent.observedStatus] ?? detail.agent.observedStatus,
    );
  }
});

test('long timeline: keyboard focus survives scrolling, new events do not move the view (HQ-313, TD-014)', async ({
  page,
}) => {
  const api = await startApi();
  const connection = await api.register();
  let sent = 0;
  for (let seed = 1; sent <= 260; seed += 1) {
    sent += await simulate(['--scenario', 'delegation', '--seed', String(seed)], connection);
  }
  await page.addInitScript({ content: "localStorage.setItem('agent-hq:developer-mode', 'on');" });
  await page.goto('/');
  await expect(page.getByText('실시간 수신 중')).toBeVisible();
  const list = page.locator('ol.timeline');
  const more = page.getByRole('button', { name: /이전 Event 200건 더 보기/ });
  await more.click();
  await expect(list).toHaveAttribute('data-total', String(sent));
  const windowEl = page.locator('.timeline-window');

  // Focus the first row's raw link, then scroll far away: the focused row stays rendered.
  const firstLink = list.locator('li').first().locator('a.evidence');
  await firstLink.focus();
  const focusedSeq = await list.locator('li').first().getAttribute('data-seq');
  await windowEl.evaluate((el) => {
    (el as unknown as { scrollTop: number }).scrollTop = 100_000;
  });
  await expect(list.locator('li[aria-posinset="1"]')).toHaveCount(1);
  await expect(list.locator(`li[data-seq="${focusedSeq}"] a.evidence`)).toBeFocused();

  // Scrolled to the middle: new events on top keep the same rows where they were.
  await windowEl.evaluate((el) => {
    (el as unknown as { scrollTop: number }).scrollTop = 40 * 100;
  });
  const anchor = list.locator('li[aria-posinset="101"]');
  const seq = await anchor.getAttribute('data-seq');
  const before = (await list.locator(`li[data-seq="${seq}"]`).boundingBox())!.y;
  const added = await simulate(['--scenario', 'single-agent', '--seed', '77'], connection);
  await expect(list).toHaveAttribute('data-total', String(sent + added));
  const after = (await list.locator(`li[data-seq="${seq}"]`).boundingBox())!.y;
  expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
});
