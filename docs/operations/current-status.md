# Current Status

> 목적: 프로젝트의 현재 상태와 세션 간 인계. **모든 세션이 시작할 때 읽고, 끝날 때 갱신한다.**
> 관리 책임: Coordinator (매 세션)
> 최종 갱신: 2026-12-10 — Claude Code (M3 화면 HQ-301~308 Done, HQ-309 종료 점검)

## 1. 요약
- 단계: **M3 / Phase 3 Operations Dashboard — In Progress**. M2 Done(2026-12-09), M1 Done(2026-11-27), M0 완료(HQ-005는 Backlog)
- 완료: M0, M1(HQ-101~113), M2(HQ-200~211, 2026-12-09). 최근: HQ-204(PR #19), HQ-206(#21), HQ-207(#22), HQ-205(#23), HQ-208·209(#24), HQ-210(#25), HQ-211(#26). HQ-300 #27 ~ HQ-310 #37, HQ-312 #38 Done. M3 남은 것: HQ-311(사용자 결정), ADR-0008 결정
- Gate: CI가 PR마다 `verify`·`integration` 실행. main 보호: 필수 check는 CI 2개(HQ-006부터 승인 필수 없음)
- Git: Task마다 브랜치 → 로컬 독립 리뷰 → PR(`risk:*` 라벨) → CI 통과 → 머지. CodeRabbit은 2026-12-09부터 미사용. 2026-12-09 자율 진행 승인으로 Agent가 CI·리뷰 후 직접 머지 ([review-protocol §6](../agents/review-protocol.md#6-작업--머지-흐름-2026-11-23-사용자-결정-hq-004))

## 2. 진행 중 / 대기
| Task | 상태 | 비고 |
|---|---|---|
| HQ-313 가상 Timeline 접근성 (TD-014) | In Review | 포커스 유지·위치 고정·상한 |
| ADR-0008 (HQ-310 Done) | Proposed | 사용자 결정 → 승인되면 M4 Task 분해 |
| HQ-311 실세션으로 M3 화면 확인 | Backlog | 사용자 결정 대기(§3 5번) |
| HQ-114 Gap 증분 검사 | Backlog (보류) | 정상 상태 Gap 감지가 충분히 빠름 |
| HQ-005 Claude Code 설정 | Backlog | 설정 변경 승인 필요 |

## 3. 사용자 결정 대기
1. 남은 Open Questions: OQ-5(Orca 등 기존 도구와의 관계), 명세서 Open Decisions. OQ-6(MVP 3D 최소 범위)은 [ADR-0008](../decisions/ADR-0008-mvp-3d-office-scope.md) Proposed — 결정 항목 4개(범위 A, three + R3F, 목표 수치, 아트 방향)
2. HQ-005(프로젝트 `.claude/settings.json`, subagent 정의) 도입 여부
3. PR #4에서 물은 결정: `agent.completed → idle` 매핑(domain-model N4), 세션 내 시계 역행 시 시각 우선(event-schema N8), `apps/api`의 `@agent-hq/simulator` devDependency — 머지로 현재 방식 수용으로 간주, 이의가 있으면 새 Task
4. M2(HQ-211): 실제 세션 관찰의 사후 확인, scratch 파일 삭제 승인, 미관찰 hook 3종(Notification·StopFailure·PostToolUseFailure)을 두고 종료 조건 (2)를 충족으로 볼지. hook 설치 위치는 ADR-0007(프로젝트별 `.claude/settings.local.json`)대로 확정, Bridge 새 의존성은 없음
5. M3(HQ-311): 실제 Claude Code 세션으로 M3 화면을 한 번 확인할지(사용자의 Claude Code 사용량을 씀), 아니면 E2E 근거만으로 종료 조건을 충족으로 볼지. HQ-211은 Query API까지만 확인했고 Dashboard 화면은 실세션으로 열지 않았다. 결정 전까지 M3는 In Progress

## 4. 인계 사항 (직전 세션 → 다음 세션)
- **2026-12-10 세션 결과 (M3)**: HQ-302~310·312를 PR #29~#38로 머지했다(자율 진행 승인). 화면: Overview(`/`), Agent 상세(`/agents/[id]`), Trace(`/trace`), 원본 Event(`/events/[n]`, Developer Mode), Timeline은 최근 200건 + "이전 더 보기" + 가상화. 종료 조건 (1)~(5)의 E2E 근거는 M3 파일 HQ-309. **M3를 Done으로 바꾸려면 사용자 결정 §3 5번(HQ-311)이 필요하다.** M4는 ADR-0008(Proposed) 승인 뒤 Task를 나눈다.
- 측정 도구: `pnpm build && pnpm exec playwright test -c playwright.measure.config.ts [first-display|query]`(10만 건 시드, 기본 Gate 아님). 결과는 RES-005 §8·§9.
- 무인 로컬 E2E는 `caffeinate -is`로 감싼다(ISS-004: Mac 잠자기 중 실패). 기록된 이슈 ISS-003·004, 부채 TD-013(Low)·TD-014.
- **M2 진행**: [M2 파일](../tasks/milestones/M2-local-bridge-claude-code.md). HQ-200~203 Done, HQ-204(PR #19)·HQ-206(PR #21) Done. HQ-207(PR #22) Done. HQ-205(PR #23) Done. HQ-208·209(PR #24)·HQ-210(PR #25) Done. HQ-211(PR #26) Done → **M2 Done**. M3 계획(HQ-300) 리뷰 중.  ADR-0007은 Accepted(2026-11-27). Bridge는 `apps/bridge`(`agent-hq-bridge pair|run|status`).
- main은 보호되어 직접 push할 수 없다. 모든 변경은 Task 브랜치와 PR로 들어간다. 머지는 원래 사용자만 하지만, 2026-12-09 자율 진행 승인 동안은 Agent가 CI·로컬 리뷰 뒤 직접 머지한다.
- 머지 흐름(HQ-006): PR에 `risk:0`~`risk:3` 라벨. 로컬 독립 리뷰 필수(위험도 0은 자가 점검), CodeRabbit은 쓰지 않는다(2026-12-09). main 보호는 CI 필수만.
- 이제부터 작업 흐름은 [review-protocol §6](../agents/review-protocol.md#6-작업--머지-흐름-2026-11-23-사용자-결정-hq-004)을 따른다 (Task 브랜치 → 로컬 리뷰 → PR + `risk:*` 라벨 → CI → 머지).
- dev DB를 초기화(`prisma migrate reset`)해야 하는 상황이 오면 사용자 승인을 받는다. Prisma도 Agent 실행 시 이를 거부한다.
- **Node 26 필요**: 저장소에서 `nvm use`. Agent 셸은 nvm 기본값(24)이 잡히므로 `PATH="$HOME/.nvm/versions/node/v26.13.1/bin:$PATH"`를 앞에 붙인다.
- 로컬 인프라: `pnpm infra:up` (Docker Desktop이 실행 중이어야 한다). 컨테이너 `agent-hq-postgres-1`, `agent-hq-redis-1`.
- 제품·도메인·이벤트·보안·UX는 명세서가 기준이며, 통합 문서의 "통합 노트"가 본문보다 우선한다.
- Source는 외부 ID를 보내고 HQ가 매핑한다 (ADR-0006). 파싱 결과만 저장·로그한다.
- Query·SSE: `GET /workspaces/local/{agents,tasks,connections,events,stream}`. 계약은 architecture N7. SSE는 `Last-Event-ID`로 이어 받는다.
- Ingestion: `POST /events`, 배치 원자적. 계약은 architecture N6. 전역 Host/Origin Guard가 있다. Web UI는 Next.js rewrite 프록시(`/hq-api/*`)로 같은 Origin에서 부르므로 GET·SSE에는 `API_ALLOWED_ORIGINS` 설정이 필요 없다(향후 브라우저 POST는 Origin이 붙으므로 필요, architecture N7).
- E2E(G5): `pnpm test:e2e`. 처음 한 번 `pnpm exec playwright install chromium`. API를 4000 포트에 직접 띄우므로 dev API(`pnpm dev:api`)를 먼저 멈춘다. E2E DB `agent_hq_e2e`, Redis DB 1.
- 테스트는 `@agent-hq/*`를 소스에서 읽는다 (`vitest.config.ts` alias). `pnpm lint`·`test`·`typecheck`·`build`는 Prisma Client를 먼저 생성한다.
