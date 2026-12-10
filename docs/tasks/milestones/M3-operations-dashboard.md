# M3 — Operations Dashboard (명세서 Phase 3)

> 목표: 실제 Event를 이해할 수 있는 UI로 표현한다. Dashboard v0(HQ-109)을 Overview·Agent 상세·Tool 활동·Trace·원본 Event로 넓힌다.
> 종료 조건 (명세서 Phase 3): (1) Event 발생 후 UI 상태 반영 (2) Agent 상태와 원본 Event 추적 가능 (3) 연결 끊김 표현 (4) 이벤트 누락 구간 표현 (5) Dashboard와 API 상태 일치
> 상태: In Progress (2026-12-09 계획 작성, HQ-300). 2026-12-10: HQ-301~310·312·313 Done. 남은 것: HQ-311(실세션, 사용자 결정). ADR-0008 Accepted(2026-12-10)
> 입력: [ui-ux](../../foundation/ui-ux.md) §4·§7·§8, [architecture](../../foundation/architecture.md) N6·N7·N7a, [domain-model](../../foundation/domain-model.md) N4·N5, TD-010(Timeline 전체 replay), TD-012(SIGKILL 세션), M2 결과([RES-002 §9](../../research/RES-002-claude-code-signals.md))
> 각 Task의 Verification은 [quality-gates §3](../../engineering/quality-gates.md#3-위험도별-필수-gate)을 따른다. 리뷰는 로컬 독립 리뷰이며, CodeRabbit은 쓰지 않는다(2026-12-09).
> 승인 공통: migration 적용·Docker·새 의존성은 CLAUDE.md §6 대상이다. 2026-12-09부터는 사용자 자율 진행 승인 범위 안에서 진행하고 Task 기록에 남긴다.

## 범위와 대응표

| 명세서 Phase 3 항목 | 처리 |
|---|---|
| Workspace / Project Switcher | 제외: Phase 1은 로컬 단일 Workspace(security §5) |
| Agent Roster | HQ-304(Overview의 Agent 목록, v0 Roster 확장) |
| Agent Detail | HQ-305 |
| Mission / Task Timeline | Task 부분만 포함(HQ-305의 현재·지난 Task, HQ-306 Trace의 Task span). Mission은 제외(출처 없음, M5) |
| Tool Activity | HQ-303(Read Model) + HQ-305(화면) |
| Connection Health | HQ-304(Overview 요약), HQ-305(Agent의 Connection) |
| Trace View | HQ-306 |
| Unknown / Stale State | HQ-304·HQ-305(사유 문장), HQ-306(누락 구간) |
| Usage Summary | 제외: Claude Code adapter가 사용량을 보내지 않음(Capability `tokenUsage: false`). 데이터가 생기면 추가 |
| (ui-ux §4) Mission Detail·Approval Inbox | 제외: 출처 없음(M5) |
| (ui-ux §7) 반응형 | 포함: 좁은 화면에서 Operations가 한 열로 읽힌다(HQ-304 AC). 3D 관련 항목은 M4 |
| (ui-ux §8) 접근성·성능 | 포함: 키보드·Focus·색 외 식별(HQ-304), 가상화(HQ-308). Reduced Motion은 M3에 애니메이션이 없으므로 "애니메이션을 추가하지 않는다"로 충족(HQ-304 AC) |

| 종료 조건 | 근거 Task |
|---|---|
| (1) Event 발생 후 UI 반영 | HQ-304~306(SSE 공용 구독), HQ-309 |
| (2) 상태 → 원본 Event 추적 | HQ-307 |
| (3) 끊김 표현 | HQ-304·HQ-305 |
| (4) 누락 구간 표현 | HQ-306 |
| (5) Dashboard = API | HQ-309 |

- **M4 전제**: RES-004(3D 기술·목표 수준) 조사와 OQ-6(MVP 3D 최소 범위) ADR을 M3 안에서 끝낸다(HQ-310).
- **Trace 데이터 결정**: span은 서버의 새 집계 없이 만든다. Event와 Tool 호출 Read Model에서 계산한다.
  - Agent span: 그 Agent의 첫 Event부터 `agent.completed`·`agent.disconnected`까지
  - Tool span: Read Model의 시작·종료
  - 세션은 세션 목록 API로 고른다(HQ-302).
  - 한계: 아주 긴 세션은 Event를 여러 페이지로 나눠 읽는다.
- **화면 Task는 차례로 진행한다**(HQ-304 → 305 → 306 → 307 → 308). 모두 `apps/web`을 고치므로, 같은 파일을 동시에 수정하지 않기 위해서다(CLAUDE.md §5).

## 의존성

| Task | 선행 |
|---|---|
| HQ-300 | M2 종료 |
| HQ-301 | HQ-300 |
| HQ-302 | HQ-301, migration(인덱스) |
| HQ-303 | HQ-301, migration |
| HQ-304 | HQ-301 |
| HQ-305 | HQ-302, HQ-303, HQ-304 |
| HQ-306 | HQ-302, HQ-303, HQ-305 |
| HQ-307 | HQ-306 |
| HQ-308 | HQ-302, HQ-307 |
| HQ-309 | HQ-304~HQ-308 |
| HQ-310 | HQ-300 (언제든 병행) |

---

### HQ-300 — M3 Task 분해
- Status: Done (2026-12-09, PR #27) · Risk: 1 · Role: Coordinator → Reviewer
- Objective: M3를 실행 가능한 Task로 나누고 범위(포함·제외)를 정한다.
- Background: M2 종료(HQ-211), roadmap
- Scope: 이 파일, backlog, roadmap, current-status, changelog, CLAUDE.md §2, task-protocol DoD의 CodeRabbit 문구
- Out of Scope: 구현
- Interfaces: 없음
- Dependencies: M2 종료
- Files Expected to Change: 이 파일, `docs/tasks/backlog.md`, `docs/foundation/roadmap.md`, `docs/operations/{current-status,changelog}.md`, M2 파일(Done 확정), `CLAUDE.md` §2(현재 단계 문구 — 자율 진행 승인 범위에서 사실 갱신), `docs/agents/task-protocol.md`(DoD에서 CodeRabbit 제거, 2026-12-09 결정 반영)
- Acceptance Criteria:
  - [x] M3 Task마다 Scope·Out of Scope·Interfaces·AC·Dependencies·Files·Risks가 있다
  - [x] 명세서 Phase 3 항목과 종료 조건마다 Task 또는 제외 이유가 정해져 있다(위 대응표)
- Verification: 위험도 1 기준
- Risks: 없음
- Execution Log:
  #### Run 2026-12-09-7
  - agent_id: claude-code:main (Coordinator) · status: succeeded
  - 로컬 리뷰: 수정 요청 (High 3, Medium 7, Low 3) → 반영: 계약 Task(HQ-301) 분리, Trace 데이터 출처(세션 목록 API, span은 Event·Read Model로 계산), 세션 필터는 Connection+외부 세션 ID, `headCursor`, `unfinished`는 조회 때 계산, migration 의존성 명시, 화면 Task 순차 진행과 디렉터리 명시, HQ-308 목표값·데이터 생성 방법, 대응표, 접근성·반응형 AC, 문서 불일치(roadmap·M2 HQ-211·current-status·backlog·task-protocol DoD) 정리

### HQ-301 — M3 Query 계약
- Status: Done (2026-12-09, PR #28) · Risk: 3 (API 계약) · Role: Architect → Reviewer
- Objective: M3 화면에 필요한 조회 계약을 먼저 정한다. 구현은 HQ-302·HQ-303이 한다.
- Background: 분해 규칙(계약 먼저), TD-010, ui-ux §4
- Scope: `packages/contracts`에 아래를 정의하고 architecture N7에 적는다.
  - `AgentDetail`: AgentView와 자식 Agent 목록(같은 Connection 범위의 `parentExternalAgentId`)
  - Event 조회 필터: `agentInstanceId`, `connectionId`+`externalSessionId`(세션은 Connection 범위의 외부 ID), `before`(끝에서부터 역순 페이지)
    - `after`와 `before`를 함께 쓸 수 없다.
    - 역순 응답에 `headCursor`를 넣어 그 지점부터 SSE를 이을 수 있게 한다.
  - `SessionSummary`: Connection, 외부 세션 ID, 첫·마지막 Event 시각, Event 수, 메인 Agent, 종료 여부
  - `ToolCallView`: 상태 `running|completed|failed|not_executed`, `notExecutedAt`, 시작·종료·소요 시간, Agent
  - `unfinished`는 조회할 때 계산한다(N5 방식). 실행 중인 호출인데 그 세션의 메인 Agent가 `disconnected`이면 `unfinished`다.
- Out of Scope: 저장·구현·화면
- Interfaces: Produces 위 계약(HQ-302~308이 사용)
- Dependencies: HQ-300
- Files Expected to Change: `packages/contracts/src/query/**`, `packages/contracts/src/*.test.ts`, `docs/foundation/architecture.md` N7
- Acceptance Criteria:
  - [x] 잘못된 조합(`after`와 `before` 동시, 세션 필터에 Connection 없음)이 계약 테스트에서 거부된다
  - [x] 기존 계약은 바뀌지 않는다(기존 계약 테스트 통과, 새 필드는 선택)
- Verification: 위험도 3 기준(순수 계약 → 계약 테스트로 G4 대체)
- Risks: 계약만 있고 구현이 늦으면 Web이 404를 받는다 → HQ-302·303이 바로 뒤따른다
- 결정: 최근 N건은 `before=head`로 받는다. 거꾸로 읽는 페이지는 오래된 순서로 돌려주고 `prevCursor`·`headCursor`를 붙인다. Tool 호출 범위는 정확히 하나(Agent 또는 세션)여야 한다.
- 범위 변경: 구현(HQ-302)이 들어오기 전까지 API가 새 Event 파라미터를 400으로 거부하도록 `apps/api/src/query/query.service.ts`에 막아 두었다(무시하면 걸러지지 않은 결과를 걸러진 결과로 오해할 수 있음). `apps/api/test/query-stream.int.test.ts`에 테스트를 추가했다.
- Execution Log:
  #### Run 2026-12-09-8
  - agent_id: claude-code:main (Architect) · status: succeeded
  - result: contracts에 `eventsQuerySchema` 확장(`before`·필터, refine 2개), `eventPageSchema.prevCursor·headCursor`, `agentDetailSchema`, `sessionsQuerySchema`·`sessionSummarySchema`·`sessionListSchema`, `toolCallsQuerySchema`·`toolCallViewSchema`·`TOOL_CALL_STATUSES`, `QUERY_PATHS`·`QUERY_LIMITS` 확장. architecture N7b
  - verification: 계약 테스트 11개 추가(`packages/contracts/src/query/m3.test.ts`), 400 거부 통합 테스트, `pnpm verify`(단위 336)
  - 로컬 리뷰: 수정 요청 (High 2, Medium 4, Low 4) → 반영:
    - `gapCount`는 구간 수로, `eventCount`는 HQ 기록을 빼고 센다
    - 거꾸로 읽는 페이지의 cursor 규칙(빈 페이지, `head`, 끝 판단, `nextCursor`, 필터와 무관한 `headCursor`)
    - 세션의 `mainAgent`·`ended`는 Projector 전순서와 Read Model 기준(메인 Agent가 없을 때의 한계 포함)
    - Tool 호출 상태를 Event에서 계산하는 규칙(`not_executed` 규약, `endedAt`, 보고된 `durationMs`)
    - Event 필터는 AND로 결합하고, Tool 호출 범위를 섞으면 거부
    - 목록 정렬과 `truncated`
    - 400의 `path`를 실제 파라미터 이름으로, 공백뿐인 ID 거부
    - Files(실제): `apps/api/src/query/query.service.ts`, `apps/api/test/query-stream.int.test.ts`

### HQ-302 — Query 구현: Agent 상세·Event 필터·최근 N건·세션 목록
- Status: Done (2026-12-10, PR #29) · Risk: 3 (API·DB) · Role: Worker → Reviewer
- Objective: HQ-301 계약 중 Agent 상세, Event 필터, `before`, 세션 목록을 구현한다.
- Background: HQ-301
- Scope:
  - API: `GET /workspaces/:id/agents/:agentInstanceId`, `GET .../events`의 필터와 `before`, `GET .../sessions`
  - 저장소 조회와 인덱스: `events(agent_instance_id, store_sequence)`, 세션 집계용 인덱스. migration이 필요하면 추가한다.
  - Web 프록시 rewrite 경로 추가
- Out of Scope: Tool 호출(HQ-303), 화면
- Interfaces: Consumes HQ-301
- Dependencies: HQ-301, migration(자율 진행 승인 범위)
- Files Expected to Change: `packages/database/{prisma/**,src/query-store.ts,src/event-store.ts}`, `apps/api/src/query/**`, `apps/web/next.config.ts`, `apps/api/test/query-stream.int.test.ts`
- Acceptance Criteria:
  - [x] 없는 Agent는 404, 자식 목록이 맞다
  - [x] 필터와 `before`가 계약대로 동작하고, `headCursor`부터 연 SSE에 빠짐·중복이 없다(통합 테스트)
  - [x] 세션 목록이 세션별 Event 수·종료 여부와 맞다
  - [x] 기존 조회·SSE 테스트가 통과한다
- Verification: 위험도 3 기준 + G4
- Risks: 큰 로그에서 세션 집계 비용 → 인덱스와 측정(HQ-308에서 10만 건 측정)
- Execution Log:
  #### Run 2026-12-10-1
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result:
    - query-store: `readEventPage`(앞으로·뒤로, AND 필터), `agentRefs`, `listSessions`(SQL 한 번. Projector 순서로 메인 Agent를 고르고, HQ gap은 구간 단위로 셈)
    - migration `20261209020000_events_agent_index`, dev DB에 적용(자율 진행 승인)
    - API: `GET …/agents/:id`, `GET …/sessions`, Event 필터·`before`. head를 먼저 읽어 페이지의 상한으로 쓴다(그래서 `headCursor`부터 연 스트림이 빠짐 없이 이어짐). HQ-301의 임시 400 거부는 제거
    - Web rewrite에 `sessions`·`tool-calls`·Agent 상세 경로 추가
  - 관찰: 시뮬레이터 시나리오들은 메인 Agent 외부 ID(`agent_main`)가 같다. 그래서 한 Connection에서 여러 세션을 돌리면 같은 Agent instance가 된다. Claude Code는 `main:<session>`이라 해당하지 않는다. 테스트는 세션 ID로 구분했다
  - 독립 리뷰(general-purpose, 조건부 승인) 반영:
    - 메인 Agent 정렬을 Projector와 맞춤(`sequence NULLS FIRST`, `idempotency_key COLLATE "C"`)
    - 세션 집계가 payload 전체 대신 gap 범위 두 값만 읽음, `lastReceivedAt`에서 HQ gap 기록 제외, `hq_gap` NULL 방어
    - Web rewrite 경로 파라미터를 ID 문자로 제한(인코딩한 `..`가 목적지 URL에서 정규화돼 다른 API 경로로 가는 것 차단. 기존 규칙에도 있던 문제)
    - 경계 테스트 추가: `before` > head, 빈 페이지의 `nextCursor`·`headCursor`, 맞지 않는 AND 필터, 없는 Connection, 필터 + 거꾸로 읽기
    - 세션 집계 인덱스·성능은 TD-013으로 남김(HQ-308에서 측정)
  - verification: 통합 테스트(거꾸로 읽는 페이지·`headCursor` 이음·빈 페이지, Agent·세션 필터, Agent 상세 부모·자식·404, 세션 목록·`truncated`, `gapCount`=구간 1개), `pnpm verify`(337), `pnpm test:integration`(87)

### HQ-303 — Tool 호출 Read Model
- Status: Done (2026-12-10, PR #30) · Risk: 3 (Projection·migration) · Role: Worker → Reviewer
- Objective: Tool 호출마다 상태·시각·소요 시간을 조회할 수 있다.
- Background: HQ-301 `ToolCallView`, RES-002 §5.4(늦은 Post와 `not_executed`가 둘 다 남음)
- Scope:
  - Projection `tool_call_state`: 키는 Connection·외부 호출 ID다. 시작·완료·실패를 반영하고, `not_executed`는 `notExecutedAt`에 기록한다.
  - 늦은 Post가 오면 상태를 실제 결과로 바꾸되 `notExecutedAt`은 남긴다. 순서는 Projector의 전순서(isNewer)를 따른다.
  - Replay 동일성을 지킨다.
  - API: `GET .../tool-calls?agentInstanceId=|connectionId+externalSessionId=`, 조회할 때 `unfinished`를 계산한다.
  - Web 프록시 경로를 추가한다.
- Out of Scope: 화면
- Interfaces: Consumes HQ-301
- Dependencies: HQ-301, migration(자율 진행 승인 범위)
- Files Expected to Change: `packages/database/{prisma/**,src/projection-store.ts,src/query-store.ts}`, `apps/api/src/projection/**`, `apps/api/src/query/**`, `apps/web/next.config.ts`, `apps/api/test/projection.int.test.ts`, `docs/foundation/domain-model.md` 통합 노트, architecture N7
- Acceptance Criteria:
  - [x] 시작만 있는 호출은 `running`이고, 세션의 메인 Agent가 `disconnected`면 조회 결과가 `unfinished`다
  - [x] `not_executed` 뒤 늦은 Post가 오면 상태는 실제 결과이고 `notExecutedAt`이 남는다
  - [x] 실시간 = Replay, 순서 무관 테스트를 통과한다
- Verification: 위험도 3 기준 + G4
- Risks: subagent의 끝나지 않은 호출은 세션의 메인 Agent 종료로 판단한다. SIGKILL은 판단하지 못한다(TD-012)
- Execution Log:
  #### Run 2026-12-10-2
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result:
    - migration `20261210010000_tool_call_state`(PK: connection + 호출 ID, Connection·Agent 복합 FK, Agent·세션 인덱스), dev DB 적용
    - `projectToolCall`: 근거의 강도(실제 결과 > `not_executed` > `running`) + isNewer. 늦은 실제 결과는 소스 시각과 관계없이 이긴다. `notExecutedAt` 유지(domain-model N6)
    - 실시간·배치·Replay 세 경로 모두 같은 `applyToProjections`를 쓴다. `readProjections`에 `toolCalls` 추가(Replay 비교 대상이 됨)
    - `GET …/tool-calls`: Agent 또는 세션 범위, 최신 변경 순, `truncated`. `unfinished`는 페이지의 `running` 호출이 속한 세션만 골라 메인 Agent 종료 여부를 한 번에 조회한다
    - Web rewrite는 HQ-302에서 이미 `tool-calls`를 포함
  - verification: 단위 테스트(시작만, 늦은 결과 순서 무관, 더 이른 소스 시각의 실제 결과, `not_executed`만), 시뮬레이터 순서 무관 테스트가 Tool 호출까지 비교, 통합 테스트(Agent·세션 범위, `unfinished`, 늦은 결과, 400, 실시간 = Replay)

### HQ-304 — Dashboard 구조: Overview·라우팅·접근성
- Status: Done (2026-12-10, PR #31) · Risk: 2 · Role: Worker → Reviewer
- Objective: Overview(활성 Agent 수, 상태별 개수, 실패 Task, Connection 상태, Unknown·Stale 수)와 Agent 목록·상세로 가는 링크, 키보드로 쓸 수 있는 구조를 만든다.
- Background: ui-ux §2·§4·§7·§8
- Scope: Next.js 라우트(`/`, `/agents/[id]` 자리), 공용 데이터 훅(SSE 하나를 페이지 간 공유), Overview 요약(아이콘+텍스트), Focus 표시, 좁은 화면에서 한 열 레이아웃
- Out of Scope: 상세 내용(HQ-305)
- Interfaces: Consumes 기존 Query API, HQ-301 링크 대상
- Dependencies: HQ-301
- Files Expected to Change: `apps/web/app/{page.tsx,dashboard.tsx,layout.tsx,globals.css,components/**}`, `apps/web/lib/**`, `e2e/dashboard.spec.ts`
- Acceptance Criteria:
  - [x] Overview 숫자가 같은 시점의 Query API 응답과 일치한다(G5)
  - [x] Tab으로 주요 요소에 접근할 수 있고 Focus가 보인다. 상태는 색 없이도(아이콘+텍스트) 읽힌다
  - [x] 360px 폭에서 가로 스크롤 없이 읽힌다. 애니메이션을 추가하지 않는다(Reduced Motion)
- Verification: 위험도 2 기준 + G5
- Risks: 기존 v0 화면을 깨지 않도록 E2E를 함께 갱신한다
- Execution Log:
  #### Run 2026-12-10-3
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result:
    - `WorkspaceProvider`(app/workspace.tsx): SSE 하나와 Read Model을 root layout에 둔다. 페이지를 옮겨도 스트림을 다시 열지 않는다
    - 공통 헤더(내비게이션, 스트림 상태, 오류), 본문 건너뛰기 링크, `:focus-visible` 표시
    - Overview(`lib/overview.ts`): 활성 Agent(연결됨·작업 중·대기·유휴, 화면에 정의를 적음), 알 수 없음, 오래됨, 실패 Task, Connection 수, Agent 상태별·Connection 상태별 개수. 모든 상태는 아이콘+글자
    - `/agents/[agentInstanceId]` 자리: 공용 Read Model에서 현재 상태만 보여 준다(나머지는 HQ-305). Roster의 Agent 이름이 링크
    - 700px 이하에서 표가 라벨 붙은 블록 한 열로 바뀐다. 애니메이션 추가 없음
  - 결정: "활성"은 보고된 상태 집합으로만 센다(추론 없음). Usage는 대응표대로 제외
  - 독립 리뷰(승인) 반영: "활성"에서 오래됨 제외(이벤트 없음으로 활성이라 말하지 않음), Overview E2E가 gap 감지를 테스트 밖으로 미루고 Stale 수를 실제로 검증, 좁은 화면 CSS를 `table.stack`으로 한정하고 role 명시, 클라이언트 이동 뒤 본문으로 Focus 이동, 잘못된 경로 값 디코드 방어, "실패 Task (누적)" 표기
  - verification: 단위 테스트(`lib/overview`), `pnpm test:e2e` 7/7(새 4개: Overview = API, 오래됨 ≠ 활성, 키보드·Focus·Agent 페이지·스트림 1개 유지, 360px 가로 스크롤 없음), `pnpm verify`(345)

### HQ-305 — Agent 상세 화면
- Status: Done (2026-12-10, PR #32) · Risk: 2 · Role: Worker → Reviewer
- Objective: Agent 하나의 역할·Runtime·상태(사유 포함)·부모/자식·현재와 지난 Task·Tool 활동·Event Timeline·Capability·Connection 상태를 한 화면에서 본다.
- Background: ui-ux §4 Agent Detail
- Scope: `/agents/[id]` 화면(HQ-302 상세·필터, HQ-303 Tool 호출)
- Out of Scope: Trace(HQ-306), 원본 Event(HQ-307)
- Interfaces: Consumes HQ-302·HQ-303
- Dependencies: HQ-302, HQ-303, HQ-304
- Files Expected to Change: `apps/web/app/agents/**`, `apps/web/app/components/**`(새 컴포넌트), `e2e/**`
- Acceptance Criteria:
  - [x] 위임 시나리오에서 main의 자식 2명과 각 Tool 호출 상태가 보인다(G5)
  - [x] `unknown`·Stale·끊김 사유가 문장으로 보인다
- Verification: 위험도 2 기준 + G5
- Risks: 없음
- Execution Log:
  #### Run 2026-12-10-4
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result:
    - `/agents/[id]`: 현재 상태와 사유 문장(unknown·Stale·스스로 연결 해제·Connection 상태), 역할·Runtime·실행 위치, 부모/자식 링크, 현재·지난 Task, Tool 활동 표, Connection·Capability, 이 Agent의 최근 Event 50건
    - `useAgentDetail`: Agent 상세·Tool 호출·Event 페이지(`before=head`)를 읽는다. 공용 스트림에 새 Event가 오면 500ms throttle로 다시 읽는다(구독은 늘리지 않음). 다른 Agent로 이동하면 이전 내용을 지운다
    - 상태 문장(`staleReason`, `connectionReason`)과 Tool 상태 표시(`toolLook`)를 `lib/status`에 추가. 소요 시간은 런타임 보고값만 쓰고, 없으면 "보고 없음"
    - 늦게 온 실제 결과는 "한때 실행 안 됨으로 기록됨"을 함께 보인다(N6)
  - 관찰: 첫 E2E 실행에서 한 테스트가 13분 걸려 실패했다(API 시작 지연으로 추정, 앞 테스트 실패 직후). 수정 후 단독·전체 재실행은 정상(10.8s)
  - 독립 리뷰(승인) 반영: Agent 페이지마다 세대(generation)를 두어 늦은 응답이 다른 Agent 화면에 그려지지 않게 함, "끝난 Task"는 종료 상태(성공·실패·취소·건너뜀)만, 응답 항목 경계 검사, 같은 Connection의 Event에만 다시 읽기, 사유 중복·빈 목록 제거, Agent 이름을 속성에 넣지 않음
  - verification: 단위 테스트(사유 문장, Tool 상태 표시, Tool 표 XSS), `pnpm exec playwright test` 9/9(새 2개), `pnpm verify`(348)

### HQ-306 — Trace View
- Status: Done (2026-12-10, PR #33) · Risk: 2 · Role: Worker → Reviewer
- Objective: 세션 하나의 Agent·Task·Tool span을 부모-자식 관계, 시작·종료, 소요 시간, 상태, 누락 구간과 함께 본다.
- Background: ui-ux §4 Trace View, 위 "Trace 데이터 결정"
- Scope: 세션 목록과 선택(HQ-302), span 계산(Event·Tool 호출), 들여쓰기 트리와 막대, Gap 표시, 끝나지 않은 span 표시
- Out of Scope: 원본 Event(HQ-307)
- Interfaces: Consumes HQ-302·HQ-303
- Dependencies: HQ-302, HQ-303, HQ-305
- Files Expected to Change: `apps/web/app/trace/**`, `apps/web/lib/trace.ts`(+테스트), `e2e/**`
- Acceptance Criteria:
  - [x] 위임 시나리오의 trace에 main → worker·reviewer와 각 Tool span이 순서대로 보인다
  - [x] Gap 시나리오에서 누락 구간이 span 사이에 표시된다
  - [x] span 계산은 단위 테스트로 고정한다(끝나지 않은 span, 순서 뒤섞인 Event)
- Verification: 위험도 2 기준 + G5
- Risks: 긴 세션은 페이지를 나눠 읽는다
- Execution Log:
  #### Run 2026-12-10-5
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result:
    - `lib/trace.ts`(`buildTrace`): Event를 Projector 순서로 정렬한 뒤 span을 만든다. Agent span은 마지막 종료 Event(completed·failed·disconnected) 뒤에 그 Agent의 Event가 없을 때만 닫힌다. Task span도 같은 규칙. Tool span은 Read Model의 시작·종료
    - 부모-자식은 세션 Event의 `externalAgentId`와 `parentExternalAgentId`로 잇는다. 순환이 있어도 멈추지 않는다
    - 누락 구간: HQ 기록은 범위마다 하나로 합치고, 영향받은 Agent 중 루트에 가장 가까운 Agent 아래, 구멍 위치(다음 알려진 Event 시각)에 둔다. 소스가 보낸 gap은 각각 하나
    - `/trace`: 세션 목록(최근 50개)에서 고르고(`?connectionId=&session=`), 세션 Event를 앞으로 페이지 단위로 읽는다(최대 20×500건, 넘으면 표시). 들여쓰기 트리 + 막대. 끝나지 않은 span은 빗금 막대와 "끝나지 않음" 글자로 표시
    - 소요 시간: Tool은 보고값, Agent·Task는 "시각 차이"라고 밝힌다
  - 관찰: failure-gap 시나리오는 구멍 뒤에 새 span이 시작하지 않는다(상태 변경·Task 실패·연결 해제만). 그래서 E2E는 "구멍 앞 Tool span 다음에 오고, 구멍을 가로지르는 Agent·Task span 안에 있다"로 확인한다
  - 독립 리뷰(조건부 승인) 반영: 페이지 끝 판단을 거르기 전 길이로, 다시 읽기는 같은 세션 Event만(재연결로 여러 건이 한꺼번에 와도 모두 검사), 이 범위에 Event가 없는 Agent의 Task·Tool은 "확인되지 않은 Agent" 아래 표시(버리지 않음), 소스 gap은 Agent span을 다시 열지 않음, 화면 낭독기용 부모 이름, 빈 trace의 시각 줄 제거, 세션 목록 잘림 표시. 단위 테스트 3개 추가(8개)
  - E2E 관찰: 전체 실행이 15.9분 걸린 회차에 Stale 테스트가 15s 안에 바뀌지 않아 실패했다(타이머 지연 추정). timeout을 30s로 늘렸다. 단독 재실행은 11.5s로 통과
  - verification: 단위 테스트(`lib/trace` 5개: 트리·도착 순서 무관·열린 span·gap 위치·순환), `pnpm exec playwright test` 11/11(새 2개), `pnpm verify`

### HQ-307 — 원본 Event 보기 (Developer Mode)
- Status: Done (2026-12-10, PR #34) · Risk: 2 (콘텐츠 표시) · Role: Worker → Reviewer(보안)
- Objective: Agent 상태와 Trace span에서 그 근거가 된 원본 Event(저장된 형태: 마스킹·필드 제거 후)를 열어 볼 수 있다.
- Background: 종료 조건 (2), ui-ux §4 Trace "Raw Event 접근(Developer Mode)"
- Scope: Developer Mode 토글(브라우저 로컬 저장), Event 상세 패널(JSON을 텍스트로만 렌더링), Agent의 `lastStoreSequence`와 span → Event 링크
- Out of Scope: 원문(수집하지 않음)
- Interfaces: Consumes Event 조회
- Dependencies: HQ-306
- Files Expected to Change: `apps/web/app/components/event-detail.tsx`, `apps/web/lib/**`, `e2e/**`
- Acceptance Criteria:
  - [x] Agent의 현재 상태와 Trace span에서 근거 Event로 이동할 수 있다
  - [x] 표시되는 내용은 API가 저장한 값뿐이고 XSS 테스트를 통과한다
- Verification: 위험도 2 기준 + G5
- Risks: 저장된 payload도 마스킹 뒤의 값이라 민감도가 낮지만, Developer Mode는 기본으로 꺼 둔다
- Execution Log:
  #### Run 2026-12-10-6
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result:
    - Developer Mode: 헤더의 체크박스, 이 브라우저의 localStorage에만 저장(저장이 막히면 꺼진 상태). 기본은 꺼짐이고, 서버 렌더에서는 항상 꺼짐
    - `/events/[storeSequence]`: `GET …/events?after=n-1&limit=1`로 읽고 번호가 같은지 확인한다(새 API 없음). 저장된 값을 `<pre>` 텍스트로만 보여 준다(`EventDetail`). Developer Mode가 꺼져 있으면 내용을 읽지 않는다
    - 근거 Event 링크: Agent 상세의 현재 상태(최근 Event 중 Projector 순서로 마지막 상태 Event, 없으면 "마지막 Event"), Trace span마다(`TraceRow.evidence`: Agent·Task는 마지막 상태 Event, Tool은 마지막 변경, gap은 기록 자체), Timeline 항목마다
    - 한계: 연결 끊김으로 `unknown`이 된 경우 근거는 Connection 상태 Event인데, Agent의 Event만 보므로 그 Agent의 마지막 상태 Event를 가리킨다(사유 문장은 HQ-305에서 따로 보임)
  - 독립 보안 리뷰(승인) 반영: "상태의 근거 Event"는 그 Event가 정한 상태가 화면 상태와 같을 때만 붙이고, 아니면 "마지막 Event"라고 부른다(연결 끊김 `unknown` 포함). 웹 정렬에 세션 비교 추가(Projector와 동일), Tool span 링크는 "마지막 변경 Event", 같은 이름의 체크박스 중복 제거
  - 재검증: `caffeinate -i`로 감싼 전체 E2E 12/12(45.5s), `pnpm verify`(358)
  - verification: 단위 테스트(근거 Event 선택, span별 근거, `EventDetail` XSS), E2E 12개 중 11 통과 + 실패 1(HQ-111 disconnect)은 Mac 잠자기 중 발생(ISS-004), 반복 실행 3회 통과. HQ-307 E2E(꺼진 기본값 → 켜기 → Agent 상태·Trace span에서 원본 → 새로 고침 유지 → 끄면 숨김) 3회 통과

### HQ-308 — 긴 목록과 최근 N건 로드 (TD-010)
- Status: Done (2026-12-10, PR #35) · Risk: 2 · Role: Worker → Reviewer
- Objective: 로그가 커져도 Dashboard 첫 표시가 빠르고 긴 목록이 끊기지 않는다.
- Background: TD-010, ui-ux §8(Virtualization)
- Scope: Timeline이 `before`로 최근 N건만 받고 `headCursor`부터 SSE를 연다, "이전 더 보기", 목록 가상화(새 의존성 없이 보이는 범위만 렌더링), 10만 건 로그는 시뮬레이터 부하 모드(`generateLoad`, HQ-112)로 만든다
- Out of Scope: 서버 측 성능 변경
- Interfaces: Consumes HQ-302
- Dependencies: HQ-302, HQ-307
- Files Expected to Change: `apps/web/app/components/timeline.tsx`, `apps/web/lib/{stream,events}.ts`, `docs/operations/technical-debt.md`(TD-010), 측정 기록(RES-005 후속 절)
- Acceptance Criteria:
  - [x] 10만 건 로그에서 첫 표시가 기존(전체 replay)보다 빠르고 2 s 이내다. 측정해 기록하고 TD-010을 닫는다
  - [x] "이전 더 보기"로 빠짐·중복 없이 과거를 이어 읽는다(테스트)
  - [x] 1만 건을 받아도 DOM 노드 수가 보이는 범위에 비례한다(테스트)
- Verification: 위험도 2 기준 + 측정 기록
- Risks: 가상화는 새 의존성 없이 직접 구현한다. 접근성(스크린리더 순서)을 확인한다
- Execution Log:
  #### Run 2026-12-10-7
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result:
    - `lib/timeline.ts`: 첫 페이지(`before=head`, 200건) → `headCursor`부터 SSE(`WorkspaceStream.restart`), "이전 더 보기"는 가진 것 중 가장 오래된 번호로 `before`. 짧은 페이지면 시작에 닿은 것. 기본 창은 200건이고, 사용자가 과거를 읽은 뒤에는 그 기록을 유지하며 실시간 Event만큼 늘어난다
    - 첫 페이지를 못 읽으면 1·2·4…30 s 간격으로 다시 시도한다(그동안 "다시 연결하는 중")
    - Timeline 가상화(새 의존성 없음): 200건 초과 시 40px 고정 행, 480px 창 안에서 보이는 행 ± 10행만 그린다. `aria-posinset`/`aria-setsize`로 순서와 전체 수를 알린다. 200건 이하는 전부 그린다(기존 테스트와 동작 유지)
    - 측정: `playwright.measure.config.ts` + `e2e/measure/first-display.measure.ts`(기본 Gate에 포함하지 않음). 결과는 RES-005 §8. TD-010 Closed
  - 독립 리뷰(수정 요청 → 반영): 가상 행의 둘째 줄이 잘리던 CSS 수정(E2E로 행 안에 들어오는지 확인), 빈 로그로 시작한 뒤 창 밖으로 밀린 Event도 다시 읽을 수 있음, 과거 요청 중 실시간 Event가 와도 구멍이 생기지 않음(요청 시 창 확장 + 응답은 같은 cursor일 때만 적용), 첫 페이지의 잘못된 Event는 건너뛰고 알림, reset 중 오래된 요청 무시, E2E 반복 클릭 대기. 키보드·스크롤 한계는 TD-014
  - 관찰: `caffeinate -i`만으로는 Maintenance Sleep을 막지 못했다(07:50 잠자기 중 테스트 정리가 4.5분 멈춤). 전원 연결 상태에서 `caffeinate -is`로 감싸면 통과(ISS-004 갱신)
  - verification: 단위 테스트(페이지 이어 읽기 빠짐·중복 없음, 짧은 첫 페이지, 창 밖으로 밀린 Event 다시 읽기, 읽은 기록 유지, 1만 건 렌더 행 수 < 40), E2E 13/13(새 1개: 최근 200건 → 이전 더 보기로 전체 → 실시간 이어 받기), 첫 표시 0.15~0.39 s(변경 전 3.8~16.3 s), `pnpm verify`(363)

### HQ-309 — Dashboard = API 일치 검증과 M3 종료 점검
- Status: Done (2026-12-10, PR #36) · Risk: 2 · Role: QA → Reviewer
- Objective: 종료 조건 (1)~(5)를 자동 테스트(E2E)와 실제 세션으로 확인한다.
- Scope: E2E에서 각 화면의 상태가 같은 시점 Query API 응답과 같은지 비교, 끊김·누락 시나리오 (실제 Claude Code 세션 1회는 HQ-311로 분리, 2026-12-10)
- Out of Scope: 새 기능
- Interfaces: 없음
- Dependencies: HQ-304~HQ-308
- Files Expected to Change: `e2e/**`, 이 파일, `docs/research/RES-002-claude-code-signals.md`(실세션 기록)
- Acceptance Criteria:
  - [x] 종료 조건마다 근거(테스트·관찰)가 기록된다 (실세션은 HQ-311)
- Verification: 위험도 2 기준 + G5
- Risks: 실세션은 HQ-211과 같은 방식(scratch 프로젝트, 합성 프롬프트)
- Execution Log:
  #### Run 2026-12-10-8
  - agent_id: claude-code:main (QA) · status: succeeded
  - 새 E2E 2개: 열린 Agent 페이지가 새로 고침 없이(같은 문서 표식 유지) 새 Event를 따라감(종료 조건 1). Connection 2개(heartbeat 없음 → 등록됨·유휴 Agent, 끊김·누락 → 알 수 없음)로 끊김·누락이 정리된 뒤 API 응답이 연속 두 번 같아진 스냅샷에 Roster의 모든 Agent 상태·Connection 상태·상태 종류별 Agent 상세가 수렴함(종료 조건 5)
  - 독립 리뷰(조건부 승인) 반영: HQ-211이 Dashboard를 확인했다는 잘못된 문장 수정, 비교가 `unknown` 하나에 그치던 테스트를 Connection 2개로, 고정 대기 대신 안정된 스냅샷, 앞 상태 양성 단언, 실세션을 HQ-311로 분리
  - 종료 조건별 근거(모두 `e2e/dashboard.spec.ts`, 전체 15/15 통과, `caffeinate -is`):

    | 종료 조건 | 근거 |
    |---|---|
    | (1) Event 발생 후 UI 반영 | 화면을 연 뒤 보낸 Event가 실시간으로 보임(delegation, HQ-111), 열린 Agent 페이지가 따라감(HQ-309), 과거를 읽은 뒤에도 실시간 이어 받기(HQ-308) |
    | (2) Agent 상태 → 원본 Event 추적 | Developer Mode에서 Agent 현재 상태·Trace span → 저장된 원본 Event(HQ-307) |
    | (3) 연결 끊김 표현 | Connection "끊김"·Agent "알 수 없음 / 연결이 끊긴 뒤 소식이 없음"(HQ-111), Agent 상세의 사유 문장(HQ-305) |
    | (4) 이벤트 누락 구간 표현 | Timeline의 ⚠ gap(HQ-111), Trace에서 구멍 위치에 한 번(HQ-306) |
    | (5) Dashboard와 API 상태 일치 | Overview 숫자 = API(HQ-304), Tool 호출 상태 = API(HQ-305), 모든 Agent·Connection 상태 = API(HQ-309) |

  - 실제 Claude Code 세션 1회: **실행하지 않음.** M2의 실제 세션 관찰(HQ-211)은 아직 사용자 사후 확인을 기다리고 있다. 또 실세션은 사용자의 Claude Code 사용량을 쓴다. 그래서 다시 실행할지는 사용자 결정으로 남긴다(current-status §3). M2 실세션(HQ-211)에서는 Bridge → Ingestion → Query API 경로까지 확인했고, Dashboard 화면은 실세션으로 열지 않았다(RES-002 §9). 그래서 실세션 데이터가 M3 화면에 그려지는 것은 아직 확인하지 않았다. 이 항목은 HQ-311로 분리했다
  - 그래서 M3는 이 Task의 머지 뒤에도 **In Progress**로 둔다. HQ-311(실세션)을 마치거나 사용자가 생략을 받아들이면 Done으로 바꾼다

### HQ-311 — 실제 Claude Code 세션으로 M3 화면 확인
- Status: Backlog (사용자 결정 대기) · Risk: 1 · Role: QA
- Objective: 실제 Claude Code 세션의 Event가 M3 화면(Overview·Agent 상세·Trace·원본 Event)에 그려지는 것을 한 번 확인한다.
- Background: HQ-309에서 분리. HQ-211은 Query API까지만 확인했고 Dashboard는 열지 않았다(RES-002 §9)
- Scope: HQ-211과 같은 방식(scratch 프로젝트, 합성 프롬프트), 화면 확인 기록
- Out of Scope: 새 기능
- Dependencies: HQ-309, 사용자 결정(current-status §3 5번: 실행 여부. 사용자의 Claude Code 사용량을 씀)
- Files Expected to Change: `docs/research/RES-002-claude-code-signals.md`, 이 파일
- Acceptance Criteria:
  - [ ] 실세션의 Agent·Tool 호출·Trace·원본 Event가 화면에 보이고 Query API와 같다는 기록이 남는다
- Verification: 위험도 1 기준

### HQ-310 — RES-004 3D 기술 조사와 OQ-6 ADR (Proposed)
- Status: Done (2026-12-10, PR #37; ADR-0008은 2026-12-10 사용자 승인으로 Accepted) · Risk: 1 (조사·결정 제안) · Role: Researcher → Architect
- Objective: M4 착수 전에 3D 기술 후보·목표 성능·대체 화면을 조사하고, MVP 3D 최소 범위(장식 vs 조작 인터페이스)를 ADR로 제안한다.
- Background: RES-004, OQ-6, ui-ux §3·§7·§8, 명세서 Phase 4
- Scope: 후보 비교(라이선스·번들 크기·접근성·Next.js 통합), 성능 목표(이벤트 폭주 시 렌더링이 수집을 방해하지 않음), ADR-0008(Proposed)
- Out of Scope: 구현, 새 의존성 추가(ADR에서 제안만)
- Interfaces: Produces ADR-0008(M4 Task 분해의 입력)
- Dependencies: HQ-300
- Files Expected to Change: `docs/research/RES-004-*.md`, `docs/research/README.md`, `docs/decisions/ADR-0008-*.md`, `docs/decisions/README.md`, `docs/operations/risks.md`(RSK-013 갱신), `docs/foundation/product.md`(OQ-6 상태 링크만) — 뒤 둘은 리뷰에서 추가(2026-12-10)
- Acceptance Criteria:
  - [x] 후보마다 근거(공식 문서·버전·라이선스)가 있다
  - [x] ADR-0008이 Proposed로 작성되고 사용자 결정 항목이 정리된다
- Verification: 위험도 1 기준
- Risks: Accepted는 사용자 승인. M4 Task는 그 뒤에 나눈다
- Execution Log:
  #### Run 2026-12-10-9
  - agent_id: claude-code:main (Researcher → Architect) · status: succeeded
  - result: [RES-004](../../research/RES-004-3d-office.md)(후보 5개: 버전·게시일·라이선스는 npm 레지스트리, 기능은 R3F 공식 문서), [ADR-0008](../../decisions/ADR-0008-mvp-3d-office-scope.md) Proposed(범위 A 관찰 전용, three + R3F, 사용자 결정 4개). 새 의존성 설치 없음
  - Unknown으로 남긴 것: 실제 번들 크기, WebGPURenderer 대체 동작(공식 매뉴얼 404), Babylon tree-shaking 효과
  - 독립 리뷰(조건부 승인) 반영: "수집을 막을 수 없다"를 추론으로 표기하고 수집 비방해 측정 목표 추가, 평균 프레임 대신 Long Task 기준, 애니메이션은 상태 전환에만(demand 렌더와 맞춤), ui-ux §3 화면 영역·상호작용 범위 표와 결정 5 추가, drei 의존 기능 구분, pixi.js 게시일 정정, "2주 미만"을 탈락 근거에서 뺌, RSK-013·OQ-6 갱신

### HQ-312 — Query 응답 시간 측정과 세션 목록 부담 줄이기 (TD-013)
- Status: Done (2026-12-10, PR #38) · Risk: 1 · Role: Worker → Reviewer
- Objective: 10만 건 로그에서 M3 Query API의 응답 시간을 재고, 필요하면 인덱스나 화면 쪽 조정을 한다.
- Background: TD-013(HQ-302 리뷰), HQ-308에서 하기로 했으나 첫 표시 측정만 했다
- Scope: 측정 도구(`e2e/measure/query.measure.ts`, 시드 공용화 `e2e/measure/seed.ts`), 결과를 TD-013·RES-005에 기록, 결과에 따른 조정
- Out of Scope: 세션 요약 Projection(필요해지면 새 Task)
- Files Expected to Change: `e2e/measure/**`, `apps/web/app/trace/use-trace.ts`, `docs/operations/technical-debt.md`, `docs/research/RES-005-load-measurement.md`, 이 파일, backlog·current-status·changelog
- Acceptance Criteria:
  - [x] 10만 건에서 세션 목록·세션 필터 Event·Tool 호출·Agent 조회의 p50/p95가 기록된다
  - [x] 결과에 따른 결정(인덱스 추가 여부)이 TD-013에 기록된다
- Verification: 위험도 1 기준
- Execution Log:
  #### Run 2026-12-10-10
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result: 측정값은 TD-013과 RES-005 §9. 세션 목록만 p50 269 ms / p95 461 ms이고 나머지는 수 ms~수십 ms라 인덱스는 추가하지 않음. Trace 화면의 세션 목록 다시 읽기를 1 s → 5 s 간격으로 늘림(Event가 올 때마다 전체 집계를 반복하지 않게). TD-013은 Low로 낮추고 Open 유지
  - 독립 리뷰(조건부 승인) 반영: 워밍업 분리·20회·nearest-rank p95·모든 호출 200 검사·main Agent 있는 세션만 선택 뒤 다시 측정, 긴 세션은 재지 않았다는 한계와 추론 표기

### HQ-313 — 가상 Timeline 키보드 포커스·스크롤 위치·보관 상한 (TD-014)
- Status: Done (2026-12-10, PR #40) · Risk: 2 · Role: Worker → Reviewer
- Objective: 긴 Timeline에서 키보드 포커스를 잃지 않고, 실시간 Event가 보던 위치를 밀지 않고, 오래 열어 둔 탭의 메모리가 한없이 늘지 않게 한다.
- Background: TD-014(HQ-308 리뷰)
- Scope: 포커스가 있는 행은 창 밖이어도 렌더, 위에 추가될 때 scrollTop 보정, 보관 상한 `MAX_KEEP`(5만 건)
- Out of Scope: 창 밖 행으로의 Tab 이동(TD-014 (1)로 남김)
- Files Expected to Change: `apps/web/app/components/timeline.tsx`, `apps/web/app/globals.css`, `apps/web/lib/timeline.ts`(+테스트), `e2e/dashboard.spec.ts`, TD-014, 이 파일, backlog·current-status·changelog
- Acceptance Criteria:
  - [x] 포커스가 있는 행에서 멀리 스크롤해도 포커스가 그 링크에 남는다(E2E)
  - [x] 중간까지 스크롤한 상태에서 실시간 Event가 와도 같은 행이 같은 위치에 있다(E2E, 1px 이내)
  - [x] 보관 수가 5만 건을 넘지 않는다. 상한에 닿으면 더 읽지 않고 그 사실을 알린다(단위 테스트, 리뷰 뒤 조건 수정)
- Verification: 위험도 2 기준 + G5
- Execution Log:
  #### Run 2026-12-10-11
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result: 가상 행을 절대 위치로 바꿔(DOM 순서는 index 순) 보이는 범위 밖의 포커스 행도 함께 그린다. 첫 행의 번호를 기억해 새 Event가 위에 붙으면 그 수만큼 scrollTop을 더한다(맨 위를 보고 있을 때는 그대로 최신을 보여 줌). `MAX_KEEP` 5만 건: 상한에서는 과거를 더 읽지 않고 안내한다. 잘린 짧은 과거 페이지는 "시작에 닿음"으로 보지 않는다
  - 독립 리뷰(조건부 승인) 반영: 상한에서 "이전 더 보기"가 아무것도 못 하는 버튼이 되던 문제 → 상한이면 버튼 대신 안내 문장, 브라우저 스크롤 앵커링 끔(`overflow-anchor: none`), 위에 추가가 없으면 앵커 탐색 생략, 실시간 Event 한 건은 정렬 없이 맨 위에 붙이는 빠른 경로(`mergeEvents`)
  - verification: 단위 테스트(상한·안내 조건), E2E(포커스 유지, 위치 고정 + HQ-308 회귀)

