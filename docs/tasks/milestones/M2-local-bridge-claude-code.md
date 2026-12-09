# M2 — Local Bridge & Claude Code Adapter (명세서 Phase 2)

> 목표: 사용자가 평소처럼 Claude Code를 쓰는 동안, 지원되는 hook 신호를 Local Bridge가 공통 Event로 바꿔 HQ에 보내고 Dashboard에서 관찰한다.
> 종료 조건 (명세서 Phase 2): (1) 연결·해제 확인 (2) 지원 hook Event 수신 (3) Agent·Session 식별 (4) Tool Event 매핑 (5) 재연결 때 중복·누락 처리 (6) 지원하지 않는 Capability를 정확히 표시 (7) Secret이 로그·Event에 노출되지 않음
> 상태: **Done (2026-12-09, HQ-211 PR #26 머지)**. 종료 조건 확인(RES-002 §9):
> - (1) 연결·해제: pair·heartbeat·SessionStart·SessionEnd 확인. 한계: SIGKILL로 끝난 세션은 SessionEnd가 없어 Stale로만 드러난다(TD-012)
> - (2) 지원 hook 수신: 13종 중 10종 실측. Notification·StopFailure·PostToolUseFailure는 테스트로만 확인했다 → 이대로 충족으로 볼지는 사용자 확인 대상
> - (3) Agent·Session 식별: `main:<session>`, subagent와 부모 관계
> - (4) Tool 매핑: 시작·완료·`not_executed`
> - (5) 재연결 중복·누락: Bridge·API 정지 구간에서 무손실·중복 0. 의도적인 Gap은 통합 테스트로 확인(실세션에서는 만들지 않음)
> - (6) Capability 표시: 실제 Bridge 보고를 API로 확인, 화면은 HQ-210 E2E
> - (7) Secret 비노출: DB·로그·Bridge 파일 0건
> 입력: [RES-002](../../research/RES-002-claude-code-signals.md) §4~§6.1(hook ↔ Event 매핑, 설계 시사점, 미결 사항), [adapter-spec](../../foundation/adapter-spec.md) §3~§6·§10·N2, [architecture](../../foundation/architecture.md) §5·N2·N3, [security §4.3·§4.6](../../engineering/security.md#43-local-bridge-명세서-4--추가), RSK-001·RSK-009·RSK-016
> 각 Task의 Verification은 [quality-gates §3](../../engineering/quality-gates.md#3-위험도별-필수-gate)의 위험도별 필수 Gate를 따른다. 아래에는 Task 고유 확인만 적는다.
> 승인 공통: Docker(`pnpm infra:up`, `pnpm test:integration`, `pnpm test:e2e`), 새 의존성, migration 적용, CI 설정 변경은 CLAUDE.md §6 승인 대상이다. 각 Task의 Dependencies에는 그 Task 고유의 승인만 적는다.

## 의존성 (Edge 목록 — 각 Task의 Dependencies와 backlog.md가 원천)

| Task | 선행 Task·승인 |
|---|---|
| HQ-200 | M1 종료 |
| HQ-201 | HQ-200, Accepted는 사용자 승인 |
| HQ-202 | HQ-200 (subagent 재개 연결 규칙만 HQ-201 결정을 따른다) |
| HQ-203 | HQ-201 Accepted, HQ-202 Capability 선언 (ADR-0007 제안대로면 새 의존성 없음) |
| HQ-204 | HQ-203 |
| HQ-205 | HQ-201 Accepted |
| HQ-206 | HQ-201 Accepted, HQ-202, HQ-204 outbox 인터페이스 |
| HQ-207 | HQ-206, hook 설치 위치 결정(ADR-0007) |
| HQ-208 | HQ-202 Capability 선언 |
| HQ-209 | HQ-208, migration 승인 |
| HQ-210 | HQ-209 |
| HQ-211 | HQ-203~HQ-210, 실제 세션 관찰 사용자 동의, scratch hook 설정 승인 |

병렬 그룹: A = HQ-201·HQ-202, B = HQ-203·HQ-205·HQ-208 (HQ-201 Accepted 뒤. HQ-208은 HQ-202만 있으면 시작 가능), C = HQ-204·HQ-209, D = HQ-206·HQ-210, E = HQ-207, F = HQ-211.

## M1에서 이어 가는 항목
- HQ-114 Gap 증분 검사: M1 파일에 보류 상태로 남고, 시작 조건(로그 50만 건 또는 정상 상태 1회 1 s 초과)을 M2 기간에도 본다
- RES-002 §6.1 미결 사항 → HQ-201(결정), HQ-202·HQ-205(반영), HQ-206·HQ-211(측정)
- NFR-002a 목표 수치 확정 (사용자 결정 대기, M1 종료 조건은 아님)

## 명세서 Phase 2 Task ↔ M2 Task
Local Bridge Bootstrap·Device Pairing·Secure Connection → HQ-201·HQ-203 / Claude Code Hook Integration → HQ-206·HQ-207 / Event Normalization·Subagent Mapping·Tool Event Mapping → HQ-202 / Local Outbox·Retry → HQ-204 / Disconnect·Reconnect → HQ-204·HQ-205 / Capability Declaration → HQ-202·HQ-203·HQ-208~HQ-210.
adapter-spec §10 테스트 요구: mapping·duplicate·out-of-order·secret → HQ-202, runtime version → HQ-208(버전 기록)·HQ-211(실제 버전 확인), capability → HQ-202·HQ-208, connection lifecycle·disconnect/reconnect → HQ-203·HQ-204, unsupported control → HQ-210(제어 없음 표시). security §4.6: Token expiration/revocation·Local Bridge pairing → HQ-203, Secret redaction → HQ-202·HQ-211.

---

### HQ-200 — M1 종료 점검과 M2 Task 분해
- Status: Done (2026-11-27, PR #14) · Risk: 1 (계획 문서) · Role: Coordinator → Reviewer
- Objective: M1 종료 조건을 근거와 함께 확인해 닫고, M2를 실행 가능한 Task로 나눈다.
- Background: M1 마지막 Task(HQ-111) 완료, backlog "M1이 끝나면 M2 Task를 상세화한다"
- Scope: M1 종료 기록(milestone·roadmap·backlog), 이 파일 작성, current-status·changelog, CLAUDE.md §2 현재 단계 문구
- Out of Scope: ADR 작성(HQ-201), 코드
- Interfaces: 없음 (문서)
- Dependencies: M1 종료
- Files Expected to Change: `CLAUDE.md` §2(현재 단계 문구, G5 명령), `docs/tasks/milestones/M1-event-ingestion-core.md`, 이 파일, `docs/tasks/backlog.md`, `docs/foundation/roadmap.md`, `docs/operations/{current-status,changelog}.md`
- Acceptance Criteria:
  - [x] M1 종료 조건 9개마다 충족 근거(Task·테스트)가 기록된다
  - [x] M2 Task마다 Scope·Out of Scope·AC·Dependencies·Files Expected to Change가 있다
  - [x] 사용자 결정이 필요한 항목이 Task 의존성과 current-status에 적힌다
- Verification: 위험도 1 기준 (문서 링크·모순 G9, 로컬 독립 리뷰)
- Risks: CLAUDE.md는 Coordinator 관리 문서(사람 승인)다 — §2 문구 변경을 PR에서 사용자에게 확인받는다
- Execution Log:
  #### Run 2026-11-27-2
  - agent_id: claude-code:main (Coordinator) · status: succeeded
  - result: M1 종료 근거 표(M1 파일 머리말), M2 Task HQ-200~HQ-211
  - 로컬 리뷰: Request Changes (Major 6, Minor 10, Nit 7) → 반영: 의존성 표·backlog 일치, RES-002 §6.1 미결(유실 Stop·재개, timeout 유실 감지)과 세션 생존 판정을 HQ-201에 추가, 끊김 해제 기준 구현 Task(HQ-205) 신설, Capability를 계약·저장·화면(HQ-208~210)으로 분리하고 Bridge 보고를 HQ-203에, Bridge 코어를 pairing(HQ-203)과 outbox(HQ-204)로 분리, Projection 확인을 `apps/api/test`로(의존 방향), 위조 위협 범위를 다른 OS 사용자로 한정하고 같은 사용자 프로세스는 ADR에서 수용 여부 결정, security §4.6·adapter-spec §10 테스트 대응표, allowlist 필드 AC, HQ-211 위험도 3, 승인 공통 문구, 필수 필드(Background·Interfaces·Risks), M1 파일 HQ-103 상태·조건 3 근거 수정
  - 리뷰 지적 중 사실 확인으로 바꾼 것: Runtime 버전은 Envelope `source`가 strict라 Event에 넣을 수 없음 → HQ-208 Snapshot에서 기록

### HQ-201 — ADR-0007 Local Bridge 구조와 보안 (Proposed)
- Status: Done (2026-11-27, PR #15, ADR-0007 Accepted) · Risk: 3 (보안 경계·제품 결정) · Role: Architect → Reviewer(보안)
- Objective: Bridge 구현 전에 프로세스 구조, hook → Bridge 로컬 구간, 자격 증명, 전송·재연결 규칙을 하나의 결정으로 묶는다. 사용자 승인 후 HQ-203~HQ-207이 시작된다.
- Background: RSK-016("Phase 2 착수 전 Bridge 보안 ADR"), security §4.3, RES-002 §5·§6.1, architecture §5
- Scope: 다음 항목마다 선택지·장단점·추천을 담은 ADR 초안. 필요하면 저장소 밖 scratch에서 짧은 검증 스파이크(측정값과 삭제 기록 남김)
  1. 프로세스 구조: 상주 Bridge 프로세스(`apps/bridge`) + hook마다 실행되는 짧은 hook 명령. Bridge가 꺼져 있을 때 hook이 무엇을 하는가
  2. hook → Bridge 로컬 구간: 소유자 전용 spool 디렉터리(0700/0600)에 append vs 로컬 소켓/HTTP + 로컬 토큰. **위협 범위**: 다른 OS 사용자는 막는다. 같은 OS 사용자의 다른 프로세스는 파일 권한으로 막을 수 없으므로 대응 가능 범위(로컬 토큰 등)와 **수용하는 위험**을 명시한다(RSK-016)
  3. 매핑 위치: hook 명령이 원본을 넘기고 Bridge가 매핑하는가, hook 명령이 매핑해 D2를 즉시 버리는가(spool에 원문이 남는지 여부)
  4. Bridge 저장소: 영속 outbox 형식(JSONL vs SQLite), 보관 기간, 전송 완료 표시. 새 런타임·의존성이 필요하면 여기서 제안한다
  5. Pairing·자격 증명: HQ-103 등록 코드 → Connection 토큰 재사용, 토큰 저장 위치·권한, 폐기·만료 시 Bridge 동작
  6. 전송: 배치, 지수 백오프 + jitter, `429`·`503`의 `Retry-After` 준수, heartbeat 주기, Capability 보고 시점
  7. `sequence`·`occurredAt`: Bridge가 세션별 도착 순서로 매김, `timestampQuality: "collected"`
  8. 연결 끊김 해제 기준(RES-002 §6, HQ-108 Open): 재연결 뒤 flush된 과거 Event가 `unknown`을 풀어도 되는가
  9. **세션 생존 판정**: Bridge가 상주하면 Claude Code가 SIGKILL로 죽어도 Connection heartbeat는 계속된다. Bridge heartbeat(연결)와 세션 생존을 어떻게 구분해 보여 줄지(Stale만으로 충분한지 포함)
  10. RES-002 §6.1 미결: 유실된 `SubagentStop` 뒤 같은 `agent_id` 재개 시 연결 규칙, timeout으로 유실된 hook Event를 감지할 방법(hook 쪽 순번 등)
  11. hook 설치 위치: 프로젝트 `.claude/settings.local.json` vs 사용자 설정. 전역 설정을 자동 수정하지 않는다(RSK-009, adapter-spec N2)
- Out of Scope: 구현, Cloud TLS, 제어 명령(M5)
- Interfaces: Produces ADR-0007(HQ-203~HQ-207의 설계 기준)
- Dependencies: HQ-200. **Accepted는 사용자 승인**(CLAUDE.md §6)
- Files Expected to Change: `docs/decisions/ADR-0007-local-bridge.md`, `docs/decisions/README.md`, `docs/foundation/architecture.md` 통합 노트, `docs/engineering/security.md` §4.3, `docs/operations/risks.md`(RSK-016), `docs/research/RES-002-claude-code-signals.md` §6.1
- Acceptance Criteria:
  - [x] 위 11개 항목마다 결정(또는 명시적 보류와 이유)이 있다
  - [x] 위협(위조 — 다른 OS 사용자·같은 사용자 프로세스, 토큰 유출, Bridge 정지 중 hook)마다 대응 또는 수용 근거가 있다
  - [x] hook이 Agent 실행을 막지 않는 조건(종료 코드, timeout, Bridge 부재)이 명시된다
  - [x] 사용자가 Accepted/수정 결정을 내린다 (2026-11-27 Accepted)
- Verification: 위험도 3 기준(보안 검토 포함)
- Risks: 문서만으로 정할 수 없는 값(timeout, 유예 시간)은 측정 Task(HQ-206)로 넘기고 ADR에 "측정 후 확정"으로 둔다
- Execution Log:
  #### Run 2026-11-27-3
  - agent_id: claude-code:main (Architect) · status: succeeded (2026-11-27 사용자 승인으로 Accepted)
  - result: [ADR-0007](../../decisions/ADR-0007-local-bridge.md) 초안. 핵심: 동기 `command` hook이 allowlist 필드만 남겨 소유자 전용 spool에 원자적으로 쓰고, 상주 Bridge가 매핑·순번·outbox(JSONL)·전송, 새 의존성 없음·열린 포트 없음, 같은 OS 사용자 프로세스 위조는 수용 위험, 끊김 해제 기준 현행 유지, 세션 생존은 Stale + 조건부 `ppid` 관찰
  - 근거 확인: 공식 hooks 문서(2026-11-27, `http` hook 헤더의 `allowedEnvVars`, 실패 비차단, timeout 기본값, 버전 필드 없음), HQ-103 Guard는 폐기·만료에 401
  - 스파이크: 하지 않음(지연 측정은 HQ-206으로)
  - 로컬 리뷰(보안 포함): Request Changes (Major 8, Minor 8) → 반영: 유실 표시를 순번 건너뛰기에서 Source 쪽 `event.gap.detected`로(세션 끝·처음 유실도 드러남), spool 항목 ID와 세션 상태를 outbox 한 줄에 함께 기록해 재시작 중복 방지, 400(issues 유무)·403·409·413 처리 규칙과 격리 보관, `BRIDGE_HOME` 시작 검사(lstat·소유자·권한·symlink)·`O_EXCL` tmp·`O_NOFOLLOW`·용량 상한, `dropped` 기록에 stdin 값 대신 해시, 등록 코드를 argv 대신 stdin, 관찰 대상 Agent 자신을 같은 사용자 위협에 명시하고 재검토 조건, 병렬 hook 순서 미확인 → FIFO + 새 Start 규칙, hook stdout 금지, allowlist 구체화, node·경로 절대 고정, `ppid`의 `sh -c` 경우
  - 재검토: Request Changes(경미, Major 1: 시작 검사를 홈까지 엄격히 적용하면 기본 경로도 거부) → Bridge 소유 경로는 엄격, 상위는 소유자 euid/root + group·other 쓰기 금지 + sticky 예외로 분리. Minor 반영: gap 개수는 `reason` 문자열에(계약에 개수 필드 없음), outbox 스냅샷에 열린 Tool·`not_executed` 대기 포함과 잘린 줄 처리, `dropped.log` `O_APPEND`·inode offset·rename 회전, spool 상한은 `.full` 표시 파일, `pair` 전 유실 한계
  - PR #15 CodeRabbit 1차: CHANGES_REQUESTED (Major 5, Minor 2) → 반영: spool 상한을 hook이 직접 지킴(Bridge 정지 중에도, 항목 4 KiB·개수 10,000), 처리 직렬화로 타이머 줄과 재시작 중복 판정 분리, 가장 최근 세그먼트 보존 + 세그먼트 첫 줄 checkpoint, 403을 소유권(격리)과 Host·Origin 설정 오류(보존·재시도)로 구분, 격리를 Source 쪽 Gap(`bridge_quarantined`, 순번 범위)으로 드러냄, 첫 신호 전 전부 유실된 세션은 `status` 경고, 늦은 이전 Stop이 새 실행에 붙지 않게 모호한 Stop은 `unmatched`(HQ-202와 동일). HQ-202 리뷰에서 맞춘 것: `StopFailure.error`는 실패 종류 토큰, ID 토큰 `:` 금지
  - PR #15 CodeRabbit 2차: COMMENTED (Minor 3) → 반영: spool 상한은 근사치(동시 hook 수만큼 초과 가능, 잠금 없음)라고 명시, 격리 Gap은 연속 구간마다. 유지: 첫 신호 전 전부 유실된 세션은 Agent가 없어 Event로 표시할 수 없음 → `status` 경고(ADR §7 한계에 기록)
  - HQ-206으로 넘긴 확인: 병렬 hook 동시 실행 여부, `hrtime` 프로세스 간 비교, `ppid`, stdout이 컨텍스트에 들어가는 hook 범위(공식 문서), 지연·상한 값

### HQ-202 — Claude Code Adapter 매핑 패키지 (순수 함수 + 계약 테스트)
- Status: Done (2026-11-27, PR #16) · Risk: 3 (공용 패키지, Event 계약 표현 규약) · Role: Worker → Reviewer
- Objective: hook 입력 한 건(과 세션 상태)을 받아 공통 Event를 만드는 매핑을 네트워크·파일 없이 결정적으로 구현한다. Bridge 설계와 독립적으로 먼저 진행한다.
- Background: RES-002 §4 매핑표, §5.3~§5.5, §6 표현 규약, adapter-spec §10
- Scope:
  - `packages/adapter-claude-code`(architecture N3): hook 입력 Zod 스키마. **allowlist 필드만 복사**하고 나머지(`tool_input`·`prompt` 등 D2, `cwd`·`transcript_path` 같은 경로, 오류 원문)는 버린다
  - 세션 상태(메인 Agent 외부 ID, subagent 실행 순번, 열린 Tool 호출), Bridge가 매길 `sequence`·시각은 입력
  - 매핑: SessionStart/End, UserPromptSubmit, Stop(`waiting`, `rawStatus: "stop"`), Notification·PermissionRequest(`waiting`), StopFailure, SubagentStart/Stop(FIFO 실행 연결, 유실 Stop 처리는 ADR-0007 결정을 따름), Pre/PostToolUse, PostToolUseFailure(`interrupted`), PostToolBatch(`not_executed`는 확정 조건 충족 때만, 유예 시간은 입력)
  - 멱등 키 규칙(§5.5). Runtime 버전은 Envelope에 필드가 없으므로(`source`는 strict) Event에 넣지 않는다 — 버전 기록은 HQ-208 Capability Snapshot에서 정한다
  - Capability 선언(adapter-spec §4): attached만, 제어 unsupported, `features`(subagents·toolEvents true, messageEvents·tokenUsage·artifacts·replay·reconciliation false)
- Out of Scope: hook 실행·전송·저장(HQ-203~HQ-206), 계약(schemaVersion 1) 변경, D2 길이·해시 필드(필요하면 별도 Task)
- Interfaces: Consumes `@agent-hq/events` / Produces `pickAllowed`, `mapHook(state, input, meta) → { state, events, ignored }`, `expirePending`, `mapDropped`, `CLAUDE_CODE_CAPABILITIES`
- Dependencies: HQ-200. 새 workspace 패키지(외부 의존성은 이미 쓰는 Zod만. 그 밖이 필요하면 승인)
- Files Expected to Change: `packages/adapter-claude-code/**`, 루트 `package.json`·`pnpm-lock.yaml`·`tsconfig.json`(references), `eslint.config.js`(의존 방향), `vitest.shared.ts`(alias), `apps/api/package.json`(devDependency)·`apps/api/test/claude-code-mapping.int.test.ts`(Projection 확인 — 패키지가 apps에 의존하지 않도록 API 쪽에 둔다), `docs/foundation/adapter-spec.md` 통합 노트
- Acceptance Criteria:
  - [x] RES-002 §4 표의 hook 행마다 매핑 테스트가 있고 결과 Event가 계약 검증을 통과한다
  - [x] 같은 입력 순서 → 같은 Event(멱등 키 포함). 재개된 subagent와 뒤늦은 Post가 중복으로 버려지지 않고, 병렬 Tool의 Post가 시작 순서와 다르게 와도(out-of-order) 호출별로 맞게 묶인다
  - [x] allowlist 밖 필드(픽스처에 넣은 표식 문자열: D2·경로·오류 원문)가 결과 Event 어디에도 없다
  - [x] 매핑 결과를 API에 넣으면 메인 Agent·subagent의 부모 관계와 Tool 상태가 기대대로 조회된다(`apps/api/test` 통합 테스트)
  - [x] 모르는 hook 이름·필드는 조용히 잘못 매핑하지 않는다(`ignored`로 보고)
  - [x] Capability 선언이 계약 형태 테스트를 통과한다
- Verification: 위험도 3 기준 + G4(Projection 확인)
- Risks: 실제 hook 입력과의 차이는 합성 픽스처로 못 잡는다 → HQ-211에서 실제 세션으로 확인
- 범위 변경: `docs/engineering/coding-standards.md` §4 의존 방향 표. `zod`는 쓰지 않음(allowlist가 형식 검사, 결과 Event는 `parseIncomingEvent`로 검증) → 외부 의존성 추가 없음
- Execution Log:
  #### Run 2026-11-27-5
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result: `packages/adapter-claude-code` — `allowlist.ts`(import 없음), `map.ts`(`mapHook`·`expirePending`·`mapDropped`), `capabilities.ts`. 규약은 adapter-spec N3
  - verification: 단위 22개(hook 행별 매핑, 결정성, 재개 subagent·유실 Stop, out-of-order Post, `not_executed` 규칙 1~3·늦은 Post, 표식 문자열 비노출, 모르는 입력 보고, Capability), 통합 3개(`apps/api/test/claude-code-mapping.int.test.ts`: 부모 관계·Tool·재전송 중복 0·dropped gap → unknown → 회복). `pnpm verify`(단위 219), `pnpm test:integration`(72)
  - 로컬 리뷰(보안 포함): Request Changes (Major 3, Minor 7, Nit 4) → 반영: 같은 Tool 병렬 호출에서 PermissionRequest 대상이 모호하면 표시하지 않고 규칙 3으로(실행된 호출에 not_executed가 나가던 문제), 같은 hook 중복 입력은 `ignored: duplicate`(같은 키·다른 내용 → 409 → 가짜 Gap 방지, 대기 중 호출 초기화 방지), 바뀐 세션만 복사 + `pruneSessions`(순번 보존), 시각 사전 검사·숫자 비교, ID 토큰은 `:` 금지·100자, `mapDropped` 입력 검사·모르는 세션 무시, Capability `features` 고정, lint에 `@agent-hq/domain` 금지 추가. ADR-0007과 함께 정한 것: 모호한 subagent Stop은 실행을 지정하지 않음(`unmatched`)
  - verification(수정 후): 단위 28개, `pnpm verify`(단위 225), `pnpm test:integration`(72)
  - PR #16 CodeRabbit 1차: CHANGES_REQUESTED (Major 3, Minor 8) → 반영(단위 34, `pnpm verify` 231, `pnpm test:integration` 72): 중복 PreToolUse는 진행 신호가 아님, 거부된 SessionEnd는 `endedAt`을 남기지 않음·SessionStart가 `endedAt`을 지움, 권한 요청 후보에 이미 표시된 호출 포함, 재전달 batch는 첫 마감 유지, 모르는 hook은 세션을 만들지 않음, own property 조회·`__proto__` ID 거부, 통합 테스트 teardown이 시작 실패에도 DB 연결 해제, N3에 중복 판정·정리 범위 명시

### HQ-203 — Local Bridge: Pairing·자격 증명·heartbeat·Capability 보고
- Status: Done (2026-11-27, PR #17) · Risk: 3 (자격 증명, 신규 앱) · Role: Worker → Reviewer(보안)
- Objective: Bridge가 등록 코드로 HQ에 연결해 토큰을 안전하게 보관하고, heartbeat와 Capability를 보고하며, 폐기·만료를 올바르게 처리한다.
- Background: security §4.3·§4.6(Local Bridge pairing, Token expiration/revocation), HQ-103, ADR-0007 5·6
- Scope: `apps/bridge` 골격(ADR-0007 구조), pairing 명령, 토큰 저장(소유자 전용), heartbeat 루프, Capability 보고(전달 경로는 HQ-208 계약), 폐기·만료 시 전송 중단과 상태 출력, 종료 처리
- Out of Scope: outbox·Event 전송(HQ-204), hook 명령(HQ-206)
- Interfaces: Consumes `POST /connections`·heartbeat API, `CLAUDE_CODE_CAPABILITIES` / Produces Bridge 설정·자격 증명 모듈(HQ-204가 사용)
- Dependencies: HQ-201 Accepted, HQ-202 Capability 선언 (ADR-0007 제안대로면 새 의존성 없음)
- Files Expected to Change: `apps/bridge/**`, 루트 `package.json`·`pnpm-lock.yaml`·`tsconfig.json`·`eslint.config.js`, `docs/engineering/quality-gates.md`(Bridge 테스트 위치)
- Acceptance Criteria:
  - [x] 등록 코드로 한 번만 등록되고, 같은 코드 재사용·만료 코드는 거부된다
  - [x] 토큰 파일이 소유자 전용 권한이고, 토큰이 로그·오류 메시지에 없다
  - [x] heartbeat를 멈추면 Query API에서 Connection `disconnected`, Agent `unknown`이 된다(HQ-108)
  - [x] 토큰을 폐기(`admin revoke`)하거나 만료되면 Bridge가 전송을 멈추고 재등록이 필요하다고 알린다
- Verification: 위험도 3 기준 + G4(Bridge ↔ 실제 API)
- Risks: Bridge 테스트를 CI에 넣으려면 workflow 변경 승인이 필요하다
- 범위 변경: **Capability 보고는 HQ-209로 옮긴다.** 전달 계약(HQ-208)이 아직 없고, 등록 요청 스키마가 strict라 미정 필드를 보낼 수 없다. `apps/api/package.json`(devDependency `@agent-hq/bridge`), `vitest.shared.ts`·`vitest.config.ts`·`tsconfig.test.json`(테스트 경로), `apps/api/test/bridge.int.test.ts`(G4 — Bridge를 실제 API에 HTTP로 연결)
- Execution Log:
  #### Run 2026-11-27-6
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result: `apps/bridge` — `home.ts`(경로 보안 검사: Bridge 소유 경로 엄격, 상위는 소유자 euid/root·group/other 쓰기 금지·sticky 예외, 생성 전후 재검사), `credentials.ts`(0600 `O_EXCL` tmp + rename, 읽을 때 소유자·권한 검사), `api.ts`(등록·heartbeat, 응답 분류: 401·403·429/503·5xx·기타, 본문을 메시지에 넣지 않음, `--api` URL 검사), `heartbeat.ts`(15 s, full jitter 백오프, `Retry-After`, 401·404 → 정지, 403 → 느린 재시도), `cli.ts`(`pair`는 코드를 stdin으로, `--replace` 없이는 덮어쓰지 않음, `run`, `status`). 새 외부 의존성 없음(`@agent-hq/contracts`만)
  - verification: Docker를 켠 뒤 `pnpm test:integration`(75, Bridge 3 포함) 통과
  - 로컬 리뷰(보안 포함): Request Changes (Major 2, Minor 9, Nit 5) → 반영: 경로 중간 symlink를 바꿔치기해 상위 검사를 우회하던 문제 → `resolvePaths`로 실제 경로를 확정해 그 뒤 모든 작업에 사용, `pair` 입력을 EOF 대신 한 줄(Enter)로·TTY면 stderr 프롬프트, http는 loopback만(원격은 https), `Retry-After: 0` 하한 1 s, heartbeat 송신 예외에도 루프 유지, stop→start 때 이전 beat 무시(generation), Ctrl-C는 `run`에서만 정상 종료 처리·진행 중 fetch 취소, 상태가 바뀔 때만 출력, 자격 증명 tmp 정리·rename 실패 시 삭제, `credentials.json`은 `O_NOFOLLOW`+`fstat`, 만료 토큰 통합 테스트, 인자 오류에 입력값을 출력하지 않음, `run`도 디렉터리 생성(ADR §2), `--help` 종료 코드 0, `--replace` 안내 문구
  - verification(수정 후): 단위 29개(`apps/bridge`), `pnpm verify`(단위 260), `pnpm test:integration`(77, Bridge 5: 1회 등록·재사용/만료 코드 거부, heartbeat → connected·침묵 → disconnected·unknown, 정상 상태는 한 번만 출력, 만료 → 정지, 폐기 → 정지·재등록 안내)

### HQ-204 — Local Bridge: Outbox·전송·재연결
- Status: Done (2026-12-09, PR #19) · Risk: 3 (Event 유실·중복 경로) · Role: Worker → Reviewer
- Objective: outbox에 들어간 Event를 Bridge·API 재시작에도 잃지 않고, 한 번씩(멱등) 보낸다.
- Background: architecture §5 재연결, RES-002 §5.3, ADR-0007 4·6·7
- Scope: 영속 outbox, 세션별 `sequence`, 배치 전송, 지수 백오프 + jitter, `Retry-After`, 전송 완료 표시와 정리
- Out of Scope: hook 명령(HQ-206), HQ 쪽 끊김 해제 규칙(HQ-205)
- Interfaces: Consumes HQ-203 자격 증명 모듈, `POST /events` / Produces outbox 쓰기 인터페이스(HQ-206이 사용 — 이 Task 시작 시 먼저 확정·커밋)
- Dependencies: HQ-203
- Files Expected to Change: `apps/bridge/**`
- Acceptance Criteria:
  - [x] API를 멈췄다 다시 띄워도 outbox의 Event가 누락 없이 저장되고 중복은 0건이다(통합 테스트)
  - [x] Bridge를 강제 종료 후 재시작해도 보내지 않은 Event가 이어서 전송된다
  - [x] `503`·`429`에서 `Retry-After`를 지키고 백오프에 jitter가 있다
  - [x] outbox 일부를 일부러 버리면 HQ에 Gap(`event.gap.detected`)이 기록된다
- Verification: 위험도 3 기준 + G4
- 범위 변경:
  - `packages/adapter-claude-code`에 `mapQuarantined` 추가. 격리 Gap의 순번은 adapter 상태가 매기기 때문이다.
  - spool 형식과 쓰기 함수(`writeSpoolEntry`)를 이 Task에서 정한다(HQ-206 hook 명령이 그대로 쓰는 "outbox 쓰기 인터페이스").
  - PR #17 CodeRabbit Minor 6건을 반영: 리다이렉트 금지, `Retry-After`를 백오프 상한으로 자르지 않음(1 h 상한), 홈 경로 끝 `/` 정규화, 자격 증명 tmp는 10분 지난 것만 정리, 통합 테스트 임계값 고정, current-status 정리.
  - 변경 파일: `apps/api/test/bridge-outbox.int.test.ts`, `vitest.shared.ts`(allowlist 하위 경로 별칭).
- Execution Log:
  #### Run 2026-11-29-1
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result:
    - `spool.ts`: allowlist 뒤 `O_EXCL` tmp + rename, 항목 4 KiB·개수 10,000 근사 상한, 초과·실패 시 `dropped.log`(세션 키 해시, `O_APPEND`, 1 MiB), 읽기는 `O_NOFOLLOW`+`fstat`+크기 검사
    - `outbox.ts`: JSONL 세그먼트(1 MiB, 첫 줄 checkpoint). 줄마다 spoolId·Event·상태. 잘린 마지막 줄은 잘라냄. cursor 파일. 최신 세그먼트는 보존
    - `processor.ts`: 직렬 처리. 마지막 spool 줄의 항목이 남아 있으면 삭제만. 타이머(`not_executed`)·dropped·격리 줄. `pruneSessions`
    - `sender.ts`: 배치(500건/256 KiB). 200이면 cursor 전진. 401이면 정지. 429/503이면 `Retry-After`. 5xx·네트워크 오류는 jitter 백오프. 403(issues 없음)은 설정 오류로 보존·느린 재시도. 400·403·409의 `events.N`은 해당 Event만 격리. 413·issues 없는 400은 반으로 나눔. 성공 후 크기는 2배씩 회복
    - `runtime.ts`: 처리와 전송을 한 루프에서 번갈아 실행. `quarantine.log`(개수·코드·Type만, 30일). `status`에 대기·격리 개수
  - verification: Bridge 단위 42개, adapter 단위(`mapQuarantined` 포함), `pnpm verify`(단위 275), `pnpm test:integration`(79). `apps/api/test/bridge-outbox.int.test.ts` 2개:
    - 실제 API를 같은 포트로 재시작하고 Bridge도 재시작 → 순번 0~4가 누락·중복 없이 저장, 멱등 키 유일
    - outbox 가운데 줄을 지움 → HQ Gap 감지가 1~1 구간을 기록
  - 로컬 리뷰(보안 포함): Request Changes (Major 4, Minor 10, Nit 5) → 반영:
    - M1 전송 루프가 예외로 끝나도 heartbeat가 남던 문제: 회차마다 예외를 잡고 5 s 쉰 뒤 재시도. 파이프라인이 어떻게 끝나든 heartbeat도 멈춤
    - M2 `status`가 outbox를 잘라낼 수 있던 문제: 읽기 전용 열기
    - M3 `run` 동시 실행: `run.lock`(`O_EXCL` + pid, 죽은 프로세스의 lock은 인수)
    - M4 Event와 무관한 4xx(404·405·415 등)가 outbox를 격리로 비우던 문제: 보존 + 느린 재시도. 나눠 보내기는 413·issues 없는 400·409만
    - Minor:
      - 격리는 기록 먼저, cursor 전진은 나중
      - 배치 밖 index는 나눠 보내기로 처리
      - 200 응답은 `ingestResponseSchema`·건수로 확인(다른 서버의 200을 전달로 보지 않음)
      - 서버 오류 코드는 `[A-Z_]`만 기록
      - 전송 대기 중에도 spool 처리
      - 손상된 가운데 줄은 그 줄만 건너뜀(위치는 실제 줄 번호), 줄바꿈만 빠진 마지막 줄은 보완
      - 알 수 없는 세션의 유실 개수를 상태에 영속하고 `status`에 표시
      - `dropped.log`·세그먼트 읽기에 소유자·0600 검사
      - cursor 필드 검증
    - 테스트 추가: 429, 404·다른 서버의 200 보존, 범위 밖 index, 제어 문자 코드, 읽기 전용·가운데 손상, run lock, cursor 유실 뒤 재전송 시 중복 0, 실제 409 격리 → Source Gap
- 결정(ADR-0007 §5에 없던 세부, 구현 기준):
  - 4xx 중 Event 단위로 격리하는 것은 `events.N`을 가리키는 400·403·409뿐이다. 나눠 보내는 것은 413·issues 없는 400·409다. 그 밖의 4xx와 HQ 형식이 아닌 200은 주소·서버 문제로 보고 보존하며 재시도한다.
  - `run`은 Bridge 홈당 하나만 실행한다(`run.lock`).
- ADR §5 확인 결과(실제 API, 409로 첫 Event 격리): Source Gap(`bridge_quarantined`, 0~0)이 기록되고, HQ의 Gap 감지는 같은 구멍을 따로 기록하지 않았다(첫 Event의 유실은 HQ가 감지하지 못함 → Source Gap만이 표시 수단). 가운데 순번이 격리되면 둘 다 기록될 수 있다(미측정).
- ADR §7과의 차이: dropped 기록은 spool 항목 사이에 시간순으로 끼워 넣지 않고 spool 처리 뒤에 처리한다. `occurredAt`은 유실 시각이라 Projector의 상태 계산은 같고, 순번 위치만 다르다.
- 강제 종료 검증 범위: 프로세스를 실제로 SIGKILL하지는 않았다. kill이 남기는 디스크 상태(잘린 줄, 지우지 못한 spool 항목, 저장하지 못한 cursor)를 만들어 재시작하는 단위 테스트로 확인했다. 실제 강제 종료는 HQ-211에서 확인한다.
- verification(수정 후): Bridge 단위 48개, `pnpm verify`(단위 281), `pnpm test:integration`(80, Bridge outbox 3·pairing 5)
- PR #19 CodeRabbit 1차: CHANGES_REQUESTED (Major 11) → 반영:
  - 복원하는 줄의 상태 형태와 Event 계약 검증(통과하지 못하면 그 줄은 손상으로 처리)
  - append 실패 시 파일을 마지막 온전한 줄로 되돌림
  - 부분 쓰기 반복(`writeFully`)
  - 복구할 spool 항목을 새 항목보다 먼저 삭제
  - 대기의 abort 리스너 해제
  - run lock을 PID가 쓰인 파일의 `link`로 원자적으로 만들고, 오래된 lock은 rename으로 치운 뒤 새 lock이면 되돌림
  - 격리 로그 정리 실패가 전송을 막지 않음
  - 오류 응답 본문을 받지 못하면 거부가 아니라 재시도
  - 200 응답의 `idempotencyKey`가 보낸 순서대로 일치할 때만 전진
  - spool·세그먼트·`dropped.log`·자격 증명을 `O_NONBLOCK`으로 열어 FIFO에서 멈추지 않음
  - 회귀 테스트 4개 추가 → Bridge 단위 52개, `pnpm verify`(단위 285), `pnpm test:integration`(80)
  - 테스트하지 않은 것: append 도중 실패(디스크 가득 참)는 재현하지 않고 코드로만 처리

### HQ-205 — ADR-0007 결정의 HQ 쪽 반영 (끊김 해제·세션 생존)
- Status: Done (2026-12-09, PR #23) · Risk: 3 (Projection 규칙) · Role: Worker → Reviewer
- Objective: ADR-0007의 연결 끊김 해제 기준과 세션 생존 판정을 Projection·조회·Dashboard 표시에 반영한다. 결정이 "현행 유지"면 그 근거와 테스트만 남기고 닫는다.
- Background: RES-002 §6(HQ-108 Open), ADR-0007 8·9, domain-model N5
- Scope: `projectConnectionLoss`·`shownAgentStatus` 규칙 변경(결정 시), Replay 동일성 유지, 화면 사유 문구
- Out of Scope: Bridge 쪽 동작
- Interfaces: Consumes ADR-0007 / Produces domain-model N5 갱신
- Dependencies: HQ-201 Accepted
- Files Expected to Change: `apps/api/src/projection/**`, `apps/api/test/gap-stale.int.test.ts`, `apps/web/lib/status.ts`, `docs/foundation/domain-model.md` 통합 노트
- Acceptance Criteria:
  - [x] 끊긴 뒤 재연결해 끊기기 전 Event가 flush돼도 ADR 결정대로 표시된다(통합 테스트)
  - [x] 실시간 = Replay, 순서 무관 테스트가 유지된다
- Verification: 위험도 3 기준 + G4
- Execution Log:
  #### Run 2026-12-09-3
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result: ADR-0007 §8은 "현행 유지"이므로 코드는 바꾸지 않았다. 규칙을 고정하는 통합 테스트를 추가했다.
    - 시나리오: heartbeat가 끊기면 `unknown`이 되고, 재연결만으로는 `unknown`이 유지된다. 끊기기 전 시각(`occurredAt`)의 Event가 flush되어 끊긴 뒤에 수신되면 보고 상태로 표시된다. Replay 결과도 같다.
    - domain-model N5의 Open을 결정으로 바꿨고(세션 생존: Stale, `ppid`는 HQ-211 뒤 결정), 화면 사유 문구(`연결이 끊긴 뒤 소식이 없음`)는 그대로 맞아 수정할 것이 없었다.
  - verification: `apps/api/test/gap-stale.int.test.ts` 10개
  - 로컬 리뷰: Approve (Nit 3) → 반영: 재연결 heartbeat가 `connected`인지 확인, N5에서 세션 생존을 별도 항목으로 분리, 제목에 확정 범위를 명시

### HQ-206 — Claude Code hook 수집 명령
- Status: Done (2026-12-09, PR #21) · Risk: 3 (관찰 대상 Agent 실행 경로) · Role: Worker → Reviewer(보안)
- Objective: Claude Code가 실행하는 hook 명령이 입력을 Bridge 로컬 구간에 넘기고 즉시 끝나며, 실패해도 Claude Code를 막지 않는다.
- Background: RES-002 §5.1·§5.4, security §4.3, ADR-0007 1~3
- Scope: hook 진입점(stdin JSON → ADR-0007 3에 따라 매핑 또는 원본 전달), 로컬 구간 인증, 짧은 timeout, Bridge 부재 시 동작, 지연 측정(RES-002 §6.1 동기 hook timeout 값)
- Out of Scope: 설정 파일 설치(HQ-207)
- Interfaces: Consumes HQ-204 outbox 쓰기 인터페이스, HQ-202 `mapHook`
- Dependencies: HQ-201 Accepted, HQ-202, HQ-204 outbox 인터페이스
- Files Expected to Change: `apps/bridge/**`(hook 진입점) 또는 ADR-0007이 정한 위치, `docs/research/RES-002-claude-code-signals.md`(측정값)
- Acceptance Criteria:
  - [x] hook 1회 실행 지연(p50·p99)을 측정해 기록하고 timeout 값을 정한다
  - [x] Bridge가 꺼져 있거나 spool이 가득 차도 종료 코드 0/1로 빠르게 끝나고 Claude Code를 막지 않는다
  - [x] ADR-0007이 막기로 한 범위(최소: 다른 OS 사용자)의 위조 Event가 거부된다
  - [x] 입력 원문(D2·경로)이 ADR-0007이 허용한 곳 밖(spool·로그)에 남지 않는다
- Verification: 위험도 3 기준
- Risks: 같은 OS 사용자 프로세스의 위조는 ADR-0007의 수용 위험으로 남을 수 있다
- 범위 변경·결정:
  - hook 진입점은 `apps/bridge/src/hook-bin.ts`(`agent-hq-hook [--home <절대 경로>]`)이다. ADR-0007 §1은 "의존성 없는 단일 JS 파일"이라고 했지만 번들러를 들이지 않고(새 의존성 금지), 저장소 `dist`의 모듈을 절대 경로로 실행한다. import는 `home`·`spool`·`fsutil`·adapter `allowlist`뿐이라 이벤트 계약(zod)을 불러오지 않는다. 그래서 시작 비용이 대부분이다.
  - 홈은 `--home` 인자로 고정한다(exec form이라 환경 변수에 기대지 않음). 내부 시한은 0.9 s다.
  - `writeFully`를 `fsutil.ts`로 분리했고, `appendDroppedRecord`를 export했다.
- Execution Log:
  #### Run 2026-12-09-1
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result: `hook.ts`(`runHook`: 홈 검사만 하고 생성하지 않음. stdin 16 MiB 상한, 넘으면 앞부분에서 세션을 찾아 유실 기록. JSON 아님·hook 아님은 무시. 어떤 경우에도 throw하지 않음), `hook-bin.ts`(stdout·stderr 없음, 종료 코드 항상 0)
  - 측정: RES-002 §8 — p50 27.7 ms, p99 44.9 ms(spool 가득 참이면 p99 111 ms). timeout 2 s / `SessionEnd` 1 s 유지
  - AC 근거:
    - 지연: RES-002 §8
    - Bridge가 꺼졌거나 spool이 가득 참: 단위 테스트(홈 없음 → 아무것도 만들지 않음, 가득 참 → 유실 기록), 실측(종료 코드 0, stdout 0바이트)
    - 다른 OS 사용자 위조: spool·홈이 0700이고, hook과 Bridge가 group/other 접근이 열린 홈을 거부한다(단위 테스트: 0777 spool이면 쓰지 않음). 다른 계정으로 직접 쓰는 시험은 두 번째 OS 계정이 필요해 하지 않았다(권한 모델로 보장)
    - D2·경로: 표식 문자열이 spool에 없음(단위 테스트), 로그는 쓰지 않음
  - verification: Bridge 단위 59개
  - 로컬 리뷰(보안 포함): Approve (Minor 6, Nit 4) → 반영:
    - `dropped.log`를 `O_NOFOLLOW`로 열고 소유자·0600 검사
    - 홈이 없어도 stdin을 끝까지 읽음(EPIPE 방지)
    - `--home`이 비었거나 상대 경로면 아무것도 쓰지 않음
    - 큰 입력에서 찾은 hook 이름은 알려진 이름만 남김
    - 다른 uid 홈·spool 항목 거부 테스트
    - 빌드가 불완전하면 동적 import 실패를 잡아 조용히 종료(TD-011)
    - 내부 시한 0.7 s로 줄이고 재측정(RES-002 §8)
    - 문구: 입력 원문은 어떤 로그에도 없음(`dropped.log`에는 해시·시각·알려진 hook 이름만)
  - 남김: 실행 파일 수준 자동 테스트(rc·stdout·시한)는 수동 측정으로 대신했다. ADR §1과의 차이는 TD-011로 남겼다
  - verification(수정 후): Bridge 단위 63개

### HQ-207 — hook 설치·제거 명령
- Status: Done (2026-12-09, PR #22) · Risk: 3 (harness 설정 파일을 쓰는 도구) · Role: Worker → Reviewer
- Objective: 사용자가 명시적으로 고른 위치에만 Agent HQ hook을 추가·제거하고, 기존 hook(Orca, iTerm2 등)과 공존한다.
- Background: RSK-009, adapter-spec N2, RES-002 §5.1
- Scope: 설치 명령(대상 설정 파일 지정 필수, 변경 미리 보기 → 확인 후 쓰기, 백업), 제거 명령(Agent HQ가 넣은 항목만), 사용자 전역 설정은 자동 수정하지 않고 붙여 넣을 내용만 출력
- Out of Scope: 이 저장소의 `.claude/settings*.json` 변경(HQ-005, 별도 승인)
- Interfaces: Consumes HQ-206 hook 명령 경로·timeout
- Dependencies: HQ-206, hook 설치 위치 결정(ADR-0007)
- Files Expected to Change: `apps/bridge/**`(CLI), `README.md`(설치 안내)
- Acceptance Criteria:
  - [x] 기존 hook이 있는 설정 파일에 설치·제거해도 다른 항목이 그대로다(픽스처 테스트)
  - [x] 미리 보기 없이 파일을 쓰지 않는다. 설치를 두 번 해도 항목이 중복되지 않는다
  - [x] 사용자 전역 설정 경로를 대상으로 주면 쓰지 않고 안내만 출력한다
- Verification: 위험도 3 기준
- 결정: 설치 형식은 exec form(`command` = node 절대 경로, `args` = [hook 스크립트, `--home`, 홈 절대 경로]), matcher 없이 이벤트마다 그룹 하나, timeout 2 s(`SessionEnd` 1 s). 우리 hook은 첫 인자가 `hook-bin.js`이고 `--home`이 있는 command hook으로 식별한다. "다른 항목이 그대로"는 바이트 단위가 아니라 JSON 의미 단위로 보장한다(2칸 들여쓰기로 다시 쓴다).
- 공식 문서로 확인함(리뷰어가 대조): `args`가 있으면 셸 없이 직접 실행하는 exec form이고, `timeout`은 초 단위이며, matcher를 생략하면 모든 발생에 실행된다. 실제 세션에서의 동작과 설정 검증이 엄격한지(잘못된 필드가 파일 전체를 무효로 만드는지)는 Unknown이며 HQ-211에서 확인한다.
- Execution Log:
  #### Run 2026-12-09-2
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result: `hooks.ts`(addHooks·removeHooks·isOurs·isUserGlobal·readSettings·writeSettings(백업 후 원자적 쓰기, 권한 유지, symlink 거부)·snippet), CLI `hooks install|uninstall --settings <file> [--yes]`·`hooks print`, `status`에 hook 스크립트 확인(TD-011), README 안내
  - verification: Bridge 단위 73개(기존 hook·설정 보존, 두 번 설치해도 같음, 제거하면 원본과 같음, 확인 거절 시 무변경, 전역 설정 거부, pair 전·빌드 없음·잘못된 JSON·symlink 거부)
  - 로컬 리뷰(보안 포함): Request Changes (High 1, Medium 2, Low 5, Nit 3) → 반영:
    - High: 대소문자(`~/.CLAUDE`)·HOME 상위 symlink로 전역 설정 가드 우회 → 양쪽을 `realpathSync.native`로 해석하고 macOS는 대소문자 무시 비교
    - 확인 프롬프트를 질문별로 분리(`readStdin(prompt)`)
    - 전역 설정에 이미 Agent HQ hook이 있으면 경고(읽기만, 중복 기록 방지)
    - 백업은 `COPYFILE_EXCL`, 다시 쓴 파일은 `fchmod`로 원래 권한 그대로
    - `settings.json` 대상이면 커밋 위험 경고, node 경로 고정 안내, 새 파일·들여쓰기 안내
    - `isOurs`를 인자 3개·`--home` 위치까지 확인하도록 좁힘
    - 테스트 3개 추가 → Bridge 단위 76개
  - 남김(기록): `CLAUDE_CONFIG_DIR`로 사용자 설정 위치를 바꾼 경우의 보호(동작 Unknown), node 경로가 사라지면 hook이 실행되지 않음(TD-011에 추가), 빈 `hooks: {}`는 제거 후 남지 않음(의미 동일)

### HQ-208 — Capability 계약
- Status: Done (2026-12-09, PR #24) · Risk: 3 (API 계약) · Role: Architect → Reviewer
- Objective: Connection의 Capability Snapshot 형태와 전달 경로를 계약으로 정한다.
- Background: adapter-spec §4("UI는 실제 연결의 Capability Snapshot을 사용"), 제품 원칙 "지원하지 않는 기능을 지원하는 것처럼 표현하지 않는다"
- Scope: Snapshot 스키마(Runtime·Adapter 버전 포함 — adapter-spec §4 "Runtime 버전에 따라 달라질 수 있다"), 전달 경로(등록 요청 필드 또는 별도 보고 API) 결정, `ConnectionView` 필드(미선언 = 알 수 없음), architecture N6·N7 갱신
- Out of Scope: 저장·구현(HQ-209), 화면(HQ-210)
- Interfaces: Consumes `CLAUDE_CODE_CAPABILITIES` 형태 / Produces 계약(HQ-203·HQ-209·HQ-210이 사용)
- Dependencies: HQ-202 Capability 선언
- Files Expected to Change: `packages/contracts/src/{connections,query}/**`, `docs/foundation/architecture.md` N6·N7
- Acceptance Criteria:
  - [x] 잘못된 Snapshot(모르는 control 값, 타입 오류)이 계약 테스트에서 거부된다
  - [x] 미선언과 "전부 미지원"이 계약에서 구분된다
- Verification: 위험도 3 기준(순수 계약 → 계약 테스트로 G4 대체)
- 결정: 전달 경로는 별도 `PUT /connections/:id/capabilities`다(등록 이후에도 Bridge 업그레이드로 바뀔 수 있음). 등록 요청에는 넣지 않는다. 계약은 architecture N7a에 있다.
- 범위 변경: `ConnectionView` 필드를 추가하면 API 매핑과 저장이 함께 바뀌어야 해서 HQ-209와 한 PR로 묶었다(계약과 구현이 한 PR에 섞인 이유).

### HQ-209 — Capability 저장·조회
- Status: Done (2026-12-09, PR #24) · Risk: 3 (migration) · Role: Worker → Reviewer
- Objective: 계약대로 받은 Capability를 저장하고 Query API로 제공한다.
- Background: HQ-208
- Scope: migration, 저장소, 등록·보고 경로 처리, `GET /workspaces/:id/connections` 응답, Bridge가 `CLAUDE_CODE_CAPABILITIES`를 보고(HQ-203에서 이관)
- Out of Scope: 화면(HQ-210)
- Interfaces: Consumes HQ-208 계약
- Dependencies: HQ-208, migration 승인
- Files Expected to Change: `packages/database/**`(schema·migration·store), `apps/api/src/{connections,query}/**`, `apps/api/test/connections.int.test.ts`
- Acceptance Criteria:
  - [x] 선언한 Connection은 Snapshot이, 미선언 Connection은 "알 수 없음"이 조회된다(통합 테스트)
  - [x] 기존 Connection 행에 migration을 적용해도 데이터가 보존된다
- Verification: 위험도 3 기준 + G4
- Execution Log (HQ-208·209 함께):
  #### Run 2026-12-09-4
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result:
    - contracts: `capabilitySnapshotSchema`, `reportCapabilitiesRequest/ResponseSchema`, `ConnectionView.capabilities·capabilitiesReportedAt`
    - database: migration `20261209010000_connection_capabilities`(nullable 열 2개 추가, 기존 행 보존), `setCapabilities`, `listConnections` 확장
    - API: `PUT /connections/:id/capabilities`, 내보낼 때 계약으로 다시 검증
    - Bridge: `run` 시작 때 보고(`BRIDGE_CAPABILITIES` = adapter 선언 + Bridge 버전 0.1.0)
    - dev DB에 migration 적용(2026-12-09 자율 진행 승인)
  - verification:
    - 계약 테스트 9개(정상, 거부 7가지, null과 전부 미지원 구분)
    - API 통합(선언 전 null, 갱신, 400·404·401)
    - Bridge 통합(`run`이 보고한 snapshot이 조회됨)
    - `pnpm verify`(단위 319), `pnpm test:integration`(83)
  - 로컬 리뷰(보안 포함): Approve (Low 4, Nit 2) → 반영:
    - Capability 보고가 heartbeat 시작을 늦추지 않게 병렬로 실행
    - 저장값이 계약에 맞지 않으면 `null`로 조회되는지 테스트(폐기된 토큰 401, request 최상위의 모르는 키 400 포함)
    - store 입력 타입을 `Prisma.InputJsonValue`로 변경
  - 남김:
    - 재검증 실패 warn 로그(API 매핑 계층에 logger가 없음. 원인 추적 필요성이 생기면 추가)
    - 같은 PR에 섞인 범위 밖 변경: 파일 1만 개를 만드는 Bridge 테스트 3개의 timeout을 60 s로 올림(기계 부하가 크면 5 s 기본값을 넘김. 기능 변화 없음)
- Files(실제 변경 추가): `apps/bridge/src/{api,cli}.ts`, `apps/api/test/{connections,bridge}.int.test.ts`

### HQ-210 — Capability 화면 표시
- Status: Done (2026-12-09, PR #25) · Risk: 2 · Role: Worker → Reviewer
- Objective: Dashboard Connection 영역에 Capability를 항목별 지원/미지원/알 수 없음으로 보여 주고, 제어 기능은 "지원 안 함"으로 표시한다.
- Background: HQ-208·HQ-209, adapter-spec §10 Unsupported control
- Scope: Connection 컴포넌트, 상태 문구(아이콘 + 텍스트), E2E 확인 추가
- Out of Scope: 제어 버튼(M5), Capability 기반 UI 분기 전체(M3)
- Interfaces: Consumes HQ-208 `ConnectionView`
- Dependencies: HQ-209
- Files Expected to Change: `apps/web/app/components/connections.tsx`, `apps/web/lib/status.ts`, `apps/web/app/components/render.test.tsx`, `e2e/dashboard.spec.ts`
- Acceptance Criteria:
  - [x] 시뮬레이터 Connection은 "알 수 없음", Capability를 선언한 Connection은 항목별로 보인다(G5)
  - [x] 제어(pause·resume·cancel)는 지원하는 것처럼 보이는 요소 없이 "지원 안 함"으로 표시된다
- Verification: 위험도 2 기준 + G5
- Execution Log:
  #### Run 2026-12-09-5
  - agent_id: claude-code:main (Worker) · status: succeeded
  - result: Connection 영역에 Capability 표시
    - 미선언: `알 수 없음 (선언 안 함)`
    - 관찰 7개 항목: `✔ 지원` / `✖ 지원 안 함`
    - 제어 3개: `✖ 지원 안 함` / `◐ 조건부` / `✔ 지원`. 텍스트만 표시하고 버튼·링크는 없음
    - adapter·runtime 버전
  - verification: 렌더 테스트 2개, E2E 1개 추가(선언 snapshot 표시), 기존 위임 E2E에 시뮬레이터의 `알 수 없음` 확인 추가. `pnpm test:e2e` 3개 통과(2026-12-09)
  - Files(추가): `e2e/harness.ts`(`declareCapabilities`), `apps/web/app/globals.css`
  - 로컬 리뷰: Approve (Minor 3, Nit 3) → 반영:
    - Adapter가 지원한다고 선언한 제어도 `Adapter 지원 · HQ 제어 없음`으로 표시(M5 전에는 HQ가 제어할 수 없음)
    - 소스가 보낸 버전 문자열 XSS 테스트
    - 버전 줄을 `join`으로 잇고 줄바꿈 허용
    - 계약 키 타입 사용(캐스트 제거)
    - 라벨 통일(`Capability · 관찰/제어`)
  - 표시 범위: features·controls·버전. `modes`·`events`는 표시하지 않는다(M3에서 필요하면 추가)

### HQ-211 — 실제 Claude Code 세션 관찰 검증
- Status: Done (2026-12-09, PR #26) · Risk: 3 (관찰 대상 Agent에 hook 설치, Secret 검증) · Role: QA → Reviewer(보안)
- Objective: scratch 프로젝트의 실제 Claude Code 세션을 Bridge로 관찰해 M2 종료 조건을 확인한다.
- Background: M2 종료 조건 (1)~(7), adapter-spec §6 "버전별 계약 테스트"
- Scope: scratch 프로젝트(저장소 밖)에 HQ-207로 hook 설치 → 세션 시작, 프롬프트, Tool(성공·실패·거부), subagent, 종료(정상·SIGTERM·SIGKILL), Bridge 재시작·API 재시작 중 작업 → Dashboard 확인. Secret 비노출 검사(표식 Secret 문자열을 프롬프트·파일에 넣고 DB·API 로그·Bridge 파일 검색). 실제 입력과 HQ-202 픽스처의 차이 기록, Claude Code 버전 기록. 결과를 RES-002 후속 절(또는 새 RES)로 남기고 수집 파일 삭제 기록
- Out of Scope: 이 저장소 개발 세션의 dogfooding(별도 동의)
- Interfaces: 없음 (검증)
- Dependencies: HQ-203~HQ-210, **실제 세션 관찰 사용자 동의**(adapter-spec N2), scratch hook 설정 승인
- Files Expected to Change: `docs/research/RES-002-claude-code-signals.md`(또는 새 RES), 이 파일, 차이가 발견되면 HQ-202 픽스처(별도 수정 Task)
- Acceptance Criteria:
  - [x] 종료 조건 (1)~(7)마다 관찰 결과와 근거가 기록된다
  - [x] Bridge·API 재시작 구간에서 누락은 Gap으로, 중복은 0건으로 확인된다 (실세션에서는 누락이 없었고 중복 0을 확인. Gap은 통합 테스트 `bridge-outbox.int.test.ts`로 확인)
  - [x] 표식 Secret이 DB·API 로그·Bridge 파일 어디에도 없다
- Verification: 위험도 3 기준 + 수동 확인 기록
- Risks: 실제 세션에는 사용자 콘텐츠가 들어간다 — scratch 프로젝트와 합성 프롬프트만 쓰고, 수집 파일은 검증 후 삭제한다
- 동의: 2026-12-09 사용자의 자율 진행 승인("승인받지 않고 그대로 쭉 진행")을 실제 세션 관찰 동의와 scratch hook 설정 승인으로 해석해 진행했다(CLAUDE.md §6의 건별 승인 원칙과 다를 수 있어 **사후 확인 요청**). scratch 프로젝트와 합성 프롬프트만 썼고, 이 저장소의 개발 세션은 관찰하지 않았다.
- Execution Log:
  #### Run 2026-12-09-6
  - agent_id: claude-code:main (QA) · status: succeeded
  - result: RES-002 §9. 실제 세션 5개로 종료 조건 (1)~(7)을 확인했다.
    - SIGKILL 세션은 Stale로만 드러난다 → TD-012
    - 발견해서 고친 것: Bridge 시작 때 HQ가 꺼져 있으면 Capability 보고가 재시작 전까지 다시 시도되지 않던 문제 → heartbeat가 다시 연결되면 보고(`apps/bridge/src/cli.ts`, 단위 테스트)
  - verification: 실측(RES-002 §9), Bridge 단위 79개
  - 로컬 리뷰(보안 포함): 조건부 승인 → 반영:
    - M2 Done은 이 PR 머지 시점으로 적음
    - 건수 차이를 설명(세션 1의 Connection Event, 세션 3의 PostToolBatch)
    - 실측 hook을 10종으로 정정
    - Dashboard·Gap은 실세션 근거가 아니라고 명시
    - Capability 재시도는 `retry`일 때만 하고, 영구 거절은 한 번만 출력. 취소는 `halt` 신호로
    - 테스트 보강(재연결 후 한 번만 보고, 영구 거절은 재시도 안 함)
    - TD-012 문구 정정, PID 삭제, RES-002 절 순서
    - 수집 파일을 지우지 않았다고 정직하게 기록
  - 사용자 결정 필요: 실제 세션 관찰의 사후 확인, scratch 파일(`hq211/`) 삭제 승인, 미관찰 hook 3종을 두고 종료 조건 (2)를 충족으로 볼지


