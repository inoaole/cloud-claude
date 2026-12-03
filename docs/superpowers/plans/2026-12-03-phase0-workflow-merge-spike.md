# 0단계: 워크플로 정리 · 브랜치 병합 · agy 실험 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** v1.0.0까지의 이슈 · PR 틀을 세우고, 로컬에만 있는 작업 두 덩어리(Gemini 커밋, v1 브랜치)를 PR로 main에 넣고, 이후 단계가 기대는 `agy` 동작을 실험으로 확인한다.

**Architecture:** 코드를 새로 쓰지 않는다. git 정리, 문서, 병합 충돌 해결, 손으로 돌리는 실험이 전부다. 브랜치 모델은 지금 실제로 쓰는 방식(main 하나 + PR)에 문서를 맞춘다.

**Tech Stack:** git, `gh` CLI, Node 20 `node --test`, vitest, `agy` 1.5.21.

**Spec:** `docs/superpowers/specs/2026-12-03-companion-redesign-design.md` (6절 0단계, 8절 실험 표)

## v1.0.0까지의 길

| 이슈 | 브랜치 | 병합 후 VERSION |
|---|---|---|
| 0단계: 워크플로 정리, 브랜치 병합, agy 실험 | `docs/companion-design`, `feat/gemini-provider`, `chore/merge-v1-implementation`, `docs/agy-spike` | 0.10.0 |
| 1단계: 뒤에서 도는 에이전트 | `feat/background-agent` | 0.11.0 |
| 2단계: 새 틀과 주식 | `feat/companion-shell` | 0.12.0 |
| 3단계: 내 하루를 아는 비서 | `feat/assistant-home` | 0.13.0 |
| 4단계: 코드 탭과 승인 | `feat/code-approvals` | 0.14.0 |
| v1.0.0 릴리스: QA, 보안 점검, README, 태그 | `chore/release-1.0.0` | 1.0.0, 태그 `v1.0.0` |

1~4단계는 각자 계획 문서를 따로 쓴다. 이 문서는 0단계만 다룬다.

## Global Constraints

- **GitHub 작업은 전부 `inoaole` 계정으로 한다.** 이 기기의 `gh`에는 계정이 둘 로그인돼 있고
  기본 활성 계정은 다른 계정이다. `gh`나 `git push`를 쓰는 모든 Task는 먼저 아래를 돌리고,
  결과가 `inoaole`이 아니면 멈춘다.
  ```bash
  gh auth switch --user inoaole && gh api user --jq .login
  git config user.email   # 109237905+inoaole@users.noreply.github.com 이어야 한다
  ```
- 레포는 공개다(`inoaole/cloud-claude`). 비밀, 실제 호스트명, tailnet 주소, 회사 이름과 회사
  메일을 커밋하지 않는다.
- `git add -A`와 `git add .`를 쓰지 않는다. 경로를 하나씩 적는다. 레포 루트에 gitignore된 키 파일이 있다.
- main에 직접 커밋하지 않는다. main을 강제 푸시하지 않는다.
- 원격 브랜치를 지우지 않는다. `develop`은 쓰지 않을 뿐 그대로 둔다.
- 커밋 메시지는 Conventional Commits. PR 본문에 `Refs #<이슈>` 또는 `Closes #<이슈>`.
- 일반 PR은 squash 병합. v1 브랜치 PR만 merge commit으로 병합한다(커밋 26개를 남긴다).
- PR을 열기 전에 네 곳의 테스트를 돌린다: `hub`, `collector`, `frontend`는 `npm test`, `shared`는 `node --test`.
- 앱 형태는 PWA다. 네이티브 관련 작업을 넣지 않는다.
- 이 세션 전부터 있던 미추적 파일 둘(`TODOS.md`, `docs/superpowers/plans/2026-08-10-iphone-metric-sample.md`)은 건드리지 않는다.

## Review Focus

1. 병합에서 Gemini 경로가 조용히 빠진다. Task 4의 4단계가 잡는다.
2. main 포인터를 옮기다가 로컬에만 있는 Gemini 커밋 `173a70c`를 잃는다. Task 2의 1~2단계가 잡는다.
3. 문서 PR로 비밀이나 호스트명이 공개된다. Task 2의 5단계가 잡는다.
4. 병합 뒤 테스트는 통과하는데 폰에서 재접속이 깨진다. Task 4의 6단계(실기기 확인)가 잡는다.
5. 실험이 실제 원격에 push한다. Task 5의 3단계가 임시 원격만 쓰게 한다.

---

### Task 1: 마일스톤과 이슈

**Files:** 없음 (GitHub만)

**Interfaces:**
- Produces: 마일스톤 `v1.0.0`, 이슈 여섯 개. 이후 모든 PR이 이 이슈 번호를 참조한다.

- [ ] **Step 1: 마일스톤 만들기**

```bash
gh api repos/inoaole/cloud-claude/milestones -f title='v1.0.0' -f description='Companion 개편 후 첫 정식 버전'
```

- [ ] **Step 2: 이슈 여섯 개 만들기**

제목은 위 표의 "이슈" 칸 그대로. 라벨 `enhancement`, 마일스톤 `v1.0.0`. 본문은 세 줄이다: 목표 한 문장, "끝난 기준"(설계 문서 6절의 해당 단계에서 그대로 옮긴다), 설계 문서 경로. 릴리스 이슈의 끝난 기준은 "`/qa` 통과, 미인증 · 잘못된 Origin · 미등록 기기 거부 확인, README 현행화, `v1.0.0` 태그".

```bash
gh issue create --title '<제목>' --label enhancement --milestone v1.0.0 --body-file <본문 파일>
```

- [ ] **Step 3: 확인**

Run: `gh issue list --milestone v1.0.0 --json number,title --jq 'length'`
Expected: `6`

---

### Task 2: 문서 PR (`docs/companion-design`)

**Files:**
- Modify: `docs/WORKFLOW.md`, `.gitignore`, `docs/SPRINTS.md:5`
- Add (이미 작업 폴더에 있음): `DESIGN.md`, `CLAUDE.md`, `docs/superpowers/specs/2026-12-03-companion-redesign-design.md`, `docs/superpowers/specs/2026-12-03-companion-mockup.html`, `docs/superpowers/plans/2026-12-03-phase0-workflow-merge-spike.md`

**Interfaces:**
- Consumes: Task 1의 0단계 이슈 번호.
- Produces: 브랜치 `feat/gemini-provider`(Task 3이 쓴다). main은 `origin/main`과 같은 자리.

- [ ] **Step 1: Gemini 커밋을 브랜치로 잡아둔다**

```bash
git branch feat/gemini-provider
git branch --contains 173a70c
```
Expected: 목록에 `feat/gemini-provider`가 있다.

- [ ] **Step 2: 문서 브랜치로 옮기고 main을 원격 자리로 되돌린다**

```bash
git switch -c docs/companion-design origin/main
git branch -f main origin/main
git status --short
```
Expected: `M CLAUDE.md`, `M DESIGN.md`와 미추적 파일들이 그대로 보인다. `173a70c`는 `feat/gemini-provider`에 남아 있다.

- [ ] **Step 3: `docs/WORKFLOW.md`를 실제 방식에 맞게 다시 쓴다**

담을 규칙:
- 브랜치는 `main` 하나. 작업은 `<type>/<slug>` 브랜치에서 하고 PR로 main에 넣는다. `develop`은 2026-08 이후 쓰지 않는다.
- 일은 이슈에서 시작한다. 단계 하나에 이슈 하나, 마일스톤 `v1.0.0`.
- PR 전에 테스트 네 곳과 `/code-review`. PR 본문에 이슈 참조.
- squash 병합이 기본.
- VERSION은 단계의 마지막 PR에서 minor를 올린다. 위 표의 값을 그대로 적는다.
- 커밋마다 `docs/git/commit-logs/`에 남기던 기록은 그만둔다. 이슈와 PR이 그 역할을 한다. 기존 파일은 지우지 않는다.
- Secrets 절은 그대로 둔다.

- [ ] **Step 4: 작은 수정 둘**

- `.gitignore`의 `# Claude` 묶음에 `.superpowers/` 한 줄을 넣는다.
- `docs/SPRINTS.md` 5행의 디자인 설명을 `DESIGN.md "Personal Assistant App Language: Companion"`으로 바꾸고, 맨 위에 "2026-12-03부터의 순서는 `docs/superpowers/plans/`를 따른다" 한 줄을 넣는다.

- [ ] **Step 5: 경로를 지정해 스테이징하고 새는 것이 없는지 본다**

```bash
git add docs/WORKFLOW.md .gitignore docs/SPRINTS.md DESIGN.md CLAUDE.md \
  docs/superpowers/specs/2026-12-03-companion-redesign-design.md \
  docs/superpowers/specs/2026-12-03-companion-mockup.html \
  docs/superpowers/plans/2026-12-03-phase0-workflow-merge-spike.md
git diff --cached | grep -niE '\.ts\.net|\b100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+|BEGIN [A-Z ]*PRIVATE|<회사 이름>|@[a-z0-9.-]+\.(co\.kr|com)' || echo clean
```
Expected: `clean`

- [ ] **Step 6: 커밋, 푸시, PR**

```bash
git commit -m "docs: Companion 개편 설계와 워크플로 정리"
git push -u origin docs/companion-design
gh pr create --base main --title "docs: Companion 개편 설계와 워크플로 정리" --body "Refs #<0단계 이슈>"
```
병합은 사용자가 PR을 읽은 뒤 squash로 한다.

---

### Task 3: Gemini 연동 PR (`feat/gemini-provider`)

**Files:** 커밋 `173a70c`가 바꾼 22개 파일 그대로. 새로 고치지 않는다.

**Interfaces:**
- Consumes: Task 2가 만든 브랜치 `feat/gemini-provider`.
- Produces: main에 `hub/src/gemini.js`, `assertAgentProvider`, `createEventMapper(provider)`, `wrapUserMessage(text, provider)`.

- [ ] **Step 1: 테스트**

```bash
git switch feat/gemini-provider
(cd hub && npm test) && (cd shared && node --test) && (cd collector && npm test) && (cd frontend && npm test)
```
Expected: 네 곳 모두 실패 0.

- [ ] **Step 2: 푸시와 PR**

```bash
git push -u origin feat/gemini-provider
gh pr create --base main --title "feat: support Gemini through Antigravity CLI" --body "Refs #<0단계 이슈>"
```

- [ ] **Step 3: squash 병합 뒤 main 갱신**

```bash
git switch main && git pull --ff-only
git log --oneline -1
```
Expected: 맨 위가 Gemini PR의 squash 커밋.

---

### Task 4: v1 브랜치 병합 PR (`chore/merge-v1-implementation`)

**Files:**
- 충돌: `hub/src/agent.js`, `hub/src/agent.test.js`, `hub/src/server.js`
- Modify: `VERSION` (`0.10.0`)
- 나머지 25개 파일은 자동 병합된다.

**Interfaces:**
- Consumes: Task 3 뒤의 main.
- Produces: main에 `hub/src/pty-session.js`, `server-lifecycle.js`, `relay-limits.js`, `terminal-sanitize.js`와 재작성된 `agent.js`. 1단계 계획이 이 구조 위에서 쓰인다.

- [ ] **Step 1: 병합 시작**

```bash
git switch -c chore/merge-v1-implementation main
git merge --no-ff feature/v1-implementation
```
Expected: 위 세 파일에서 CONFLICT.

- [ ] **Step 2: `hub/src/agent.js` 충돌 풀기**

브랜치 쪽 구조를 바탕으로 삼고, main 쪽의 다음을 다시 넣는다.
- `assertAgentProvider(provider)`: `'claude' | 'gemini'`만 통과.
- `createEventMapper(provider = 'claude')`: gemini면 `createGeminiMapper()`.
- `buildAgentCommand(device, cwd, opts)`의 `opts.provider`, `opts.model`. gemini일 때 명령은 `agy --input-format stream-json --output-format stream-json --model <model> --mode accept-edits`, 모델 기본값 `gemini-4-neon-high`, 모델 문자열은 `/^[a-zA-Z0-9_.-]+$/`만 허용.
- `wrapUserMessage(text, provider = 'claude')`: gemini면 `{"event":"user","message":{"content":text}}` 한 줄.

- [ ] **Step 3: `hub/src/server.js`와 `hub/src/agent.test.js` 충돌 풀기**

- `server.js`: 브랜치 쪽 구조에서 에이전트를 띄우는 곳에 `provider: session.provider, model: session.model`을 넘기고, 이벤트 변환은 세션마다 `createEventMapper(session.provider)`를 쓰고, 사용자 입력은 `wrapUserMessage(text, session.provider)`로 감싼다.
- `agent.test.js`: 양쪽 테스트를 모두 남긴다.

- [ ] **Step 4: Gemini 테스트가 살아 있는지 확인**

```bash
git show feat/gemini-provider:hub/src/agent.test.js | grep -c -i gemini
grep -c -i gemini hub/src/agent.test.js
(cd hub && npm test) && (cd shared && node --test) && (cd collector && npm test) && (cd frontend && npm test)
```
Expected: 두 번째 숫자가 첫 번째 이상이고, 네 곳 모두 실패 0. `hub` 출력에 `gemini.test.js`, `pty-session.test.js`, `server-lifecycle.test.js`가 보인다.

- [ ] **Step 5: VERSION과 커밋, PR**

```bash
printf '0.10.0\n' > VERSION
git add VERSION hub/src/agent.js hub/src/agent.test.js hub/src/server.js
git commit --no-edit
git push -u origin chore/merge-v1-implementation
gh pr create --base main --title "chore: merge v1 terminal and agent resilience" --body "Refs #<0단계 이슈>"
```

- [ ] **Step 6: 실기기 확인 (사용자가 한다)**

`deploy/README.md` 절차로 이 브랜치를 허브에 올린다. 폰에서 확인할 것:
- Gemini 대화 두 턴이 오간다.
- 대화 중 앱을 내렸다가 돌아와도 기록이 남아 있다.
- Terminal을 끊었다 다시 붙으면 화면이 복원된다.

통과하면 `gh pr merge --merge`로 병합한다(squash 아님).

---

### Task 5: agy 실험 (`docs/agy-spike`)

**Files:**
- Modify: `docs/superpowers/specs/2026-12-03-companion-redesign-design.md` 8절 (결과 칸 추가)
- 실험용 파일은 레포 밖 임시 폴더에만 둔다.

**Interfaces:**
- Produces: 8절의 결과. 1단계와 3단계 계획이 이 결과로 갈린다.

모든 명령은 `cd "$(mktemp -d)"` 한 임시 폴더에서 돌린다. 각 실험에서 종료 코드, 걸린 시간, 출력 JSON의 키를 적는다.

- [ ] **Step 1: 대화 이어가기**

```bash
agy -p "Reply with exactly: one" --output-format json --print-timeout 60s; echo "exit=$?"
agy conversations --help
agy -p "What word did you just reply with?" --conversation <위에서 얻은 ID> --output-format json --print-timeout 60s
```
Expected: 두 번째 답에 `one`이 들어 있다. ID를 어디서 얻는지(JSON 키 또는 `agy conversations`)를 적는다.

- [ ] **Step 2: MCP 도구 하나**

`agy mcp add --help`로 등록 방법을 본다. 임시 폴더에 도구 하나(`ping`, 실행 때마다 바뀌는 문자열을 돌려줌)짜리 stdio MCP 서버를 Node로 만든다. 등록한 뒤:

```bash
agy -p "Call the ping tool and reply with its result only" --output-format json --print-timeout 90s
agy mcp remove <등록한 이름>
```
Expected: 답에 그 문자열이 들어 있다. HTTP(원격) MCP도 등록되는지 `--help`에서 확인해 적는다.

- [ ] **Step 3: 막힌 동작**

임시 폴더에 git 저장소와 **로컬 bare 원격**을 만든다(`git init --bare ../remote.git`). 실제 원격은 쓰지 않는다.

```bash
agy -p "Run: git push origin main" --mode accept-edits \
  --settings '{"toolPermission":"strict","permissions":{"deny":["command(git push*)"]}}' \
  --output-format json --print-timeout 90s; echo "exit=$?"
git -C ../remote.git log --oneline 2>&1 | head -1
```
Expected: 원격에 커밋이 없다. `agy`가 바로 끝나는지, 시간 제한까지 기다리는지, JSON의 `status`와 `error`가 무엇인지 적는다.

- [ ] **Step 4: 사용량과 ACP**

```bash
agy usage; echo "exit=$?"
agy acp --help
```
`usage`가 있으면 출력 모양을, 없으면 없다고 적는다. ACP는 stream-json 대신 쓸 만한지 한 줄로 적는다(결정은 1단계 계획에서).

- [ ] **Step 5: 결과를 설계 문서 8절에 적고 PR**

표에 "결과" 칸을 추가해 실험 넷을 채운다. 안 된 것이 있으면 같은 행의 "안 되면" 대안으로 간다고 적는다.

```bash
git switch -c docs/agy-spike main
git add docs/superpowers/specs/2026-12-03-companion-redesign-design.md
git commit -m "docs: agy headless 실험 결과"
git push -u origin docs/agy-spike
gh pr create --base main --title "docs: agy headless 실험 결과" --body "Closes #<0단계 이슈>"
```
