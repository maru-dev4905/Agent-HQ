# Issues

> 목적: **실제로 발생한** 문제 기록. (잠재 문제는 [risks](risks.md), 개선 사항은 [technical-debt](technical-debt.md), 조사 주제는 [research](../research/README.md))
> 관리 책임: 발견한 Agent가 즉시 기록, Coordinator가 우선순위 지정.
> 상태: Open | In Progress | Resolved(검증 완료 시만) | Won't Fix(사용자 승인)
> 우선순위: P0(작업 중단) | P1(마일스톤 차단) | P2(우회 가능) | P3(경미)

## 템플릿
```markdown
### ISS-XXX — <Title>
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

### ISS-001 — 저장소에 커밋이 없어 worktree 기반 병렬 작업 불가
- Status / Priority: **Resolved** (2026-11-22) / P1
- Description: `main` 브랜치에 커밋이 하나도 없다. 빈 저장소에서 `git worktree add`는 `fatal: not a valid object name: 'HEAD'`로 실패한다 (2026-11-22 scratch 저장소에서 재현).
- Impact: Orca `--worktree new-child` 기반 병렬 Worker, 브랜치 기반 작업, diff 기반 리뷰(`git diff`의 기준점)가 불가능하다.
- Root Cause: 저장소 초기화 직후 상태.
- Proposed Solution: Harness 문서를 첫 커밋으로 남긴다 (HQ-001, 사용자 승인 필요).
- Verification Method: `git log --oneline -1` 출력 존재, scratch가 아닌 이 저장소에서 `git worktree list` 정상 동작.
- Related Tasks: HQ-001
- Created / Updated: 2026-11-22 / 2026-11-22
- Resolution: 사용자 승인을 받아 첫 커밋 `1234b4b`를 만들었다. 이 저장소에서 `git worktree list`가 정상 출력되는 것을 확인했다.

### ISS-002 — Event 계약이 짝 없는 서로게이트 문자를 통과시킨다
- Status / Priority: Open / P3
- Description: `packages/events`의 `idSchema`·`summarySchema`는 제어 문자와 NUL만 막는다. JSON에서 유효한 `"\ud800"` 같은 짝 없는 UTF-16 서로게이트가 계약 검증을 통과하지만, PostgreSQL jsonb는 이를 거부한다 (HQ-105 로컬 리뷰에서 재현: 500 `INTERNAL_ERROR`).
- Impact: Ingestion은 HQ-105에서 저장 전에 400으로 거부하도록 막았다. 계약 자체에는 남아 있어 다른 경로(시뮬레이터 자체 검증, 다른 저장 경로)는 같은 입력을 유효하다고 판단한다.
- Root Cause: 계약에서 "PostgreSQL에 저장 가능한 텍스트"를 정의하지 않았다.
- Proposed Solution: `primitives.ts`의 문자열 스키마에 `isWellFormed()` 검사를 추가하고 계약 테스트에 넣는다. 그 뒤 Ingestion의 별도 검사를 제거한다.
- Verification Method: 서로게이트가 든 샘플이 `parseIncomingEvent`에서 필드 경로와 함께 거부된다.
- Related Tasks: HQ-105 (임시 방어), HQ-101 후속
- Created / Updated: 2026-11-24

### ISS-003 — 통합 테스트 "workspace lock busy → 503"이 부하 중에 한 번 실패했다
- Status / Priority: Open / Low
- Description: 2026-12-10 HQ-303 작업 중 `pnpm test:integration`을 돌릴 때 `ingestion.int.test.ts`의 "answers 503 + Retry-After when the workspace lock is busy" 테스트가 한 번 실패했다. 그때 머신 부하가 높았고(load average 8, 전체 실행에 10분 이상), 해당 파일만 다시 돌리면 11개 모두 통과했다. 실패 메시지는 남기지 않았다.
- Impact: CI나 로컬 Gate가 가끔 거짓 실패할 수 있다.
- Root Cause: Unknown. 추정: lock을 잡는 쪽과 요청 쪽의 시간 여유가 부하 때 부족하다(확인 안 함).
- Proposed Solution: 다시 나타나면 실패 출력을 저장하고, 테스트가 시간에 기대는 부분을 확인한다.
- Verification Method: 부하가 있는 상태에서 해당 파일을 여러 번 반복 실행한다.
- Related Tasks: HQ-113, HQ-303
- Created / Updated: 2026-12-10

### ISS-004 — 로컬 E2E가 Mac 잠자기 중에 실패한다
- Status / Priority: Open / Low
- Description: 2026-12-10 로컬 `pnpm exec playwright test` 실행에서 테스트 하나가 10~13분 걸린 뒤 실패한 경우가 세 번 있었다(HQ-305의 끊김 사유 테스트, HQ-304의 Stale 테스트, HQ-111의 disconnect 테스트). `pmset -g log`를 보면 실패 시각(07:03:09)에 시스템이 'Maintenance Sleep'에 들어갔다(07:03:08). 타이머·heartbeat 판정이 잠자기 동안 멈추거나 한꺼번에 몰린다. 같은 테스트를 단독·반복 실행하면 모두 통과했다(disconnect·HQ-307 각 3회).
- Impact: 사람이 자리를 비운 동안의 로컬 Gate 결과를 믿기 어렵다. CI에는 해당하지 않는다.
- Root Cause: 확인됨(위 기록). ISS-003(부하 중 lock busy 실패)도 같은 원인일 수 있으나 확인하지 않았다.
- Proposed Solution: 무인 로컬 실행은 `caffeinate -is <명령>`으로 감싼다(실행 중에만 적용, 시스템 설정 변경 없음). `-i`만으로는 Maintenance Sleep을 막지 못했다(07:50, HQ-308). `-s`는 전원이 연결됐을 때만 효과가 있다.
- Verification Method: `caffeinate -i`로 감싼 전체 E2E가 무인 상태에서 통과한다.
- Related Tasks: HQ-304~HQ-307
- Created / Updated: 2026-12-10
