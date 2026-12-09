# Agent HQ

다양한 AI 에이전트의 실행과 협업을 하나의 공간에서 구성·관찰·통제하는 Agent Operations Platform.
외부 Runtime(첫 번째: Claude Code)을 연결하거나 HQ가 직접 실행하고, 같은 Event 데이터를 전문 Dashboard와 3D Office로 보여준다.

## 현재 상태

**Pre-code (M0 / Phase 0).** 문서 체계와 Agent 협업 규칙(Harness)을 만들었고, 기획 명세서를 기준 문서로 채택했고([ADR-0004](docs/decisions/ADR-0004-adopt-spec-baseline.md)), 기술 스택을 정했다([ADR-0003](docs/decisions/ADR-0003-m1-tech-stack.md)). 제품 코드는 아직 없다.

- 현재 상태와 다음 작업: [docs/operations/current-status.md](docs/operations/current-status.md)
- 로드맵: [docs/foundation/roadmap.md](docs/foundation/roadmap.md)
- 첫 개발 마일스톤: [M1 — Event Ingestion Core](docs/tasks/milestones/M1-event-ingestion-core.md)

## 문서

| 대상 | 시작점 |
|---|---|
| 사람 (프로젝트 이해) | [docs/README.md](docs/README.md) → [product](docs/foundation/product.md) → [architecture](docs/foundation/architecture.md) |
| AI Agent (Claude Code 등) | [CLAUDE.md](CLAUDE.md) |

## 개발 환경

필요 도구: Node 26 LTS(`.nvmrc`), pnpm 10.33.2(`packageManager`), Docker.

```bash
nvm use                      # Node 26
pnpm install
cp .env.example .env         # 로컬 전용 기본값. Secret을 넣지 않는다
pnpm infra:up                # PostgreSQL 18, Redis 8 (127.0.0.1에만 publish)
pnpm generate && pnpm db:migrate
pnpm verify                  # typecheck → lint → format:check → test → build
```

실행:
- API: `pnpm --filter @agent-hq/api start` (먼저 `pnpm build`) → `http://127.0.0.1:4000/health`
- Web: `pnpm dev:web` → `http://127.0.0.1:3000`
- 인프라 종료: `pnpm infra:down`

구조: `apps/api`(NestJS + Fastify), `apps/web`(Next.js), `apps/bridge`(Local Bridge), `packages/{domain,events,contracts,database,simulator,adapter-claude-code}`. 의존 방향 규칙은 [coding-standards §4](docs/engineering/coding-standards.md#4-디렉터리-구조와-의존-방향).

## Claude Code 관찰 (Local Bridge, M2)

구조와 보안 경계는 [ADR-0007](docs/decisions/ADR-0007-local-bridge.md)을 본다. hook은 프롬프트·도구 입출력·경로를 디스크에 쓰지 않고, 종료 코드는 항상 0이다. Claude Code를 막지 않는다.

```bash
pnpm build                                        # apps/bridge/dist 생성 (hook이 이 파일을 실행)
pnpm --filter @agent-hq/api admin registration-code   # 1회용 등록 코드 (10분)
node apps/bridge/dist/bin.js pair                 # 코드를 입력(stdin). 토큰은 ~/.agent-hq/bridge/credentials.json (0600)
node apps/bridge/dist/bin.js run                  # heartbeat + 전송. 켜 두는 동안 hook 신호가 HQ로 간다
node apps/bridge/dist/bin.js hooks install --settings <관찰할 프로젝트>/.claude/settings.local.json
node apps/bridge/dist/bin.js status               # 연결, 대기 Event, 격리 개수, hook 스크립트 확인
```

- 설치는 지정한 파일에만 한다. 변경 내용을 보여 주고 확인을 받으며, 백업을 남기고, 다른 hook은 그대로 둔다. 제거는 `hooks uninstall --settings <같은 파일>`이다.
- 사용자 전역 설정(`~/.claude/`)에는 쓰지 않는다. 필요하면 `hooks print`로 내용을 받아 직접 붙인다.
- Bridge가 꺼져 있어도 hook은 spool에 남기고, `run`을 켜면 이어서 보낸다.

