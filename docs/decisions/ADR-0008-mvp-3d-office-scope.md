# ADR-0008: MVP 3D Office — 관찰 전용 뷰, three + React Three Fiber

- Status: Proposed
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
- @babylonjs/core 9.39.0 (Apache-2.0): 명령형, 공식 React 통합 없음, 패키지 큼, 최신 버전 게시 2주 미만
- playcanvas 2.24.4 (MIT): 에디터 중심, 최신 버전 게시 2주 미만

## Decision (제안)
1. **범위는 A**: 3D Office는 같은 Projection의 관찰 전용 표현이다. 선택은 Agent 상세로의 이동만 한다. 제어 UI는 M5 전까지 만들지 않는다.
2. **기술은 three + @react-three/fiber**(drei는 기능이 필요할 때 Task에 근거를 적고 추가). 도입 시 게시 2주가 지난 정확한 버전으로 고정한다. 코드는 architecture 구조대로 `packages/visual-office`에 둔다.
3. **데이터**: 3D는 `WorkspaceProvider`의 Read Model만 읽는다. 새 API·새 구독을 만들지 않는다.
4. **표현 규칙**: 상태마다 모양 + 아이콘 + 글자 라벨(색만으로 구분하지 않음). 애니메이션은 상태값에만 묶고, Unknown·Stale은 움직이지 않는다. `prefers-reduced-motion`이면 애니메이션 없음. 에셋은 코드로 만든 기본 도형만 쓴다(에셋 라이선스 없음).
5. **분리**: 3D는 별도 경로(`/office`)에서 지연 로드되고 Operations 번들에 들어가지 않는다. WebGL이 없거나 3D를 끄면 같은 정보를 기존 Roster·Agent 상세로 본다. 장면 옆에 키보드로 고를 수 있는 Agent 목록을 둔다.
6. **성능**: `frameloop="demand"`(바뀔 때만 렌더), 적응형 DPR, 그림자·후처리 없음, Agent가 많으면 instancing. 목표 수치는 아래 사용자 결정 3.

## Consequences
- 좋은 점: 제품 원칙과 맞고(조작·장식 없음), M3의 데이터·검증 방식을 그대로 쓴다. React 19·Next.js 16 구성과 맞는다.
- 비용: 새 의존성 2~3개(three, fiber, 선택 drei). 실제 번들 크기는 측정 전이라 Unknown(RES-004 §1).
- 위험: 3D가 Dashboard와 다르게 보일 위험 → 같은 Read Model + HQ-309 방식 E2E로 확인. 저사양 기기 → 대체 뷰와 적응형 품질.

## 사용자 결정 항목
1. 범위 A(관찰 전용)로 확정하는가? (B·C를 원하면 그 이유)
2. 기술 three + @react-three/fiber로 확정하는가? drei를 처음부터 허용하는가, 필요할 때 Task마다 승인하는가?
3. 목표 수치(RES-004 §5): Operations 번들 불변, Agent 50명·폭주 중 평균 프레임 33 ms 이하, 상태 반영 1 s 이내 — 이대로인가?
4. 아트 방향: 기본 도형(추천, 에셋 라이선스 없음)으로 시작하는가?

승인되면 M4 Task를 나눈다(roadmap). 이 ADR이 Accepted가 되기 전에는 3D 의존성을 설치하지 않는다.
