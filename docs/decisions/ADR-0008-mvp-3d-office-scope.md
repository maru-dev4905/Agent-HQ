# ADR-0008: MVP 3D Office — 관찰 전용 뷰, three + React Three Fiber

- Status: Accepted (2026-12-10, 사용자 승인 — 결정 항목 1~5 모두 제안대로)
- Date: 2026-12-10
- Deciders: 사용자 / 제안: Claude (Architect, HQ-310)
- Supersedes: 없음. OQ-6(product)을 결정하고, architecture 기술 표의 3D 항목(React Three Fiber + Three.js)을 M4 범위에서 구체화한다

## Context
- M3에서 Operations Dashboard(Overview·Agent 상세·Trace·원본 Event)를 만들었다. 화면은 하나의 SSE 구독과 Read Model(`WorkspaceProvider`)을 공유하고, 화면 상태 = Query API를 E2E로 확인한다(HQ-309).
- M4 종료 조건(roadmap): Event 기반 상태 변화, Unknown/Idle 구분, Dashboard와 일치, 3D를 꺼도 기능 유지, 폭주 시 수집 비방해.
- 제품 원칙: 지원하지 않는 기능을 지원하는 것처럼 표현하지 않는다, 이벤트가 없다고 Idle로 추론하지 않는다, 애니메이션은 실제 Event 상태만 표현한다. "3D Office는 장식용 게임이 아니다."
- 제어(일시정지·재개·취소)는 M5이며, 지금 Capability 화면은 "HQ 제어 없음"으로 보인다(HQ-210).
- 조사: [RES-004](../research/RES-004-3d-office.md).

## Problem
MVP 3D Office는 어디까지(OQ-6) 무엇으로 만드는가?

## Options Considered
범위:
- **A. 관찰 전용 3D 뷰 (제안)**: Agent 배치 + 실제 상태 표현 + 선택 시 기존 Agent 상세로 이동. 제어 없음.
- B. 조작 인터페이스 포함: M5 제어가 먼저 필요하다. 지금 만들면 지원하지 않는 기능이 보인다.
- C. 2D/2.5D(PixiJS 등): Phase 4(3D)와 다르고, 대체 뷰 역할은 Dashboard가 이미 한다.

기술(RES-004 §2):
- **three 0.187.0 + @react-three/fiber 9.8.2 (MIT)**, 필요할 때 @react-three/drei 10.7.9 (MIT) — 제안
- @babylonjs/core 9.39.0 (Apache-2.0): 명령형, 공식 React 통합 없음, 패키지 큼
- playcanvas 2.24.4 (MIT): 에디터 중심, 공식 React 통합 없음

## Decision (제안)
1. **범위는 A**: 3D Office는 같은 Projection의 관찰 전용 표현이다. 선택은 Agent 상세로의 이동만 한다. 제어 UI는 M5 전까지 만들지 않는다.
2. **기술은 three + @react-three/fiber**(drei는 기능이 필요할 때 Task에 근거를 적고 추가). 도입 시 게시 2주가 지난 정확한 버전으로 고정한다. 코드는 architecture 구조대로 `packages/visual-office`에 둔다.
3. **데이터**: 3D는 `WorkspaceProvider`의 Read Model만 읽는다. 새 API·새 구독을 만들지 않는다.
4. **표현 규칙**: 상태마다 모양 + 아이콘 + 글자 라벨(색만으로 구분하지 않음). 상태는 정지 포즈 + 아이콘으로 표현하고, 상태가 바뀔 때의 짧은 전환만 애니메이션한다(전환 중에만 프레임을 돌려 `frameloop="demand"`와 맞춘다). Unknown·Stale은 움직이지 않는다. `prefers-reduced-motion`이면 전환도 없다. 에셋은 코드로 만든 기본 도형만 쓴다(에셋 라이선스 없음). ui-ux §9의 레퍼런스(목재·유리 Cutaway, 캐릭터)는 Design System 단계에서 정하고, MVP는 임시로 기본 도형을 쓴다.
5. **분리**: 3D는 별도 경로(`/office`)에서 지연 로드되고 Operations 번들에 들어가지 않는다. WebGL이 없거나 3D를 끄면 같은 정보를 기존 Roster·Agent 상세로 본다. 장면 옆에 키보드로 고를 수 있는 Agent 목록을 둔다.
6. **성능**: `frameloop="demand"`(바뀔 때만 렌더), 적응형 DPR(fiber `performance.regress`; drei `PerformanceMonitor`는 결정 2에 따름), 그림자·후처리 없음, Agent가 많으면 instancing. 목표와 측정 방법은 RES-004 §5, 확정은 아래 사용자 결정 3.
7. **ui-ux §3 상호작용과 화면 영역의 MVP 범위**:

   | ui-ux §3 항목 | MVP(M4) |
   |---|---|
   | 중앙 3D 장면 | 포함 |
   | 좌측 Agent Roster | 포함(키보드 선택, 3D 선택과 동기화) |
   | 우측 선택 Agent 상세 패널 | 포함(요약 + 기존 Agent 상세 페이지 링크) |
   | 상단 Workspace Metrics | 포함(Overview 숫자 재사용) |
   | 하단 Activity Timeline | 포함(기존 Timeline 재사용) |
   | Event 클릭 → Trace | 포함(관찰 전용) |
   | Tool 호출 활동 표시 | 포함(실행 중 Tool을 Agent 옆 아이콘·글자로) |
   | Mission 선택·Task Graph | 제외(Mission 출처 없음, M5) |
   | Approval 표시 | 제외(M5) |
   | Tablet·Mobile 3D (ui-ux §7), 카메라 방식(ui-ux §10) | Desktop만. 좁은 화면은 기존 Operations로 안내. 카메라는 고정 시점 + 확대/축소(첫 Task에서 확정) |

## Consequences
- 좋은 점: 제품 원칙과 맞고(조작·장식 없음), M3의 데이터·검증 방식을 그대로 쓴다. React 19·Next.js 16 구성과 맞는다.
- 비용: 새 의존성 2~3개(three, fiber, 선택 drei). 실제 번들 크기는 측정 전이라 Unknown(RES-004 §1). fiber 9의 peer 상한(`react <19.4`) 때문에 React를 올릴 때 fiber도 함께 올려야 할 수 있다.
- 위험: 3D가 Dashboard와 다르게 보일 위험 → 같은 Read Model + HQ-309 방식 E2E로 확인. 저사양 기기 → 대체 뷰와 적응형 품질.

## 사용자 결정 항목
1. 범위 A(관찰 전용)로 확정하는가? (B·C를 원하면 그 이유)
2. 기술 three + @react-three/fiber로 확정하는가? drei를 처음부터 허용하는가, 필요할 때 Task마다 승인하는가?
3. 목표(RES-004 §5): Operations chunk에 3D 모듈 없음, 폭주 중 `/office` 열림·닫힘의 수집 처리량·저장 지연 p95 차이 10% 이내, Agent 50명·폭주 1분 동안 50 ms 초과 Long Task 없음(숫자는 M4 첫 Task 측정 뒤 확정 가능), 상태 반영 1 s 이내 — 이대로인가?
4. 아트 방향: 기본 도형(추천, 에셋 라이선스 없음)으로 시작하고 ui-ux §9 레퍼런스는 Design System 단계로 미루는가?
5. Decision 7의 화면 영역·상호작용 범위 표(포함/제외)에 동의하는가?

승인되면 M4 Task를 나눈다(roadmap). 이 ADR이 Accepted가 되기 전에는 3D 의존성을 설치하지 않는다.

### 승인 기록 (2026-12-10)
사용자가 제안 전체를 승인했다("그냥 승인해"). 각 항목은 제안대로 정해졌다.
1. 범위 A(관찰 전용)
2. three + @react-three/fiber. drei는 처음부터 허용하지 않고, 기능이 필요할 때 Task에 근거를 적고 추가한다(Decision 2)
3. RES-004 §5 목표. 프레임 관련 숫자는 M4 첫 Task 측정 뒤 확정할 수 있다
4. 기본 도형으로 시작, ui-ux §9 레퍼런스는 Design System 단계
5. Decision 7의 범위 표

새 의존성(three, fiber)의 실제 추가는 이 ADR을 근거로 M4 Task에서 한다.
