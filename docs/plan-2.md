# Night Crew, round 2: deeper Omega use

Status: approved 18 December 2026. Builds on [design.md](design.md) and [plan.md](plan.md); their Global constraints still hold.

## Why

The hackathon scores Omega on: agents with clear roles that hand work to each other, progress saved properly, no finished work repeated after a restart, and a long unattended run with a readable log. Round 1 used Omega only as a checkpointed step runner; Tirion was started by our own code, and the Scout forgot everything between passes, so it asked Tirion about the same 17 risky issues every 30 minutes. The first 6-hour run also showed: nine near-identical one-line pull requests, eight of them in one file (they would conflict on merge), and drops explained only as "no change made".

## Goals

1. Tirion runs as an Omega-supervised worker (Omega recipe 52).
2. The crew remembers across passes and shifts, in an Omega memory store.
3. Same-kind issues in one file are fixed together, in one pull request.
4. Every drop and skip says why, in Tirion's words.
5. The two open SonarQube notes are fixed, and the README explains what Omega does.

Non-goals: Omega's scheduler, Omega's own AI agents (they need a paid API key, and Tirion does all AI work), merging pull requests, a new target repo.

Anti-goals: anything that weakens the safety rules (never merge, only `night/*` branches, protected paths, checks, reviewer, SonarQube gate); a memory that hides an issue forever when SonarQube changes it.

## Verified facts

- `SubagentSupervisor`, `FileSubagentSessionStore`, `createShellSubagentProfile`, `LocalSandbox` (`@future-agi/omega-core` 1.4.2) and `FileMemoryStore` (`@future-agi/omega-memory` 1.4.2, already installed) exist.
- A spike ran `tirion --mode ask --format result-json` under the supervisor with `LocalSandbox({ mode: "local", root, inheritEnv: false })`, the prompt sent as the session's `task` (on stdin), and the profile's `env` set to `USERPROFILE, APPDATA, LOCALAPPDATA, SystemRoot, ProgramData, ProgramFiles, USERNAME, COMPUTERNAME, PATHEXT, ComSpec`. Tirion found the Claude Code sign-in and answered. The supervisor's session file is encrypted by Omega.
- A session's `task` must be non-empty, or the store cannot read the record back.
- `supervisor.wait(id)` resolves with status `succeeded`, `failed`, `timed_out` or `cancelled`; a failed run is a status, not an exception. `result` has `exitCode`, `stdout`, `stderr`, `timedOut`.

## Task 1: Tirion as a supervised Omega worker, and drops that say why

**Files:** create `src/worker.ts`; modify `src/tirion.ts`, `src/steps/step.ts`, `src/steps/fixer.ts`, `src/shift.ts`, `src/main.ts`; tests.

- `src/worker.ts` exports `type TirionWorker = (request: { prompt: string; cwd: string; args: string[]; timeoutMs: number; label: string }) => Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }>` and `createTirionWorker(sessionsFile: string): { worker: TirionWorker; sweep(): Promise<number>; dispose(): void }`.
  - One `SubagentSupervisor` with a `FileSubagentSessionStore(sessionsFile)`. Each call starts a session with a profile made by `createShellSubagentProfile` (command: the absolute path of `tirion.exe`, found on PATH at start; args from the request; env: the variables listed above that are set, plus `PATH`), a `LocalSandbox` rooted at `cwd` with `inheritEnv: false`, the prompt as `task`, and `metadata: { label }` (label is `<passId> <step>`).
  - `sweep()` calls `supervisor.sweepStaleSessions(...)` and returns how many sessions it closed: sessions left running by a killed crew.
- `askTirion(worker: TirionWorker, request)` replaces `askTirion(run, request)`. It no longer writes a prompt file or passes `--prompt`. Everything else stays: `--format result-json`, `--mode ask` when read-only, UsageLimitError, ProviderError and TirionError rules on the last 2000 characters of stdout then stderr.
- `Deps` gains `worker: TirionWorker`; `run` stays for git, gh and checks. `ask(deps, prompt, readOnly, label)` passes `label`.
- At shift start, `runShift` calls `sweep()` and logs `shift/swept` with the count when it is above 0. `main.ts` creates the worker with `state/tirion-sessions.json` and disposes it when the shift ends.
- When the Fixer's Tirion run leaves no change, the reason is `no change made: ` followed by Tirion's `final_text`, cut by `shortReason`.

**Tests:** a fake worker in `test/helpers.ts` replaces the faked `tirion` command. New: the prompt goes to the worker, not to a file or argument; read-only adds `--mode ask`; a limit in stderr still throws UsageLimitError; "no change made" carries Tirion's text. A test of `createTirionWorker` with a stand-in command (`process.execPath` running a short script that echoes stdin as result JSON) proves the session is saved, the prompt arrives on stdin, and a variable not listed (set one in the test) does not reach the worker.

## Task 2: Memory across passes and shifts

**Files:** create `src/memory.ts`; modify `src/steps/scout.ts`, `src/steps/fixer.ts`, `src/workflow.ts` (record), `src/report.ts`; tests.

- `src/memory.ts` exports `class CrewMemory` over Omega's `InMemoryMemoryStore`, kept in `state/memory-<repo name>.json` (`FileMemoryStore` locks with a symlink, which Windows refuses without Developer Mode). `static async open(file)` restores the file with `restoreSnapshot` when it exists; a file that exists but cannot be read or restored is an error naming it. `remember(note: Note)` puts the note, then writes `exportSnapshot()` to `<file>.tmp` and renames it over the file; `notes(): Note[]`. `type Note = { kind: "skipped" | "finished"; key: string; rule: string; file: string; line: number | null; message: string; reason: string; outcome?: "passed" | "dropped"; at: string }`. A kill never leaves half a file or loses an older note.
- Scout: an issue is already handled when memory has a `finished` note for its key (in addition to today's branch check). An issue is remembered as risky when memory has a `skipped` note for its key with the same `rule`, `line` and `message`; it is not sent to Tirion again. A changed issue is judged again. Every new skip is remembered. Scout's closing log detail adds `; remembered <n> risky` when n > 0.
- Scout's prompt adds: before calling an issue risky, open its file at its line; give the reason in one sentence.
- Record step: remembers a `finished` note for the pass's issue and each related issue (Task 3).
- Fixer: when memory holds a `finished` note with outcome `dropped` for this key, its reason goes into the prompt as an earlier attempt.
- Report: "Skipped as too risky" lists new skips only. A line under the counts says `Remembered <n> risky issues from earlier passes and did not ask about them again.` when the log shows any.

**Tests:** a remembered skip is not sent to Tirion; the same issue with a changed line is; a finished note blocks an issue with no branch; notes survive a new `CrewMemory` on the same file; a skip is remembered once.

## Task 3: Same-kind issues in one file, one pull request

**Files:** modify `src/types.ts`, `src/steps/scout.ts`, `src/steps/fixer.ts`, `src/steps/reviewer.ts`, `src/steps/gatekeeper.ts`, `src/workflow.ts`, `src/report.ts`; tests.

- `Pass` gains `related: Issue[]`; a checkpoint without it reads as `[]`.
- After Scout picks an issue, `related` is every other candidate with the same `rule` and `file` that is not handled and not remembered risky, at most 9, in line order. Scout logs them.
- The Fixer prompt lists the chosen issue and the related ones and says to fix all of them, each without changing behaviour. The Reviewer prompt does the same. The commit and pull request title read `Fix <n> SonarQube <rule> issues in <file>` when n > 1.
- Record detail stays `<key>: <reason or URL>` for the chosen issue, followed by ` (+<n> related)` when n > 0; the report parses it.

**Tests:** three `S7773` issues in `src/utils.ts` and one in another file produce one pass with two related; the PR title says 3; all three keys are finished in memory after the pass; a related issue remembered as risky is left out.

## Task 4: SonarQube notes and README

- `typescript:S8707` at `src/config.ts:17` and `src/log.ts:46` (path traversal from command-line arguments): resolve `--config` and `--report` against the crew folder and refuse a path outside it, with a message that names it.
- README: a "How Night Crew uses Omega" section (workflow and checkpoints, supervised Tirion sessions and the stale-session sweep, memory) and the grouped pull requests.

## Verification

After each task: `npm run typecheck`, `npm test`, a review of the diff, a push, and SonarQube's gate on `main`. Then a real trial on `json-2-csv`: a pass under the supervisor, a remembered skip on the next pass, and a kill mid-step followed by a restart that sweeps the stale session.
