# RES-002 — Claude Code 신호 조사 (HQ-110)

> 목적: Claude Code hook이 실제로 주는 신호를 확인하고, Event 계약(HQ-101)과 M2 Claude Code Adapter 설계의 입력을 만든다.
> 상태: **Concluded** — 1단계(공식 문서)와 2단계(scratch hook 실험, 2026-11-25 사용자 승인) 완료
> 작성: 2026-11-25, Claude Code (HQ-110). 설치 버전: Claude Code **2.1.331**
> 데이터 처리: [data-governance N4](../engineering/data-governance.md#n4-개발-과정의-데이터-즉시-적용) — 실제 세션 데이터는 저장소 밖에만 두고, 원문을 문서에 붙이지 않는다.

## 1. 근거 수준 표시
- **[문서]**: 공식 hook 레퍼런스(`https://code.claude.com/docs/en/hooks`, 2026-11-25 조회, 페이지에 버전·날짜 표시 없음)에 적힌 내용.
- **[실험]**: scratch 프로젝트에서 직접 관찰한 내용 (2단계).
- **[미확인]**: 문서에 없고 아직 관찰하지 않은 내용. 추정해서 채우지 않는다 (adapter-spec §6).

## 2. 공식 문서에서 확인한 사실

### 2.1 설정과 실행 [문서]
- 설정 위치: `~/.claude/settings.json`(사용자), `.claude/settings.json`(프로젝트), `.claude/settings.local.json`(로컬), 관리 정책, plugin `hooks/hooks.json`, skill·subagent frontmatter.
- **여러 위치의 hook은 서로 대체하지 않고 합쳐진다.** 프로젝트 hook은 사용자 전역 hook(Orca, iTerm2)과 **함께** 실행된다. 같은 이벤트에 맞는 hook은 병렬로 실행된다 → 전역 설정을 건드리지 않고 공존할 수 있다(RSK-009 완화).
- 핸들러 유형: `command`, `http`, `mcp_tool`, `prompt`, `agent`. 기본 timeout은 command·http 600초, `SessionEnd`는 전체 1.5초 예산(설정으로 최대 60초).
- `async: true`인 command hook은 백그라운드로 실행되고 차단할 수 없다. 종료 코드 2 외의 실패(시작 실패, 0·2 외 종료 코드, 잘못된 JSON, HTTP 오류)는 기본적으로 **차단하지 않는** 오류다 → 관찰 hook이 Agent를 막지 않는다는 원칙(NFR-008)을 설정만으로 지킬 수 있다. 단, `onFailure: "block"`은 쓰지 않는다.
- hook이 백그라운드 프로세스를 띄우면 stdout·stderr를 반드시 리디렉션해야 한다(안 그러면 도구 호출이 막힘).
- 보안: command hook은 사용자 권한 전체로 실행된다. `-p`/SDK 실행은 작업 폴더를 신뢰된 것으로 간주한다.

### 2.2 모든 hook 입력에 공통인 필드 [문서]
`session_id`, `prompt_id`(첫 입력 전에는 없음), `transcript_path`, `cwd`, `permission_mode`, `hook_event_name`, `agent_id`·`agent_type`(subagent 안에서 실행될 때, 또는 `--agent` 세션), 도구 문맥 이벤트의 `effort`.
- **타임스탬프·sequence 번호·주기적 heartbeat는 문서에 없다.** 시간 관련 필드는 도구 이벤트의 `duration_ms`와 재개 시 `SessionStart`의 `seconds_since_last_response`뿐이다.

### 2.3 이벤트별 신호 [문서]
| hook | 언제 | 쓸 만한 입력 | 차단 가능 |
|---|---|---|---|
| `SessionStart` | 새 세션·재개(`source`: startup/resume/clear/compact/fork) | `source`, `model`, `agent_type` | 아니오 |
| `SessionEnd` | 세션 종료(`reason`: clear/resume/logout/prompt_input_exit/other) | `reason` | 아니오, 1.5초 예산 |
| `UserPromptSubmit` | 프롬프트 제출(예약 작업·백그라운드 subagent 보고 포함) | `prompt`(D2) | 예 |
| `PreToolUse` | 도구 실행 직전(권한 확인 전) | `tool_name`, `tool_input`(D2), `tool_use_id`, `mcp_server.name` | 예 |
| `PostToolUse` | 도구 성공 후 | `tool_use_id`, `tool_response`(D2), `duration_ms` | 아니오(exit 2 무효) |
| `PostToolUseFailure` | 시작된 도구가 실패 | `tool_use_id`, `error`(D2/D3 가능), `is_interrupt`, `duration_ms` | 아니오 |
| `PostToolBatch` | 병렬 도구 묶음이 모두 끝난 뒤 | `tool_calls[]` | 예 |
| `PermissionRequest` | 권한 프롬프트 직전 | `tool_name`, `tool_input` (**`tool_use_id` 없음**) | 결정 가능 |
| `PermissionDenied` | auto 모드 분류기가 거부 | `tool_use_id`, `reason` | — |
| `Notification` | 알림(`permission_prompt`, `idle_prompt`, `agent_needs_input`, `agent_completed` 등) | `notification_type`, `message` | 아니오 |
| `Stop` | 메인 Agent가 응답을 마침(사용자 중단 시 미발생) | `last_assistant_message`(D2) | 예 |
| `StopFailure` | API 오류로 턴 종료(`rate_limit`, `authentication_failed`, `server_error` 등) | `error`, `error_details` | 아니오 |
| `SubagentStart` | subagent 시작·재개 | `agent_id`, `agent_type` | 아니오 |
| `SubagentStop` | subagent 종료 | `agent_id`, `agent_type`, `last_assistant_message`(D2) | 예 |
| `PreCompact`/`PostCompact` | 컨텍스트 압축 전후 | `trigger` | 전만 |
| 기타 | `TeammateIdle`, `TaskCreated`, `TaskCompleted`, `Elicitation*`, `PreModelSwitch` 등 | — | — |

## 3. 실험 결과 [실험]
scratch 프로젝트(저장소 밖)의 `.claude/settings.local.json`에만 `async` 기록 hook을 두고 `claude -p`(2.1.331)로 세션 6개를 실행했다. 사용자 전역 hook은 수정하지 않았다(함께 실행됨). 기록은 필드 이름·타입·길이와 식별자·열거형 값뿐이다.

| # | 작업 | 관찰 |
|---|---|---|
| 1 | `ls`, 파일 2개 읽기(병렬 요청), 없는 파일 읽기, 허용되지 않은 `touch` | 18건. `PreToolUse`→`PostToolUse`(`duration_ms`)→`PostToolBatch`. 없는 파일은 `PostToolUseFailure`(`is_interrupt: false`, `error` 문자열). 허용되지 않은 명령은 `PreToolUse`→`PermissionRequest`(**`tool_use_id` 없음**) 뒤 Post 이벤트가 **없고**, `PostToolBatch.tool_calls`에만 그 `tool_use_id`가 있다 |
| 2 | subagent 1개(general-purpose)가 파일 2개 읽기 | 16건. `SubagentStart`/`SubagentStop`에 `agent_id`·`agent_type`. subagent 안의 도구 hook에도 같은 `agent_id`·`agent_type`. **메인 세션 hook에는 `agent_id`가 없다.** `SubagentStart`에는 부모 Agent나 그 subagent를 만든 `Agent` 도구의 `tool_use_id`가 없다(메인의 `Agent` 도구 `PreToolUse` 직후에 발생). subagent의 병렬 도구는 완료 순서대로 Post가 도착했다(Read가 먼저 시작한 Bash보다 먼저) |
| 3~5 | `sleep` 명령 실행 시도 | 실행 전에 거부되어 `PreToolUse`·`PermissionRequest` 없이 **`PostToolBatch`에만** 호출이 나타났다(Claude Code가 단독 `sleep`을 막는 것으로 보임). 세션은 스스로 끝남 |
| 6 | 도구(`python3 wait.py`, 45초) 실행 중 SIGTERM | `SessionStart`→`UserPromptSubmit`→`PreToolUse` 뒤 **`SessionEnd`(`reason: other`)만** 왔다. 실행 중이던 도구의 Post 이벤트와 `Stop`은 없다 |

- 모든 `-p` 세션의 `SessionEnd.reason`은 `other`였다. `SessionStart.source`는 `startup`. `SessionStart`에 `model` 필드는 없었다.
- 관찰하지 못한 hook: `Notification`, `StopFailure`, `PermissionDenied`, `PreCompact`/`PostCompact`, `TaskCreated`/`TaskCompleted`, `TeammateIdle`(대화형 세션·특정 조건에서 발생). SIGKILL 때 `SessionEnd`가 없을 것은 당연하지만 확인하지 않았다.
- **세션당 Event량**: 작은 작업 기준 4~18건. 도구 호출 하나당 대략 Pre + Post + (Batch 공유) ≈ 2~3건, 세션 고정 4건(Start, Prompt, Stop, End), subagent당 2건 + 그 안의 도구.
- 정리: 기록 파일, scratch 프로젝트, 기록 스크립트를 실험 직후 삭제했다(§7).

## 4. adapter-spec §6 초기 범위 ↔ hook 매핑

| 초기 범위 | hook | Agent HQ Event | 근거 |
|---|---|---|---|
| Session 연결 | `SessionStart` | `agent.connected` — 메인 Agent. `externalSessionId = session_id`, 메인 Agent의 외부 ID는 `session_id`에서 만든다(메인에는 `agent_id`가 없음) | [문서]+[실험] |
| Session 종료 | `SessionEnd` | `agent.disconnected`(명시적, `reason` → payload `reason`). SIGTERM에서도 발생. SIGKILL·정전 등은 신호 없음 → Connection 끊김 → `unknown`(HQ-108) | [문서]+[실험] |
| 활동 상태 | `UserPromptSubmit` | `agent.status.changed` → `working` | [문서]+[실험] |
| | `Stop` | `agent.status.changed` → `waiting`(사용자 입력 대기, `rawStatus: "stop"`) — **사용자 결정 2026-11-25** | [문서]+[실험] |
| | `Notification`(`permission_prompt`, `agent_needs_input`) / `PermissionRequest` | `agent.status.changed` → `waiting`(`rawStatus` = 알림 유형) | [문서], `PermissionRequest`는 [실험] |
| | `StopFailure` | `agent.failed`(`errorCode` = matcher 값, 예: `rate_limit`) | [문서] |
| Subagent 시작/종료 | `SubagentStart` / `SubagentStop` | `agent.started`(`externalAgentId = agent_id`, `roleHint = agent_type`, `parentExternalAgentId` = 메인 Agent) / `agent.completed` | [문서]+[실험] |
| Tool 시작/완료/실패 | `PreToolUse` / `PostToolUse` / `PostToolUseFailure` | `tool.call.started` / `completed`(`durationMs = duration_ms`) / `failed`(`is_interrupt` → `errorCode: "interrupted"`). `externalToolCallId = tool_use_id`, `serverName = mcp_server.name`, Agent는 `agent_id`(없으면 메인) | [문서]+[실험] |
| 실행되지 않은 Tool | `PostToolBatch`에 있는데 Post 이벤트가 없는 `tool_use_id` | `tool.call.failed`(`errorCode: "not_executed"` — 권한 거부·실행 전 거부). **Post 부재가 확정된 뒤에만** 보낸다(5.4) | [실험] |
| 부모-자식 관계 | 공통 `agent_id` | subagent의 부모는 메인 Agent로 둔다. subagent 안에서 다시 subagent를 만드는 경우의 부모는 **[미확인]** — 확인 전까지 `parentExternalAgentId`를 비워 두고 추정하지 않는다 | [실험] 일부 |
| 연결 상태·Gap | (해당 hook 없음) | Bridge heartbeat → `connection.health.changed`. Bridge가 세션별 `sequence`를 매겨 전송 중 유실을 `event.gap.detected`로 드러낸다 | [문서]: heartbeat·sequence 없음 |

## 5. 설계 시사점 (M2 Bridge·Adapter 입력)

### 5.1 비침투성
- hook은 **로컬 Bridge의 outbox에 한 줄 기록하고 즉시 끝나는** command로 둔다. 네트워크 전송·재시도는 Bridge가 맡는다. 실패해도 막지 않도록 종료 코드는 0 또는 1만 쓰고 `onFailure`를 두지 않는다. `SessionEnd`는 1.5초 예산 안에 끝나야 한다.
- 프로젝트·로컬 설정의 hook은 전역 hook과 합쳐져 함께 실행되므로, 설치할 때 사용자 전역 설정을 수정할 필요가 없다(RSK-009). 설치 위치(사용자 설정 vs 프로젝트 설정)는 M2에서 사용자 동의 흐름과 함께 정한다.

### 5.2 콘텐츠(D2/D3)
- `tool_input`, `tool_response`, `prompt`, `last_assistant_message`, `error`, `Notification.message`는 D2이고 Secret이 섞일 수 있다. **기본 수집은 원문을 보내지 않는다.** 계약의 `inputSummary`·`outputSummary`·`message`는 Workspace opt-in 전까지 비워 둔다.
- data-governance N1은 D2를 "길이와 keyed 해시만 저장"으로 정하지만, **현재 Event 계약에는 길이·해시를 받을 필드가 없다**(정의되지 않은 payload 키는 버려지고 이름만 보고됨, ADR-0006). 그래서 MVP 매핑에서는 길이·해시도 보내지 않는다. 필요하면 M2에서 선택 필드(예: `inputLength`, `inputHash`)를 계약에 추가하는 것을 결정한다 — schemaVersion 1 안의 선택 필드 추가이므로 event-schema 통합 노트와 계약 테스트 갱신으로 처리한다(PR #9 리뷰).

### 5.3 순서·시각
- hook 입력에 발생 시각이 없으므로 hook이 실행된 시각(Bridge가 outbox에 적는 시각)을 `occurredAt`으로, `timestampQuality: "collected"`로 보낸다.
- `sequence`는 Bridge가 세션별로 hook 도착 순서대로 매긴다. 병렬 도구의 Post는 완료 순서로 도착하므로(실험 2) `sequence`는 "도착 순서"이지 "시작 순서"가 아니다. Projection은 도구 상태를 `tool_use_id`로 묶으므로 문제없다. Gap 감지(HQ-108)는 Bridge→HQ 전송 유실만 잡는다(hook 자체가 실행되지 않은 경우는 잡지 못함).
- heartbeat가 없으므로 Agent 생존은 알 수 없다. Agent 침묵은 Stale 표시로만 보여 주고 `idle`로 추론하지 않는다.

### 5.4 실행되지 않은 Tool과 끝나지 않은 Tool
- **`not_executed`는 확정된 뒤에만 보낸다.** `async` hook끼리는 도착 순서가 보장되지 않으므로(§2.1), `PostToolBatch`가 같은 호출의 `PostToolUse`보다 먼저 Bridge에 올 수 있다. Bridge는 다음 중 하나일 때만 `not_executed`로 확정한다.
  1. 그 호출에 `PreToolUse`가 없었다(실행 전 거부, 실험 3~5).
  2. 같은 도구에 대한 `PermissionRequest`가 있었고, 그 뒤 같은 세션의 **다음 진행 신호**(다음 `PreToolUse`·`UserPromptSubmit`·`Stop`·`SessionEnd`) 또는 유예 시간(예: 5초)까지 Post가 오지 않았다.
  3. 그 외에는 유예 시간이 지나도 Post가 없을 때.
  확정 전에 Post가 오면 `completed`/`failed`로 보낸다. Event 로그는 append-only라 이미 보낸 기록을 고칠 수 없으므로, **정정 대신 확정을 늦춘다.** 유예 시간을 넘겨 도착한 Post는 별도 이벤트로 그대로 보낸다. 이를 위해 `not_executed`는 **멱등 키의 단계 값을 `not_executed`로** 따로 둔다(`failed`와 같은 키를 쓰면 뒤늦은 `PostToolUseFailure`가 중복으로 버려진다, 5.5). 도구 Read Model(M3)은 두 기록이 있음을 그대로 보여 준다(추정해서 하나를 지우지 않음).
- **순서를 보존하는 쪽이 낫다.** 도구 hook(`PreToolUse`·`PostToolUse`·`PostToolUseFailure`·`PostToolBatch`)과 subagent hook(`SubagentStart`·`SubagentStop`)은 `async` 대신 **빠르게 끝나는 동기 hook**(outbox에 한 줄 쓰고 종료)으로 두면 Claude Code의 실행 순서대로 Bridge에 도착한다. 실패해도 차단하지 않는 성질(0·1 종료 코드, `onFailure` 없음)은 동기 hook도 같다.
- **동기 hook에는 짧은 `timeout`을 반드시 준다**(예: 2초). 기본값은 600초라, outbox 쓰기가 멈추면 도구 실행이 그만큼 지연될 수 있다. 문서상 timeout은 `onFailure: "block"`이 없으면 차단하지 않는 오류로 처리되고 출력은 버려진다(§2.1, 5.1) — 그 경우 해당 이벤트가 유실되며, 그 유실은 Bridge 순번에 구멍을 만들지 않으므로 Gap으로도 잡히지 않는다(한계로 기록). 값은 M2에서 지연을 측정해 정한다.
- **끝나지 않은 Tool**: SIGTERM으로 끝난 세션은 실행 중이던 도구의 종료 이벤트를 남기지 않는다(실험 6). `SessionEnd` 시점에 열린 호출을 "실패"로 만들면 추정이 되므로, Bridge는 **열린 호출을 그대로 두고** 세션 종료만 보낸다. Dashboard는 Agent가 `disconnected`이고 도구가 끝나지 않았음을 그대로 보여 준다. 열린 호출을 별도로 표시할지는 M2 UI에서 정한다.

### 5.5 멱등 키
- 도구: `<session_id>:<tool_use_id>:<started|completed|failed>`. 세션·상태 이벤트: `<session_id>:<hook_event_name>:<Bridge 순번>`(hook 입력에 이벤트 고유 ID가 없음).
- subagent: `<session_id>:<agent_id>:<실행 순번>:<started|completed>`. **재개된 subagent는 같은 `session_id`와 `agent_id`로 다시 `SubagentStart`를 보내므로**(문서: "subagent 시작·재개"), 실행을 구분하는 값이 없으면 재개 실행이 중복으로 버려진다. Bridge가 `agent_id`별로 `SubagentStart`마다 실행 순번을 올린다. `SubagentStop`은 **그 `agent_id`의 열린 실행 중 가장 먼저 시작한 것**에 붙인다(FIFO). 재개는 이전 실행이 끝난 뒤에만 시작되므로, 지연된 이전 실행의 Stop이 재개 실행의 Start보다 늦게 도착해도 올바른 실행에 연결된다. subagent hook을 동기로 두면(5.4) 이 역전 자체가 줄어든다.
- 도구 단계 값: `started`, `completed`, `failed`, `not_executed`(5.4) — 단계마다 키가 다르므로 뒤늦은 실제 종료 신호가 보존된다.

## 6. Event 계약 대조 결과 (HQ-101, M1 종료 조건 9)
- **결론: 계약을 깨는 변경은 필요 없다. ADR 없이 schemaVersion 1을 유지한다.** 위 매핑은 현재 Envelope(`source.externalSessionId`·`externalAgentId`, `sequence`, `timestampQuality: "collected"`)와 MVP Type, 기존 payload 필드(`toolName`, `externalToolCallId`, `serverName`, `durationMs`, `errorCode`, `roleHint`, `parentExternalAgentId`, `reason`, `rawStatus`)로 모두 표현된다.
- 표현 규약으로 정할 것(M2 Adapter 계약 테스트에 넣는다): `errorCode` 값 `interrupted`, `not_executed`(확정 조건 5.4); 메인 Agent 외부 ID 규칙; subagent 실행 순번을 넣은 멱등 키(5.5); `Stop` → 상태 매핑.
- M2에서 결정할 선택 필드 추가 후보: D2 콘텐츠의 길이·keyed 해시(5.2). 지금 매핑에는 필요하지 않다.
- **결정 (2026-11-25, 사용자)**: `Stop`(응답을 마치고 사용자 입력을 기다림)은 `waiting`(`rawStatus: "stop"`)으로 매핑한다. 사람의 다음 입력을 기다리는 상태이며, `agent.completed` → `idle`(domain-model N4)과 구분한다.
- Task: hook에 Agent HQ Task에 해당하는 신호가 확인되지 않았다(`TaskCreated`/`TaskCompleted` 미관찰). adapter-spec 비목표에 따라 Claude Code Adapter는 `task.*`를 만들지 않는다.
- HQ-108의 Open 항목(연결 끊김 해제 기준): Claude Code에는 heartbeat가 없고 `occurredAt`은 Bridge가 hook 실행 시각으로 찍는다. Bridge outbox가 재연결 후 끊기기 전 이벤트를 flush하면 현재 규칙(끊긴 뒤 무엇이든 받으면 해제)에 따라 `unknown`이 풀린다. 이를 막으려면 해제 기준을 "끊긴 시각 이후의 `occurredAt`"으로 바꿔야 하는데, Bridge 시계와 서버 시계가 같은 기계라는 MVP 전제에서만 안전하다. **M2 Bridge 설계 때 결정**하도록 넘긴다.

## 6.1 M2 Bridge 설계 미결 사항 (PR #9 리뷰에서 남긴 것)
문서만으로 확정하지 않고, M2 Bridge 구현과 계약 테스트에서 실제 동작을 보며 정한다.
- **유실된 `SubagentStop`과 재개 실행의 연결**: 첫 실행의 `SubagentStop`이 timeout 등으로 유실된 뒤 같은 `agent_id`가 재개되면, FIFO 규칙(5.5)은 두 번째 실행의 Stop을 첫 실행에 연결해 두 번째 실행이 열린 채 남는다. 후보: 새 `SubagentStart`가 오면 같은 `agent_id`의 열린 이전 실행을 "종료 미확인"으로 닫고(추정 실패가 아니라 별도 상태), Stop은 가장 최근 실행에 연결한다. 동기 hook으로 순서가 보장되는지 먼저 측정한다.
- **동기 hook timeout 값과 유실 감지**(5.4): timeout으로 유실된 이벤트는 Bridge 순번에 구멍을 만들지 않아 Gap으로 잡히지 않는다. hook 쪽 순번이나 heartbeat로 감지할 수 있는지 검토한다.
- **`not_executed` 유예 시간 값**(5.4)과 **D2 길이·해시 선택 필드 추가 여부**(5.2).
- **연결 끊김 해제 기준**(HQ-108 Open, §6).

> 진행 (2026-11-27): [ADR-0007](../decisions/ADR-0007-local-bridge.md)(Proposed) §Decision 7~10이 위 항목에 답을 제안한다 — 유실 Stop은 새 Start가 이전 열린 실행을 연결 대상에서 빼는 FIFO(병렬 hook 순서는 미확인), timeout 유실은 감지 못함(한계), 상한 초과 유실은 Bridge가 Source 쪽 `event.gap.detected`를 그 위치에 보냄, `not_executed` 유예 5 s로 시작, D2 길이·해시 필드 미추가, 끊김 해제 기준 현행 유지. 측정 값은 HQ-206에서 확정한다.

## 7. 수집 파일 삭제 기록
- 2026-11-25T10:23:33Z: scratch 디렉터리 `hq110/`(기록 파일 `log.jsonl` 55줄, scratch 프로젝트와 그 `.claude/settings.local.json`, 기록 스크립트, 실행 출력)를 `rm -rf`로 삭제하고 존재하지 않음을 확인했다. 기록 파일에는 원문 콘텐츠가 없었다(필드 이름·타입·길이, 식별자, 열거형 값만). 저장소에는 아무 실험 데이터도 커밋하지 않았다.

## 8. hook 명령 측정과 문서 재확인 (HQ-206, 2026-12-09)
**측정** [실험]: `apps/bridge/dist/hook-bin.js`를 실제 프로세스로 실행했다(`spawnSync`, 입력 1건, 경로 0700).
- 환경: Apple M3, Node 26.13.1, load average 약 4~5
- 결과 요약: 모든 경우 stdout 0바이트, 종료 코드 0.

| 경우 | 횟수 | p50 | p95 | p99 | 최대 |
|---|---|---|---|---|---|
| Bridge 홈 있음(spool에 씀) | 200 | 27.7 ms | 33.3 ms | 44.9 ms | 54.3 ms |
| Bridge 홈 없음(아무것도 안 씀) | 200 | 24.6 ms | 26.6 ms | 29.1 ms | 29.7 ms |
| spool 가득 참(10,000개 `readdir` 후 유실 기록) | 100 | 37.0 ms | — | 111.1 ms | — |

- stdin을 닫지 않으면 내부 시한에 걸려 종료 코드 0으로 끝났다. 처음 측정에서는 시한이 1.5 s였고 1,532 ms에 끝났다.
- **리뷰 반영 뒤 재측정** (load average 약 6.7, 내부 시한 0.7 s, hook 모듈 동적 import):
  - 홈 있음: p50 33.8 ms, p95 56.0 ms, p99 88.7 ms
  - 홈 없음: p50 27.7 ms, p99 62.0 ms
  - spool 가득 참: p50 35.0 ms, p99 45.6 ms
  - stdin을 열어 두면 726 ms에 종료
  - 홈이 없을 때 2 MiB를 입력해도, 입력을 끝까지 읽은 뒤 끝나므로 쓰는 쪽에 EPIPE가 나지 않음
- **결론:** timeout은 ADR-0007 §11의 시작값을 유지한다(일반 hook 2 s, `SessionEnd` 1 s).
  - 측정한 최악값(p99 약 111 ms)과 비교하면 일반 hook은 약 18배, `SessionEnd`는 약 9배 여유가 있다.
  - 내부 시한 0.7 s(실측 종료 726 ms)는 `SessionEnd` 예산 1 s 안에서 끝난다.
  - 대부분의 시간은 Node 시작 비용이다(홈이 없을 때도 25~28 ms).

**공식 문서 재확인** (2026-12-09, hooks reference):
- **stdout:** `UserPromptSubmit`·`UserPromptExpansion`·`SessionStart`·`PostModelSwitch`의 stdout(종료 코드 0)은 컨텍스트에 들어가고, `PreCompact`의 stdout은 압축 지시가 된다. hook 명령은 stdout에 아무것도 쓰지 않으므로 해당 없다(ADR-0007 §9).
- **stderr:** 종료 코드 0이면 Claude가 보지 않는다. `SessionStart`·`SessionEnd`의 stderr는 사용자에게만 보인다. hook 명령은 stderr에도 쓰지 않는다.
  - 이 두 항목은 문서 요약을 기준으로 했고, 원문 문장은 확인하지 않았다.
- **병렬 실행:** 같은 이벤트에 맞는 hook은 병렬로 실행된다. 연속된 이벤트(예: 병렬 Tool 호출 두 개의 PreToolUse) 사이의 순서 보장은 문서에 없다. 그래서 ADR-0007 §10의 규칙(모호한 Stop은 실행을 지정하지 않음)을 유지한다.
- **실행 방식:** `args`를 주면 exec form으로 셸 없이 직접 실행되고, 생략하면 `sh -c`로 실행된다. 그래서 HQ-207 설치는 exec form(`command` = node 절대 경로, `args` = [hook 스크립트, `--home`, 홈 절대 경로])을 쓴다. 이때 hook의 부모 프로세스는 Claude Code일 것으로 보이지만 문서에는 없다. `ppid` 기반 세션 생존 판정(ADR-0007 §9)은 실제 세션(HQ-211)에서 확인한 뒤 결정한다.
- **아직 측정하지 못한 것:**
  - hrtime의 프로세스 간 비교(같은 부팅 안의 단조 시계라 동점 판정에만 씀)
  - 실제 Claude Code에서 본 병렬 hook 순서
  - `ppid`가 실제로 Claude Code 프로세스인지
  - → 모두 HQ-211에서 확인한다

## 9. 실제 세션 관찰 검증 (HQ-211, 2026-12-09) [실험]
- **환경:** Claude Code 2.1.331(`claude -p`), Node 26.13.1, dev API(로컬 PostgreSQL), 빌드된 Bridge
- **설치:** scratch 프로젝트(저장소 밖, 세션 scratchpad)의 `.claude/settings.local.json`에 `hooks install`로 13개 hook을 exec form으로 설치했다. Bridge 홈도 scratchpad 아래에 따로 두었다. 사용자 전역 hook(Orca·iTerm2)은 손대지 않았고 함께 실행됐다.
- **세션:** 합성 프롬프트로 세션 5개를 실행했다.

| # | 내용 | 결과 |
|---|---|---|
| 1 | Read, `ls`, 허용되지 않은 `touch` | 세션 Event 11건(순번 0~10, 구멍 없음, 키 중복 없음)과 순번 없는 Connection 상태 Event 1건. `touch`는 PreToolUse → PermissionRequest(`waiting`/`permission_request`) → Stop이라는 진행 신호를 받아 `not_executed`로 확정(규칙 2). Stop → `waiting`/`stop`, SessionEnd → `disconnected`(`other`) |
| 2 | Read 2개, Agent 도구로 subagent 1개 | 14건. subagent가 `agent.started`(roleHint `general-purpose`, 부모 `main:<session>`) → 자기 Read → `agent.completed` 순으로 기록됨. Agent 도구 호출 안에 들어감. Read 2개는 병렬로 요청했지만 Claude가 차례로 실행해 병렬 hook 순서는 관찰하지 못함 |
| 3 | Bridge를 끈 채 세션 → API를 끈 채 Bridge 시작 → API 재시작 | spool에 7개 파일(표식 문자열 없음)이 쌓였다(SessionStart·UserPromptSubmit·PreToolUse·PostToolUse·PostToolBatch·Stop·SessionEnd). PostToolBatch는 이미 끝난 호출이라 Event를 만들지 않아 6건이 된다. Bridge는 1·2·3 s 간격으로 재시도했고, API가 돌아오자 6건이 원래 `occurredAt`으로 전달됐다(중복 0) |
| 4 | 도구 실행 중 SIGTERM | 4건: SessionEnd(`other`) → `disconnected`. 실행 중이던 Bash 호출은 열린 채 남음(ADR-0007 §5.4 의도대로) |
| 5 | 도구 실행 중 SIGKILL | 3건: SessionEnd 없음 → Agent가 `working`으로 남고, 5분 뒤 Stale로만 드러남(ADR-0007 §9 한계) |

- **`ppid`(ADR-0007 §9 조건 1):** exec form에서 hook의 `ppid`는 `claude` 프로세스 PID와 **같았다**(세션 3의 7개 항목 모두).
  - 조건 2(PID 재사용을 Node 내장 기능만으로 구분)는 충족하지 못한다. Node에는 프로세스 시작 시각 API가 없다. 그래서 MVP는 Stale만 쓴다. SIGKILL 감지는 TD-012로 남긴다.
- **Capability:**
  - Bridge가 시작할 때 HQ가 꺼져 있으면 보고가 실패하고, 재시작 전까지 다시 시도하지 않는 문제를 발견했다. heartbeat가 다시 연결될 때 보고하도록 고쳤다(`apps/bridge/src/cli.ts`, 테스트 추가).
  - 고친 뒤 실제 Bridge 재시작에서 snapshot이 조회됐다.
- **Secret 비노출:** 표식 문자열(28자)을 프롬프트와 파일 내용에 넣었다.
  - DB: `events`·`agent_current_state`·`task_current_state`·`event_outbox`·`connections` 모두 0건
  - 로그·파일: API 로그 2개, Bridge 로그 3개, Bridge 홈(spool·outbox·credentials) 어디에도 없음
  - 권한: Bridge 파일은 0600, 디렉터리는 0700
- **설정 형식 확인:** matcher 없는 그룹과 `args` exec form으로 모든 hook이 실행됐다. 잘못된 필드가 파일 전체를 무효로 만드는지(설정 검증이 엄격한지)는 여전히 확인하지 못했다.
- **실측한 hook(10종):** SessionStart, SessionEnd, UserPromptSubmit, Stop, PermissionRequest, PreToolUse, PostToolUse, PostToolBatch, SubagentStart, SubagentStop.
- **관찰하지 못한 hook(3종):** `Notification`, `StopFailure`, `PostToolUseFailure`. 대화형 세션, API 오류, 실패하는 도구가 필요하다. 매핑은 단위·통합 테스트로만 확인했다.
- **관찰하지 못한 것:** 의도적으로 만든 Gap(전송 유실)은 실제 세션에서 만들지 않았다. Gap 표시는 통합 테스트(HQ-204 `bridge-outbox.int.test.ts`, HQ-108)로 확인했다. Dashboard 화면은 실제 세션에서 열지 않았다. Capability 화면 표시는 HQ-210 E2E로 확인했다.
- **범위 밖:** 사용자 전역 hook(Orca·iTerm2)도 이 세션 신호를 받았다. 그쪽으로 표식 문자열이 갔는지는 검사하지 않았다(합성 데이터).
- **정리:**
  - scratch 프로젝트의 hook을 `hooks uninstall`로 제거했다(설정은 `{}`로 돌아옴).
  - Connection 토큰은 `admin revoke`로 폐기했고, API와 Bridge는 종료했다.
  - **수집 파일은 지우지 않았다.** 세션 scratchpad 아래 `hq211/`에 남아 있다(spool·outbox에는 원문 콘텐츠가 없다. credentials에는 폐기된 토큰이 있다). 대량 삭제는 승인 대상이라 사용자 확인 후 지우고 §7에 기록한다.
  - dev DB에는 세션 5개의 Event가 남아 있다(콘텐츠 없음).
