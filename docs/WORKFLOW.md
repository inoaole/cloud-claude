# Development Workflow

cloud-claude runs on a single `main` branch. Work starts from an issue, happens on a short
branch, and lands through a pull request.

## Branch model

- **`main`** — the only long-lived branch. Never commit to it directly, never force-push it.
- **`<type>/<slug>`** — one branch per piece of work, cut from `main` and merged back by PR.
  `type` is a commit type: `feat/background-agent`, `docs/agy-spike`, `chore/release-1.0.0`.
- `develop` has not been used since 2026-08. The branch stays on the remote; nothing lands
  there.

## Issues and milestones

Work starts from an issue. Each stage on the way to v1.0.0 is one issue in the `v1.0.0`
milestone. Every PR for a stage references its issue (`Refs #<issue>`); the stage's last PR
closes it (`Closes #<issue>`).

| Issue | Branch | `VERSION` after merge |
|---|---|---|
| 0단계: 워크플로 정리, 브랜치 병합, agy 실험 | `docs/companion-design`, `feat/gemini-provider`, `chore/merge-v1-implementation`, `docs/agy-spike` | 0.10.0 |
| 1단계: 뒤에서 도는 에이전트 | `feat/background-agent` | 0.11.0 |
| 2단계: 새 틀과 주식 | `feat/companion-shell` | 0.12.0 |
| 3단계: 내 하루를 아는 비서 | `feat/assistant-home` | 0.13.0 |
| 4단계: 코드 탭과 승인 | `feat/code-approvals` | 0.14.0 |
| 4.5: 코딩 작업을 허브 작업 공간에서 (#34) | `feat/hub-workspace` and follow-ups | 0.15.x |
| 5단계: 피드백 1차 — 맡기기·키보드, Companion 화면, 홈 새 대화 (#41) | `feat/quick-fixes`, `feat/companion-screens`, `feat/home-fresh-start` | 0.16.1 |
| 6단계: 주식 — 토스 시세·계좌, 검색, AI에게 묻기 (#42) | `feat/stocks-toss` | 0.17.0 |
| 7단계: 에이전트가 차례대로 — 거절 없이 대기, 지금 하는 일 막대, 앱 새 버전 반영 (#46) | `feat/agent-queue` | 0.18.0 |
| v1.0.0 릴리스: QA, 보안 점검, README, 태그 | `chore/release-1.0.0` | 1.0.0, tag `v1.0.0` |

Each stage has its own plan under `docs/superpowers/plans/`.

## Per-PR loop

1. `git switch main && git pull --ff-only`, then `git switch -c <type>/<slug>`.
2. Do the work.
3. Run the tests in all four places: `npm test` in `hub`, `collector` and `frontend`,
   `node --test` in `shared`.
4. Review the branch diff with `/code-review`. Address findings.
5. `git push -u origin <type>/<slug>` → `gh pr create --base main`, with `Refs #<issue>` or
   `Closes #<issue>` in the body.
6. Squash-merge once review is clean.

Squash is the default. The exception is a PR that brings in a long-lived branch whose
commits are worth keeping (`feature/v1-implementation`): that one uses a merge commit.

## Commit convention

[Conventional Commits](https://www.conventionalcommits.org):

```
<type>(<scope>): <imperative subject, <=72 chars>

<what changed and why — not how>
```

- **types**: feat, fix, refactor, docs, test, chore, perf
- **scope**: optional, a module (`hub`, `auth`, `pty`, `pwa`, `collector`)
- Example: `feat(hub): keep agent sessions across restarts`

The per-commit log under `docs/git/commit-logs/` is retired. Issues and PRs carry that
context now. The existing files stay as a record.

## Versioning

- `VERSION` file at repo root holds the current semver.
- **Bump `minor` once per stage, in the stage's last PR** (a docs-only follow-up does not
  count). The table above lists the value each stage lands on. Other PRs leave `VERSION`
  alone.
- `1.0.0` is cut by the release issue's PR and tagged `v1.0.0`.

## Secrets

Never commit secrets — the repo is public. All config comes from environment variables;
`.env.example` is the tracked template and `.env` is gitignored. Device hosts / keys live in
`devices.json` (gitignored); `devices.example.json` shows the shape.
