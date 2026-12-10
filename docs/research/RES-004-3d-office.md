# RES-004 — 3D Office 기술과 목표 수준

> 상태: Concluded (2026-12-10, HQ-310) → 결정 제안은 [ADR-0008](../decisions/ADR-0008-mvp-3d-office-scope.md) (Proposed)
> 질문: M4(Phase 4) 3D Office를 무엇으로, 어디까지 만드는가? OQ-6(장식 vs 조작 인터페이스)의 입력.
> 입력: [product](../foundation/product.md) §3D Office·OQ-6, [ui-ux](../foundation/ui-ux.md) §3·§7·§8, [roadmap](../foundation/roadmap.md) M4, [architecture](../foundation/architecture.md) 기술 표(3D: React Three Fiber + Three.js), [risks](../operations/risks.md) 3D 항목, M3 결과(HQ-301~309).

## 1. 조사 방법과 한계
- 버전·라이선스·게시일: npm 레지스트리(`npm view <pkg> version license time dist.unpackedSize peerDependencies`), 2026-12-10 조회.
- 기능 근거: 공식 문서
  - R3F 설치: https://r3f.docs.pmnd.rs/getting-started/installation
  - R3F 성능: https://r3f.docs.pmnd.rs/advanced/scaling-performance
- 확인하지 못한 것(Unknown):
  - 실제 번들 크기. `unpackedSize`는 패키지 전체(소스·타입·예제) 크기이지 브라우저 번들 크기가 아니다. M4 첫 Task에서 빌드해 잰다.
  - three.js WebGPURenderer의 WebGL2 자동 대체 여부. 공식 매뉴얼 주소가 404였다. MVP는 WebGLRenderer(R3F 기본)로 충분하므로 결정에 영향이 없다.
  - Babylon.js의 tree-shaking 수준. npm `sideEffects` 목록이 길어(셰이더 등) 효과는 측정해야 안다.
- 이 조사에서는 패키지를 설치하지 않았다(새 의존성은 ADR 승인 뒤).

## 2. 후보 비교

| 후보 | 최신 버전 (게시일) | 라이선스 | 패키지 크기 (unpacked) | React·Next.js 통합 | 비고 |
|---|---|---|---|---|---|
| **three** + **@react-three/fiber** | three 0.187.0 (2026-10-30), fiber 9.8.2 (2026-10-14) | 둘 다 MIT | three 21.0 MB, fiber 2.4 MB | fiber 9는 React 19와 짝(peer `react >=19 <19.4`; 우리는 19.3.1). Next.js는 "out of the box", three 확장을 쓰면 `transpilePackages: ['three']` | 선언형(React 컴포넌트), `frameloop="demand"`로 바뀔 때만 렌더, `instancedMesh`, 적응형 성능(`performance.regress`). architecture 표에 이미 있는 선택 |
| @react-three/drei (보조) | 10.7.9 (2026-09-25) | MIT | 1.8 MB | fiber 9 peer | 카메라 조작·텍스트·`PerformanceMonitor`·`<Detailed />` 등. 필요할 때만 |
| @babylonjs/core | 9.39.0 (2026-12-08) | Apache-2.0 | 75.4 MB | React 바인딩은 별도(공식 패키지 아님, 확인 안 함) | 명령형 엔진. 기능이 많고 무겁다. 게시일이 2주 미만이라 지금 고정하면 안 됨 |
| playcanvas (엔진) | 2.24.4 (2026-12-09) | MIT | 66.5 MB | 에디터 중심, React 통합은 별도 | 게시일 2주 미만 |
| pixi.js (2D 대안) | 8.23.0 (2026-11-30) | MIT | 80.4 MB | React 바인딩 별도 | 3D가 아니다. 2.5D(아이소메트릭) 대안 |

- 버전 고정 규칙: 도입할 때 게시 후 2주가 지난 정확한 버전으로 고정한다(작업 원칙). 2026-12-10 기준 three 0.187.0, fiber 9.8.2, drei 10.7.9는 조건을 만족한다.
- 라이선스: 모두 허용형(MIT·Apache-2.0)이라 배포 제약은 없다. 3D 에셋(모델·텍스처)은 라이선스가 따로 붙으므로, MVP는 코드로 만든 기본 도형만 쓰면 에셋 라이선스 문제가 없다.

## 3. 요구사항과 대응

| 요구 (출처) | 대응 방안 |
|---|---|
| 같은 Projection을 3D로 표현, Dashboard와 일치 (roadmap M4, product) | 3D는 M3의 `WorkspaceProvider`(SSE 하나 + Read Model)를 그대로 읽는다. 새 구독·새 API 없음. Dashboard = 3D 일치는 HQ-309 방식의 E2E로 확인 |
| Unknown/Idle 구분, 색만으로 구분하지 않음 (ui-ux §3) | 상태마다 모양·아이콘·글자 라벨(HTML 오버레이). `lib/status`의 표시 정의를 공유 |
| Truthful Animation (ui-ux §3) | 애니메이션은 상태값에만 묶는다. Event 없이 움직이지 않는다. Stale·Unknown은 정지 + 표시 |
| Reduced Motion (ui-ux §8) | `prefers-reduced-motion`이면 애니메이션 없음(상태 전환은 즉시) |
| 3D를 꺼도 기능 유지, 대체 뷰 (roadmap M4, ui-ux §7·§8) | 3D는 별도 경로(`/office`)와 지연 로드. 꺼짐·WebGL 없음·저사양이면 기존 Roster/Agent 상세로 같은 정보 |
| 폭주 시 수집을 방해하지 않음 (roadmap M4, product 성능) | 수집은 서버(API)에서 일어나므로 브라우저 렌더링이 수집을 막을 수 없다. 브라우저 안에서는 상태 변경을 묶어(Read Model 갱신은 이미 500ms throttle) 렌더 요청을 줄이고 `frameloop="demand"`로 바뀔 때만 그린다 |
| 접근성: 키보드, Focus (ui-ux §8) | 3D 장면 옆에 같은 Agent 목록(키보드 선택)을 두고, 선택은 3D와 동기화. 장면 자체는 보조 표현 |
| 저사양 품질 조절 (ui-ux §8) | 적응형 DPR(`performance.regress` + `PerformanceMonitor`), 그림자·후처리 없음, Agent가 많으면 instancing |

## 4. 범위 선택지 (OQ-6)
- **A. 관찰 전용 3D 뷰 (추천)**: Agent를 공간에 배치하고 실제 상태만 표현한다. 선택하면 기존 Agent 상세로 간다. 조작(제어)은 없다.
  - 근거: 제어는 M5이고 Capability도 "HQ 제어 없음"이다(HQ-210). 지원하지 않는 기능을 지원하는 것처럼 보이면 안 된다(제품 원칙).
- B. 조작 인터페이스 포함(3D에서 일시정지·취소 등): M5 제어 기능이 먼저 있어야 한다. 지금은 불가.
- C. 2D/2.5D 대체(PixiJS 등): 접근성·성능은 쉬우나 명세서 Phase 4(3D Office)와 다르다. 대체 뷰는 이미 Dashboard가 맡는다.
- 장식(애니메이션 위주)은 제품 원칙("3D Office는 장식용 게임이 아니다")에 어긋나 선택지에서 뺀다.

## 5. 제안 목표 수치 (ADR-0008에서 사용자 확정)
- 3D 코드는 Operations 화면의 번들에 들어가지 않는다(`/office`에서만 지연 로드). 측정: 빌드 결과의 Operations 경로 JS 크기가 3D 도입 전과 같다.
- Agent 50명(합성)에서 상태 변경 폭주(초당 수백 Event) 중에도 상호작용이 끊기지 않는다: 개발 머신에서 평균 프레임 시간 33 ms 이하(30 fps) — M4 첫 Task에서 측정 방법과 함께 확정.
- 3D 화면의 상태는 Read Model 갱신 뒤 1 s 안에 반영된다(Dashboard와 같은 근원).

## 6. 결론
- 기술: three + @react-three/fiber(+ 필요 시 drei). 이미 architecture 표의 선택이고, React 19·Next.js 16 구성과 맞고, 라이선스·버전 조건을 만족한다. Babylon·PlayCanvas는 기능은 많지만 React 통합이 공식이 아니고 패키지가 크며, 최신 버전이 2주 미만이다.
- 범위: A(관찰 전용). 결정은 [ADR-0008](../decisions/ADR-0008-mvp-3d-office-scope.md)(Proposed)에서 사용자가 한다.
