# Technical Debt

> 목적: 현재는 동작하지만 장기적으로 개선해야 하는 사항.
> 관리 책임: 발견한 Agent가 기록, Coordinator가 Task화 시점 결정.
> 상태: Open | Scheduled(Task 연결) | Resolved(검증 후) | Accepted(사용자 승인 하에 유지)
> 우선순위: High | Medium | Low

## 템플릿
```markdown
### TD-XXX — <Title>
- Status / Priority:
- Description:
- Impact:
- Root Cause:
- Proposed Solution:
- Verification Method:
- Related Tasks:
- Created / Updated:
```

---

### TD-001 — Tool Governance가 문서 규칙으로만 존재
- Status / Priority: Scheduled / Medium
- Description: 위험 명령 금지, 커밋 승인 등이 CLAUDE.md·security.md의 문서 규칙일 뿐 설정(`.claude/settings.json` 권한, hook)으로 강제되지 않는다.
- Impact: Agent가 규칙을 놓치면 막을 수단이 없다.
- Root Cause: 설정 변경은 사용자 승인 사항이라 이번 단계에서 적용하지 않음.
- Proposed Solution: HQ-005에서 프로젝트 권한 deny/ask 목록 제안 → 승인 후 적용.
- Verification Method: 금지 명령 시도 시 Claude Code가 차단/확인 요청하는지 확인.
- Related Tasks: HQ-005
- Created / Updated: 2026-11-22

### TD-002 — 문서 링크·일관성 검사가 수동
- Status / Priority: Scheduled / Low
- Description: G9 문서 Gate가 수동이다.
- Impact: 링크 깨짐, 문서 간 모순이 누적될 수 있다.
- Proposed Solution: HQ-004에서 Markdown 링크 검사 스크립트 또는 도구 도입 (의존성 추가 시 승인).
- Verification Method: 고의로 깨뜨린 링크를 검사가 잡아내는지 확인.
- Related Tasks: HQ-004
- Created / Updated: 2026-11-22

### TD-003 — Prisma 7.10.x 고정과 8.0 전환 예정
- Status / Priority: Open / Medium
- Description: ADR-0003에서 Prisma를 7.10.x로 고정했다. npm `latest` 태그는 이미 8.0 RC(8.0.0-rc.34, 2026-11-22 확인)를 가리킨다.
- Impact: 8.0 정식 출시 후 마이그레이션 비용이 생긴다. 태그 없이 설치하면 RC가 설치될 위험이 있다.
- Root Cause: 메이저 전환기에 프로젝트를 시작했다.
- Proposed Solution: 버전을 정확히 고정하고 lockfile을 리뷰한다. raw SQL은 저장소 계층에만 둔다. 8.0 정식 출시 시 업그레이드 Task를 만든다.
- Verification Method: `package.json`에 정확한 버전 범위가 있고, lockfile에 8.x RC가 없다.
- Related Tasks: HQ-003, HQ-104
- Created / Updated: 2026-11-22

### TD-004 — Event Store가 읽어 온 JSON을 재검증 없이 타입 단언
- Status / Priority: Open / Low
- Description: `toStoredEvent`가 DB의 `source`·`payload` JSON을 `as unknown as StoredEvent`로 단언한다. 근거는 "append만 쓰고, append는 계약 검증된 이벤트만 받으며, UPDATE는 trigger로 막힌다"는 것이다.
- Impact: 스키마 버전이 바뀌거나 DB를 수동으로 고치면 잘못된 형태가 타입 검사 없이 전달될 수 있다.
- Proposed Solution: `schemaVersion`이 2가 되는 시점에 읽기 경로에서 버전별 변환·검증을 추가한다. 그 전에는 테스트에서 round-trip 동일성을 검증한다(현재 계약 테스트).
- Verification Method: schemaVersion 2 도입 Task의 AC에 포함.
- Related Tasks: HQ-104
- Created / Updated: 2026-11-23

### TD-005 — Projection Replay가 Workspace의 append를 막는다
- Status / Priority: Open / Low (HQ-113 뒤 하향)
- Description: `replay`(관리 CLI `agent-hq-admin replay`)는 Read Model을 비우고 다시 쓰는 작업을, Workspace lock을 잡은 한 트랜잭션에서 수행한다(최대 10분). 그동안 같은 Workspace의 append는 lock을 기다리다 5초 뒤 503(`SERVICE_UNAVAILABLE`, HQ-113)으로 거절된다.
- Impact: Source가 이벤트를 보내는 중에 replay하면 Ingestion이 오류를 돌려준다. Adapter는 재시도한다.
- Root Cause: Replay의 원자성(중간 상태가 보이지 않음)을 처리량보다 우선했다.
- Proposed Solution: 지금은 **오프라인 작업으로 운영**한다(관리 CLI 도움말에 명시). 로그가 커지면 Read Model을 새 테이블에 만든 뒤 교체하는 방식이나 스냅샷을 검토한다.
- Verification Method: 큰 로그에서 replay 소요 시간 측정 (HQ-112).
- 측정 (2026-11-26, HQ-112): Event 5만 건 Replay 77~81 s(부하 있는 기계) — 그동안 Workspace lock을 잡는다. ADR-0002 재검토 조건(60 s) 초과 → HQ-113에서 메모리 fold + 일괄 쓰기로 바꾼 뒤 **1.6~3.0 s**(같은 세션 전 269 s). lock을 잡는 시간이 짧아져 영향은 크게 줄었지만 Replay 중 append가 기다리는 구조는 그대로다(오프라인 운영 권장 유지)
- Related Tasks: HQ-106, HQ-112, HQ-113
- Created / Updated: 2026-11-24 / 2026-11-26

### TD-006 — Ingestion rate limit이 프로세스 메모리에 있다
- Status / Priority: Open / Low
- Description: Connection별 token bucket(`apps/api/src/ingestion/rate-limiter.ts`)을 API 프로세스 메모리에 둔다. 재시작하면 초기화되고, API 프로세스가 여럿이면 각자 따로 센다.
- Impact: 로컬 셀프호스트(프로세스 하나)에서는 문제가 없다. 수평 확장하거나 Cloud에 배포하면 한도가 프로세스 수만큼 늘어난다.
- Root Cause: M1은 단일 프로세스이고, 새 의존성(`@fastify/rate-limit` 등) 없이 T8을 막는 것을 우선했다.
- Proposed Solution: 여러 프로세스를 띄우는 시점에 Redis 기반 카운터(ADR-0005의 Redis 재사용)로 옮긴다.
- Verification Method: 프로세스 2개에서 같은 Connection 한도가 합산되어 적용되는지 확인.
- Related Tasks: HQ-105
- Created / Updated: 2026-11-24

### TD-007 — Outbox relay와 SSE 스트림이 단일 프로세스를 가정한다
- Status / Priority: Open / Low
- Description: Outbox relay(`apps/api/src/realtime/outbox-relay.ts`)는 Outbox 항목을 읽어 같은 프로세스의 스트림에 신호를 보내고 항목을 지운다. API 프로세스가 여럿이면 한 프로세스가 지운 항목의 신호를 다른 프로세스의 스트림이 받지 못한다. 동시 스트림 상한(`SSE_MAX_STREAMS`)도 프로세스별이다.
- Impact: 이벤트가 빠지지는 않는다. 다른 프로세스의 스트림은 자체 재조회 주기(기본 5초)에 따라 늦게 받는다. 로컬 셀프호스트(프로세스 하나)에서는 영향이 없다.
- Root Cause: M1은 단일 프로세스이고, Outbox는 알림 용도일 뿐 전달 보장은 cursor 읽기가 맡는다(ADR-0002).
- Proposed Solution: 여러 프로세스를 띄우는 시점에 Redis pub/sub 또는 PostgreSQL `LISTEN/NOTIFY`로 신호를 프로세스 간에 퍼뜨린다. Outbox 정리는 한 프로세스(또는 BullMQ job)가 맡는다.
- Verification Method: 프로세스 2개에서 한쪽에 연결한 스트림이 다른 쪽 Ingestion 이벤트를 relay 주기 안에 받는지 확인.
- Related Tasks: HQ-107
- Created / Updated: 2026-11-25

### TD-008 — Gap 감지가 매 주기 events 전체를 훑는다
- Status / Priority: Open / Low
- Description: `createGapStore().findGaps`는 `sequence`가 있는 모든 이벤트에 window 함수를 돌린다(기본 10초마다).
- Impact: 로그가 작은 Phase 1에서는 문제없다. 이벤트가 수백만 건이 되면 DB 부하가 커진다.
- Root Cause: 정확성(늦게 온 이벤트 포함)을 단순한 구현으로 먼저 확보했다.
- Proposed Solution: 마지막으로 확인한 `storeSequence` 이후에 이벤트가 온 세션만 다시 검사하거나, 세션별 최대 `sequence`·개수를 요약 테이블로 유지한다. 같은 이유로, 연결 끊김 이벤트는 그 Connection의 Agent 행 전체를 Workspace lock 안에서 갱신한다. Agent가 많아지면 행 수 상한이나 Connection 단위 기록으로 바꾼다.
- Verification Method: HQ-112 부하 측정에서 Gap 감지 한 주기의 실행 시간 측정.
- 측정 (2026-11-26, HQ-112): Event 5만 건에서 정상 상태 1회 0.15~0.19 s(문제 없음). 장애 뒤 밀린 구멍 약 970개 기록은 6~7 s. 로그가 훨씬 커질 때(예: 50만 건) 다시 잰다 — HQ-114 보류
- Related Tasks: HQ-108, HQ-112, HQ-114
- Created / Updated: 2026-11-25 / 2026-11-26

### TD-009 — Dashboard CSP가 inline script를 허용한다
- Status / Priority: Open / Low
- Description: `apps/web/next.config.ts`의 CSP는 `script-src 'self' 'unsafe-inline'`이다(dev 서버는 `'unsafe-eval'`도). Next.js가 bootstrap script를 inline으로 넣기 때문이다.
- Impact: XSS가 생기면 CSP가 inline script를 막지 못한다. 1차 방어는 Agent 콘텐츠를 React 텍스트로만 렌더링하는 것이며(테스트 있음), `dangerouslySetInnerHTML`은 쓰지 않는다.
- Root Cause: nonce 기반 CSP는 요청마다 nonce를 만드는 동적 렌더링(Next.js proxy/middleware)이 필요하다. v0는 정적 페이지다.
- Proposed Solution: 원격 접근이나 Cloud 배포 전에 nonce 기반 CSP로 바꾼다(Next.js 공식 방식 확인 후).
- Verification Method: 응답 CSP에 `'unsafe-inline'`이 없고, 페이지가 정상 동작한다.
- Related Tasks: HQ-109
- Created / Updated: 2026-11-25

### TD-010 — Dashboard Timeline이 매 연결마다 로그 전체를 replay한다
- Status / Priority: Closed / Low (2026-12-10, HQ-308)
- Description: Dashboard는 SSE를 `?after=0`으로 열어 전체 로그를 받고, 화면에는 최근 200건만 남긴다. "최근 N건부터" 읽는 API가 없기 때문이다.
- Impact: 로그가 커지면 페이지를 열 때 전송량과 시간이 늘어난다. 개발용 v0에서는 문제없다.
- Proposed Solution: Query API에 "head 기준 최근 N건" 조회(예: `before` cursor)를 추가하고, 스트림은 그 cursor부터 연다 (M3 Operations Dashboard).
- Verification Method: 이벤트 10만 건 로그에서 Dashboard 첫 표시 시간 측정.
- Related Tasks: HQ-109, HQ-112
- Resolution: Dashboard가 `before=head`로 최근 200건을 받고 `headCursor`부터 SSE를 연다. 과거는 "이전 더 보기"로 읽는다. 10만 건 로그에서 첫 표시 3.8~16.3 s → 0.15~0.39 s([RES-005 §8](../research/RES-005-load-measurement.md#8-dashboard-첫-표시-hq-308-td-010-2026-12-10))
- Created / Updated: 2026-11-25 / 2026-12-10

### TD-011 — hook 명령이 저장소 `dist` 모듈을 실행한다 (ADR-0007 §1과 차이)
- Status / Priority: Open / Medium
- Description: ADR-0007 §1은 hook 명령을 "의존성 없는 단일 JS 파일"로 정했다. 번들러를 새 의존성으로 들이지 않으려고, HQ-206은 `apps/bridge/dist/hook-bin.js`가 `apps/bridge`·`packages/adapter-claude-code`의 `dist` 모듈을 import하는 방식으로 구현했다(외부 npm 의존성 없음, zod도 안 씀).
- Impact: 저장소를 지우거나 옮기거나 빌드가 불완전하면 hook이 아무것도 기록하지 못한다. 이때도 동적 import 실패를 잡아 종료 코드 0으로 조용히 끝나므로 Claude Code는 막지 않는다. 다만 신호는 유실되고 유실 기록도 남지 않는다.
- 같은 문제: 설치된 hook은 설치 당시 node 절대 경로(nvm이면 버전별 경로)를 실행한다. 그 Node를 지우거나 업그레이드하면 hook이 시작조차 못 해 신호가 유실된다(HQ-207 설치 미리 보기에 다시 설치하라는 안내를 넣음).
- Proposed Solution: HQ-207 `status`는 hook 스크립트가 있는지 검사한다(구현됨). node 경로도 검사하는 것을 추가한다. 배포 형태를 정할 때 단일 파일 번들(빌드 단계 추가)이나 ADR 갱신을 결정한다.
- Verification Method: 빌드 산출물 일부를 지운 상태에서 `status`가 경고하는지 확인한다.
- Related Tasks: HQ-206, HQ-207
- Created / Updated: 2026-12-09

### TD-012 — SIGKILL로 끝난 Claude Code 세션을 감지하지 못한다
- Status / Priority: Open / Medium
- Description: `SessionEnd` 없이 끝난 세션(SIGKILL, 전원 차단)은 Agent가 마지막 상태(`working` 등)로 남고 Stale(5분)로만 드러난다(HQ-211 세션 5). hook의 `ppid`는 Claude Code PID와 같다는 것을 확인했지만(RES-002 §9), PID 재사용을 Node 내장 기능만으로 구분할 수 없어 ADR-0007 §9 조건을 충족하지 못했다.
- Impact: 죽은 세션이 몇 분 동안 "작업 중"으로 보인다.
- Proposed Solution: 새 ADR로 ADR-0007 §9를 갱신해 결정한다. 후보는 다음과 같다.
  - 생존 확인은 `process.kill(pid, 0)`(Node 내장)로 한다.
  - PID 재사용은 SessionStart 때 기록한 프로세스 시작 시각과 비교해 구분한다. 시작 시각은 Linux에서는 `/proc/<pid>/stat`, macOS에서는 `ps -o lstart=`로 얻는다. `ps` 옵션은 POSIX 표준이 아니라 BSD·procps 확장이고, 두 OS에서 실제로 동작하는지는 확인하지 않았다(Unknown).
  - 비용과 한계: 하위 프로세스를 실행하는 비용이 들고, Windows에서는 쓸 수 없으며, 시작 시각은 초 단위 해상도다.
  - 다른 길은 Stale 임계값을 줄이는 것이다. 다만 LLM 응답을 기다리는 동안처럼 이벤트 없이 일하는 Agent를 Stale로 잘못 보이게 만든다(오탐과 맞바꿈).
- Verification Method: 실제 세션 SIGKILL 뒤 N초 안에 `disconnected`(`process_exited`)가 표시되는지 확인한다.
- Related Tasks: HQ-211, M3
- Created / Updated: 2026-12-09


### TD-013 — 세션 목록이 호출마다 워크스페이스의 세션 Event 전체를 집계한다
- Status / Priority: Open / Low (2026-12-10 측정 뒤 낮춤)
- Description: `GET …/sessions`(HQ-302)는 호출마다 워크스페이스의 모든 세션 Event를 읽고 집계한 뒤 `LIMIT`을 적용한다. payload는 gap 범위 두 값만 꺼내도록 줄였다. 세션 필터 Event 페이지는 `(connection_id, external_session_id, sequence)` 인덱스만 있어 `store_sequence` 정렬을 따로 한다. HQ-302 Scope의 "세션 집계용 인덱스"는 측정 없이 추가하지 않았다.
- Impact: 측정(2026-12-10, HQ-312, 10만 건, 워밍업 뒤 20회, [RES-005 §9](../research/RES-005-load-measurement.md#9-m3-query-api-응답-시간-hq-312-td-013-2026-12-10)): 세션 목록 p50 269 ms / p95 461 ms. 세션 필터 Event 페이지(`before=head` p50 10 ms, `after=0` p50 2 ms), 세션·Agent Tool 호출(p50 1 ms), Agent 목록·상세(p50 8·4 ms)는 빠르다. 시뮬레이터 세션은 작아서(측정 세션 15건) 긴 세션의 `store_sequence` 정렬 비용은 재지 않았다. 그래서 작은 세션 기준으로는 인덱스를 추가하지 않는다. Trace 화면은 세션 목록을 Event가 계속 와도 5 s에 한 번만 다시 읽는다.
- Proposed Solution: 세션 목록 시간은 로그 크기에 비례해 늘 것으로 본다(추론, 10만 건에서 p50 0.27 s만 측정). 느려지면 세션 요약 Projection 테이블(세션마다 첫·마지막 시각, Event 수, gap 범위)을 둔다. 긴 세션이 생기면(실세션) 세션 필터 페이지를 다시 재고 `(connection_id, external_session_id, store_sequence)` 인덱스를 판단한다. 측정 도구: `e2e/measure/query.measure.ts`.
- Verification Method: 10만 건 seed에서 세션 목록·세션 필터 응답 시간 측정(NFR).
- Related Tasks: HQ-302, HQ-308
- Created / Updated: 2026-12-10 / 2026-12-10 (HQ-312 측정)

### TD-014 — 가상 Timeline의 키보드 접근·스크롤 위치 한계
- Status / Priority: Open / Low — (2)(3)(4)는 HQ-313에서 해결, (1)만 남음
- Description: Timeline이 200건을 넘으면 보이는 행 ± 10행만 그린다(HQ-308). 그래서 (1) 창 밖 행의 원본 링크(Developer Mode)는 Tab으로 갈 수 없고 영역을 스크롤해야 한다. (2) 포커스가 있던 행이 스크롤로 사라지면 포커스가 body로 간다. (3) 스크롤해 둔 상태에서 실시간 Event가 위에 추가되면 보던 내용이 한 행씩 밀린다. (4) 과거를 읽은 뒤에는 그 기록과 실시간 Event를 계속 쌓으므로, 탭을 오래 열어 두면 메모리가 늘어난다.
- Impact: 키보드·스크린리더 사용자가 긴 Timeline을 훑기 불편하다. 영역은 `tabIndex=0`이라 화살표 키로 스크롤할 수 있다.
- Proposed Solution: (1) 남은 것: 창 밖 행으로 Tab 이동(예: 목록 안 화살표 키로 행 이동 + 해당 행으로 스크롤). HQ-313에서 해결한 것: 포커스가 있는 행은 창 밖이어도 렌더 유지, 위에 Event가 추가되면 scrollTop 보정(아래로 스크롤한 경우), 보관 상한 5만 건(`MAX_KEEP`, 넘으면 오래된 것부터 빼고 "이전 더 보기"로 다시 읽을 수 있음).
- Verification Method: 키보드만으로 1만 건 Timeline의 임의 행 원본 링크까지 이동, 실시간 수신 중 스크롤 위치 유지 확인.
- 참고: 포커스가 있던 행이 상한 때문에 잘리면 포커스는 body로 간다(드묾).
- Related Tasks: HQ-308, HQ-313
- Created / Updated: 2026-12-10 / 2026-12-10 (HQ-313)
