# M3 — Operations Dashboard (명세서 Phase 3)

> 목표: 실제 Event를 이해할 수 있는 UI로 표현한다. Dashboard v0(HQ-109)을 Overview·Agent 상세·Tool 활동·Trace·원본 Event로 넓힌다.
> 종료 조건 (명세서 Phase 3): (1) Event 발생 후 UI 상태 반영 (2) Agent 상태와 원본 Event 추적 가능 (3) 연결 끊김 표현 (4) 이벤트 누락 구간 표현 (5) Dashboard와 API 상태 일치
> 상태: In Progress (2026-12-09 계획 작성, HQ-300)
> 입력: [ui-ux](../../foundation/ui-ux.md) §4·§7·§8, [architecture](../../foundation/architecture.md) N6·N7·N7a, [domain-model](../../foundation/domain-model.md) N4·N5, TD-010(Timeline 전체 replay), TD-012(SIGKILL 세션), M2 결과([RES-002 §9](../../research/RES-002-claude-code-signals.md))
> 각 Task의 Verification은 [quality-gates §3](../../engineering/quality-gates.md#3-위험도별-필수-gate)을 따른다. 리뷰는 로컬 독립 리뷰이며, CodeRabbit은 쓰지 않는다(2026-12-09).

## 범위 결정
- **포함**: Overview, Agent 상세, Tool 활동, Trace View(세션별 span), 원본 Event 보기(Developer Mode), 누락·끊김·Stale 표현, 긴 목록 처리(TD-010), Dashboard = API 검증.
- **제외(이유)**:
  - Workspace/Project 전환: Phase 1은 로컬 단일 Workspace(security §5).
  - Usage Summary: Claude Code adapter가 사용량을 보내지 않는다(Capability `tokenUsage: false`). 데이터가 생기면 추가한다.
  - Mission Detail·Approval Inbox: Mission과 승인 신호의 출처가 아직 없다(M5).
  - 이 Task 목록은 ui-ux §4 중 **데이터가 있는 것**만 다룬다. 없는 기능을 있는 것처럼 보이지 않게 하기 위해서다.
- **M4 전제**: RES-004(3D 기술·목표 수준) 조사와 OQ-6(MVP 3D 최소 범위) ADR을 M3 안에서 끝낸다(HQ-309).

## 의존성

| Task | 선행 |
|---|---|
| HQ-300 | M2 종료 |
| HQ-301 | HQ-300 |
| HQ-302 | HQ-300 |
| HQ-303 | HQ-301 |
| HQ-304 | HQ-301, HQ-302, HQ-303 |
| HQ-305 | HQ-302, HQ-303 |
| HQ-306 | HQ-303 |
| HQ-307 | HQ-301 |
| HQ-308 | HQ-304~HQ-307 |
| HQ-309 | HQ-300 (언제든 병행) |

---

### HQ-300 — M3 Task 분해
- Status: In Review (2026-12-09) · Risk: 1 · Role: Coordinator → Reviewer
- Objective: M3를 실행 가능한 Task로 나누고 범위(포함·제외)를 정한다.
- Background: M2 종료(HQ-211), roadmap
- Scope: 이 파일, backlog, roadmap, current-status, changelog
- Out of Scope: 구현
- Interfaces: 없음
- Dependencies: M2 종료
- Files Expected to Change: 이 파일, `docs/tasks/backlog.md`, `docs/foundation/roadmap.md`, `docs/operations/{current-status,changelog}.md`, M2 파일(Done 확정), `CLAUDE.md` §2(현재 단계 문구 — 자율 진행 승인 범위에서 사실 갱신)
- Acceptance Criteria:
  - [x] M3 Task마다 Scope·Out of Scope·AC·Dependencies·Files Expected to Change가 있다
  - [x] 명세서 Phase 3 항목마다 포함 또는 제외(이유)가 정해져 있다
- Verification: 위험도 1 기준
- Risks: 없음

### HQ-301 — Query API 확장: Agent 상세·Event 필터·최근 N건
- Status: Backlog · Risk: 3 (API 계약) · Role: Worker → Reviewer
- Objective: Agent 한 명의 상세와 그 Agent의 Event만, 그리고 로그 끝에서부터 최근 N건을 조회할 수 있다.
- Background: ui-ux §4 Agent Detail, TD-010(Dashboard가 매번 전체 로그를 받음)
- Scope: `GET /workspaces/:id/agents/:agentInstanceId`(AgentView + 자식 Agent 목록), `GET .../events`에 `agentInstanceId`·`sessionId` 필터와 `before`(끝에서부터 역순 페이지) 추가, 계약(contracts)·architecture N7 갱신, Web 프록시 rewrite 경로 추가
- Out of Scope: 화면(HQ-303~307)
- Interfaces: Produces 계약 `AgentDetail`, `eventsQuerySchema` 확장
- Dependencies: HQ-300
- Files Expected to Change: `packages/contracts/src/query/**`, `packages/database/src/{query-store,event-store}.ts`, `apps/api/src/query/**`, `apps/web/next.config.ts`, `apps/api/test/query-stream.int.test.ts`, `docs/foundation/architecture.md` N7
- Acceptance Criteria:
  - [ ] Agent 상세에 부모와 자식(같은 Connection 범위의 `parentExternalAgentId`)이 나온다. 없는 Agent는 404다
  - [ ] Event 조회를 Agent·세션으로 거를 수 있고, `before`로 최근 N건을 역순 페이지로 받을 수 있다(cursor 규칙은 N7과 같음)
  - [ ] 기존 조회·SSE 계약은 바뀌지 않는다(기존 테스트 통과)
- Verification: 위험도 3 기준 + G4
- Risks: 인덱스 없는 필터는 큰 로그에서 느리다 → 필요한 인덱스를 함께 정한다(migration이면 기록)

### HQ-302 — Tool 호출 Read Model
- Status: Backlog · Risk: 3 (Projection·migration) · Role: Architect → Worker → Reviewer
- Objective: Tool 호출마다 상태(실행 중·완료·실패·실행 안 됨·끝나지 않음), 시작·종료 시각, 소요 시간을 조회할 수 있다.
- Background: ui-ux §4 Tool Activity·Trace, RES-002 §5.4(늦은 Post·`not_executed`가 둘 다 남음)
- Scope: Projection `tool_call_state`(Connection·외부 호출 ID 단위), Projector 규칙(늦은 Post는 상태를 덮되 `not_executed` 기록도 보존), Replay 동일성, `GET .../tool-calls?agentInstanceId=`
- Out of Scope: 화면
- Interfaces: Produces `ToolCallView`
- Dependencies: HQ-300
- Files Expected to Change: `packages/database/prisma/**`(migration), `packages/database/src/projection-store.ts`, `apps/api/src/projection/**`, `apps/api/src/query/**`, `packages/contracts/src/query/**`, `apps/api/test/projection.int.test.ts`, `docs/foundation/domain-model.md` 통합 노트
- Acceptance Criteria:
  - [ ] 시작만 있는 호출은 `running`(세션이 끝나면 `unfinished`)으로, `not_executed` 뒤 늦은 Post는 실제 결과로 보이되 두 기록이 모두 남는다
  - [ ] 실시간 = Replay, 순서 무관 테스트를 통과한다
- Verification: 위험도 3 기준 + G4
- Risks: 세션 종료 판정은 `agent.disconnected`(main)만 쓴다(SIGKILL은 TD-012)

### HQ-303 — Dashboard 구조: Overview와 라우팅
- Status: Backlog · Risk: 2 · Role: Worker → Reviewer
- Objective: Overview(활성 Agent 수, 상태별 개수, 실패 Task, Connection 상태, Unknown·Stale 수)와 Agent 상세로 가는 링크, 키보드로 이동할 수 있는 구조를 만든다.
- Background: ui-ux §2·§4 Overview·§8
- Scope: Next.js 라우트(`/`, `/agents/[id]`), Overview 요약 카드(아이콘+텍스트), 공용 데이터 훅(SSE 하나를 페이지 간 공유), Focus 표시
- Out of Scope: Agent 상세 내용(HQ-304)
- Dependencies: HQ-301
- Files Expected to Change: `apps/web/app/**`, `apps/web/lib/**`, `e2e/dashboard.spec.ts`
- Acceptance Criteria:
  - [ ] Overview 숫자가 같은 시점의 Query API 응답과 일치한다(테스트)
  - [ ] Tab으로 주요 요소에 접근할 수 있고 Focus가 보인다
- Verification: 위험도 2 기준 + G5

### HQ-304 — Agent 상세 화면
- Status: Backlog · Risk: 2 · Role: Worker → Reviewer
- Objective: Agent 하나의 역할·Runtime·상태(사유 포함)·부모/자식·현재 Task·Tool 활동·Event Timeline·Capability·Connection 상태를 한 화면에서 본다.
- Background: ui-ux §4 Agent Detail
- Scope: `/agents/[id]` 화면(HQ-301 상세, HQ-302 Tool 호출, Agent 필터 Event)
- Out of Scope: Trace(HQ-305)
- Dependencies: HQ-301, HQ-302, HQ-303
- Files Expected to Change: `apps/web/app/agents/**`, `apps/web/app/components/**`, `e2e/**`
- Acceptance Criteria:
  - [ ] 위임 시나리오에서 main의 자식 2명이 보이고 각 Tool 호출 상태가 보인다(G5)
  - [ ] `unknown`·Stale·끊김 사유가 문장으로 보인다
- Verification: 위험도 2 기준 + G5

### HQ-305 — Trace View
- Status: Backlog · Risk: 2 · Role: Worker → Reviewer
- Objective: 세션 하나의 Agent·Tool span을 부모-자식 관계, 시작·종료, 소요 시간, 상태, 누락 구간과 함께 본다.
- Background: ui-ux §4 Trace View
- Scope: 세션 선택, span 목록(들여쓰기 트리 + 막대), Gap 표시, 끝나지 않은 span 표시
- Out of Scope: 원본 Event(HQ-306)
- Dependencies: HQ-302, HQ-303
- Files Expected to Change: `apps/web/app/**`, `apps/web/lib/**`, `e2e/**`
- Acceptance Criteria:
  - [ ] 위임 시나리오의 trace에 main → worker·reviewer와 각 Tool span이 순서대로 보인다
  - [ ] Gap 시나리오에서 누락 구간이 span 사이에 표시된다
- Verification: 위험도 2 기준 + G5

### HQ-306 — 원본 Event 보기 (Developer Mode)
- Status: Backlog · Risk: 2 (콘텐츠 표시) · Role: Worker → Reviewer(보안)
- Objective: 상태나 span에서 그 근거가 된 원본 Event(저장된 형태: 마스킹·필드 제거 후)를 열어 볼 수 있다.
- Background: 종료 조건 (2), ui-ux §4 Trace "Raw Event 접근(Developer Mode)"
- Scope: Developer Mode 토글(로컬 저장), Event 상세 패널(JSON, 텍스트로만 렌더링), Agent 상태의 `lastStoreSequence` → Event 링크
- Out of Scope: 원문(수집하지 않음)
- Dependencies: HQ-303
- Files Expected to Change: `apps/web/**`, `e2e/**`
- Acceptance Criteria:
  - [ ] Agent의 현재 상태에서 그 상태를 만든 Event로 이동할 수 있다
  - [ ] 표시되는 내용은 API가 저장한 값뿐이고 XSS 테스트를 통과한다
- Verification: 위험도 2 기준 + G5

### HQ-307 — 긴 목록과 최근 N건 로드 (TD-010)
- Status: Backlog · Risk: 2 · Role: Worker → Reviewer
- Objective: 로그가 커져도 Dashboard 첫 표시가 빠르고 긴 목록이 끊기지 않는다.
- Background: TD-010, ui-ux §8(Virtualization)
- Scope: Timeline이 `before`로 최근 N건만 받고 그 cursor부터 SSE를 연다, "이전 더 보기", 목록 가상화(새 의존성 없이 창 크기만큼만 렌더링)
- Dependencies: HQ-301
- Files Expected to Change: `apps/web/**`, `docs/operations/technical-debt.md`(TD-010)
- Acceptance Criteria:
  - [ ] 이벤트 10만 건 로그에서 첫 표시 시간을 측정해 기록하고 TD-010을 닫는다
- Verification: 위험도 2 기준 + 측정 기록

### HQ-308 — Dashboard = API 일치 검증과 M3 종료 점검
- Status: Backlog · Risk: 2 · Role: QA → Reviewer
- Objective: 종료 조건 (1)~(5)를 자동 테스트(E2E)와 실제 세션으로 확인한다.
- Scope: E2E에서 각 화면의 상태가 같은 시점 Query API 응답과 같은지 비교, 끊김·누락 시나리오, 실제 Claude Code 세션 1회로 확인
- Dependencies: HQ-304~HQ-307
- Files Expected to Change: `e2e/**`, M3 파일
- Acceptance Criteria:
  - [ ] 종료 조건마다 근거(테스트·관찰)가 기록된다
- Verification: 위험도 2 기준 + G5

### HQ-309 — RES-004 3D 기술 조사와 OQ-6 ADR (Proposed)
- Status: Backlog · Risk: 1 (조사·결정 제안) · Role: Researcher → Architect
- Objective: M4 착수 전에 3D 기술 후보·목표 성능·대체 화면을 조사하고, MVP 3D 최소 범위(장식 vs 조작 인터페이스)를 ADR로 제안한다.
- Background: RES-004, OQ-6, ui-ux §3·§7·§8, 명세서 Phase 4
- Scope: 후보 비교(라이선스·번들 크기·접근성·Next.js 통합), 성능 목표(이벤트 폭주 시 렌더링이 수집을 방해하지 않음), ADR-0008(Proposed)
- Out of Scope: 구현, 새 의존성 추가(ADR에서 제안만)
- Dependencies: HQ-300
- Files Expected to Change: `docs/research/RES-004-*.md`, `docs/research/README.md`, `docs/decisions/ADR-0008-*.md`, `docs/decisions/README.md`
- Acceptance Criteria:
  - [ ] 후보마다 근거(공식 문서·버전·라이선스)가 있다
  - [ ] ADR-0008이 Proposed로 작성되고 사용자 결정 항목이 정리된다
- Verification: 위험도 1 기준
