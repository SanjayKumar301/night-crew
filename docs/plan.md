# Night Crew Implementation Plan

**Goal:** Agents that fix one SonarQube issue at a time overnight, survive being killed, and leave checked pull requests and an honest report.

**Architecture:** One Omega workflow handles one issue ("a pass"). Its steps are a straight line of tool steps that each take and return a `Pass`; a step does nothing when the pass no longer needs it. A loop runs passes until the shift ends. Omega checkpoints go to disk after every step.

**Tech stack:** Node 22.18+, TypeScript run directly by Node (no build step), `node:test`, `@future-agi/omega-core`. Dev only: `typescript`, `@types/node`.

**Spec:** [design.md](design.md)

## Global constraints

- Tirion writes the project code.
- Import Omega only from `@future-agi/omega-core`, never the `@omega` scope.
- ES modules; imports of local files end in `.ts`; only erasable TypeScript syntax (no enums, no parameter properties).
- No secrets in the repo. `.env` is ignored; `.env.example` lists names only.
- The crew never merges, and pushes only `night/*` branches to the configured fork.
- Anything that calls a process, the network or the clock is passed in, so tests need none of them.
- `npm run typecheck` and `npm test` pass before every commit.

## Review focus

1. Killed between `git push` and opening the pull request: the restart opens exactly one. (Task 4)
2. Claude limit reached mid-fix: the crew waits, and the issue keeps its attempt. (Tasks 2, 6)
3. Tirion succeeds but changes nothing: counts as a failed attempt, never as a fix. (Task 4)
4. Half-written last log line after a kill: the log still reads. (Task 1)
5. SonarQube never reports on a pull request: the issue is dropped as "no result", never passed. (Tasks 3, 4)

## Shared types (`src/types.ts`)

```ts
export type Issue = { key: string; rule: string; severity: string; message: string; file: string; line: number | null };
export type PassStatus = "active" | "retry" | "passed" | "dropped" | "idle";
export type Pass = {
  id: string; status: PassStatus; attempt: 1 | 2; issue: Issue | null;
  skipped: { key: string; reason: string }[];
  branch: string | null; reason: string | null; prNumber: number | null; prUrl: string | null;
};
export type LogEntry = { at: string; passId: string | null; step: string; event: string; detail?: string };
```

`attempt` starts at 1. A failed check on attempt 1 gives `retry`; on attempt 2 it gives `dropped`.

---

### Task 1: Project setup, config and log

**Files:** create `package.json`, `tsconfig.json`, `.env.example`, `crew.config.json`, `src/types.ts`, `src/config.ts`, `src/log.ts`; test `test/config.test.ts`, `test/log.test.ts`.

**Produces:**
- `loadConfig(path: string): Config` where `Config = { repo: string; baseBranch: string; workdir: string; sonarProject: string; sonarUrl: string; checks: string[][]; protectedPaths: string[]; minutesBetweenPasses: number; shiftHours: number; tirionTimeoutMinutes: number }`
- `class ShiftLog { constructor(file: string, now?: () => Date); append(entry: Omit<LogEntry, "at">): LogEntry; read(): LogEntry[] }`

- [ ] Tests, then code:
  - a valid file loads; a missing or wrongly typed field throws an error naming that field
  - `shiftHours` defaults to 8, `minutesBetweenPasses` to 30, `tirionTimeoutMinutes` to 20
  - `append` creates the folder, writes one JSON line and stamps `at` in ISO format from `now`
  - `read` on a missing file returns `[]`
  - `read` skips a cut-off last line and returns every complete entry before it
- [ ] Scripts: `test` = `node --test "test/**/*.test.ts"`, `typecheck` = `tsc --noEmit`
- [ ] Commit: `Set up project, config and shift log`

### Task 2: Running commands and Tirion

**Files:** create `src/command.ts`, `src/tirion.ts`; tests alongside in `test/`.

**Produces:**
- `type Run = (command: string, args: string[], options: { cwd: string; timeoutMs: number }) => Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }>`
- `runCommand: Run`, never through a shell except `npm` on Windows
- `askTirion(run: Run, request: { prompt: string; cwd: string; readOnly: boolean; timeoutMs: number }): Promise<{ text: string; sessionId: string | null }>`
- `class UsageLimitError extends Error`, `class TirionError extends Error`

- [ ] Tests, then code:
  - a timed-out command is killed and reports `timedOut: true`
  - the prompt is passed as `--prompt @<temporary file>`, and the file is deleted afterwards
  - `--format result-json` is always passed; `--mode ask` only when `readOnly`
  - `final_text` and `session_id` are returned from the JSON
  - failure text that mentions a usage limit, rate limit or exit code 75 throws `UsageLimitError`; other failures throw `TirionError`
- [ ] Commit: `Run Tirion as a worker`

### Task 3: SonarQube and GitHub

**Files:** create `src/sonar.ts`, `src/github.ts`; tests alongside.

**Produces:**
- `listOpenIssues(fetcher: typeof fetch, config: Config): Promise<Issue[]>` (`/api/issues/search`, all pages)
- `pullRequestGate(fetcher, config, prNumber: number, sha: string): Promise<"passed" | "failed" | "pending">` (`/api/project_pull_requests/list`; `sha` is the pushed commit's full sha)
- `findPullRequest(run: Run, config, branch): Promise<{ number: number; url: string } | null>`
- `openPullRequest(run, config, { branch, title, body })`, `closePullRequest(run, config, number, comment)`

- [ ] Tests, then code:
  - the component prefix is removed from `file`
  - an absent pull request, another commit's sha, or a missing or `NONE` status is `pending`; `OK` is `passed`, `ERROR` is `failed`; any other status or HTTP error throws
  - every `gh` call names `--repo <config.repo>`, so it can never reach the original project
- [ ] Commit: `Read SonarQube results and manage pull requests`

### Task 4: The crew's steps

**Files:** create `src/steps/{scout,fixer,checker,reviewer,gatekeeper}.ts`, `src/git.ts`; tests use a temporary git repo.

**Produces:** each step is `(pass: Pass, deps: Deps) => Promise<Pass>`, with `Deps = { config; log; run; fetcher; now; sleep }`. Branch name: `night/<issue.key>`.

- [ ] Tests, then code:
  - Scout picks only a key that SonarQube returned; an invented key becomes `idle`. Issues already tried, found by branch or log, are excluded
  - Fixer starts from a clean `baseBranch`; if the branch already has this attempt's commit it does not call Tirion again
  - Fixer with no changed files gives `retry`, reason `no change made`
  - Checker rejects a change under `protectedPaths`, then runs every command in `checks`
  - Reviewer needs the exact first word `APPROVE`; anything else is a rejection
  - Gatekeeper reuses an existing pull request; a pending gate after 20 minutes is a drop with reason `no SonarQube result`
  - every step returns the pass unchanged when its status does not call for that step
- [ ] Commit: `Add scout, fixer, checker, reviewer and gatekeeper`

### Task 5: Omega workflow and crash recovery

**Files:** create `src/workflow.ts`, `src/checkpoint.ts`; test `test/crash.test.ts`.

**Produces:** `runPass(deps, checkpointFile): Promise<Pass>`, which resumes `checkpointFile` if it exists and deletes it when the pass ends.

Steps: `scout, fix1, check1, review1, gate1, fix2, check2, review2, gate2, record`.

- [ ] Test: a child process is killed during `review1`; a second process finishes the pass; `scout` and `fix1` ran once, `review1` twice
- [ ] Test: a checkpoint is written to a temporary file, then renamed
- [ ] Commit: `Run the crew on Omega with crash recovery`

### Task 6: The shift and the morning report

**Files:** create `src/shift.ts`, `src/report.ts`, `src/main.ts`; tests alongside.

**Produces:** `runShift(deps): Promise<void>`, `buildReport(entries: LogEntry[]): string`; `npm start`, `npm run report`. Here `deps` is `Deps` plus `{ checkpointFile; reportFile; every }`, where `every(ms, task)` is the timer and returns its stop function. The workflow's input, and so the checkpoint, also holds `repo`, so that another target's shift refuses it.

- [ ] Tests, then code (fake clock):
  - a shift ends after `shiftHours`, counted from its first log entry, including after a restart
  - `UsageLimitError` logs `waiting for Claude limit`, sleeps 15 minutes and resumes the same checkpoint
  - no safe issues: logs it and looks again at the next pass time
  - a "still running" line is logged at least every 10 minutes
  - the report lists fixed, dropped, skipped with reasons, and every stop and resume, and contains nothing that is not in the log
- [ ] Commit: `Add the night shift loop and morning report`

### Task 7: First real pass

- [ ] Both projects imported in SonarQube Cloud; Vortex connected in Tirion
- [ ] One real pass on the fork, then the pull-the-plug test by closing the terminal
- [ ] README: what it does, setup, how to run, the crash test, and the tools used, including Claude Code
- [ ] Commit, push, confirm the quality gate passes on `main`
