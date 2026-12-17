# Night Crew: design

Status: approved 17 December 2026.

## What it is and why

A small team of AI agents that works through a project's SonarQube issues overnight. In the morning you get a short report and a few pull requests, each already checked, that you can merge or reject.

It is our Night Shift entry. It aims at the judges' "Best" tier: every code change goes through Tirion, and nothing is offered for merging until SonarQube passes it.

## Goals

- Run unattended for at least 6 hours, with a timestamped log.
- Survive being killed mid-job, without repeating finished work or opening duplicate pull requests.
- Only offer fixes that pass SonarQube, the project's own tests and a separate review.
- Report honestly, including what failed or was skipped.

## Non-goals

- No web dashboard or multi-user features.
- No merging: a person always does that.
- No pull requests to the original open-source projects, only inside our forks.

## It has failed if

- A fix changes behaviour and the crew still presents it as safe.
- Tests are edited or deleted to make a fix pass.
- The log or report claims something that did not happen.

## Two kinds of repo

| Repo | Purpose |
|---|---|
| `night-crew` (new, public, MIT) | Our submission: the crew's code, run logs, README. Connected to SonarQube; its main branch must pass the gate. |
| Target forks | What the crew practises on. First `mrodrig/json-2-csv`, then `nadeesha/ts-prune` if issues run out. Both are MIT-licensed TypeScript with existing tests. |

## The crew

TypeScript on Node 22, run by one Omega workflow. One pass handles one issue.

| # | Step | Done by | What happens |
|---|---|---|---|
| 1 | Scout | Tirion, read-only | Reads open SonarQube issues, picks one safe issue, records why others were skipped |
| 2 | Fixer | Tirion | Fixes that issue on branch `night/<issue-key>` |
| 3 | Checker | plain code | Runs the target's tests and lint; rejects any change to test files |
| 4 | Reviewer | Tirion, read-only, fresh session | Sees the issue and the diff; rejects behaviour changes |
| 5 | Gatekeeper | plain code | Pushes, opens a pull request, waits for SonarQube's result |
| 6 | Reporter | plain code | Records the outcome and updates the morning report |

A failure at step 3, 4 or 5 goes back to the Fixer once, with the reason. A second failure drops the issue, closes its pull request if one exists, and logs why.

Tirion is called as `tirion --prompt ... --format result-json` and runs on the Claude Pro plan through Claude Code.

## Crash safety

- Omega's checkpoint is written to disk after every step, before the next one starts.
- On start, the program resumes an unfinished checkpoint if there is one.
- Omega runs the interrupted step again, so each step first looks for its own earlier work: an existing branch, commit or pull request for that issue key.

## Pace and limits

- About one issue every 30 minutes, adjustable.
- If the Claude limit is reached, the crew logs it, waits and retries. It does not count this as a failed fix.
- When no safe issues are left it says so and re-checks periodically. It never invents work to fill the time.
- Every Tirion call has a time limit.

## Log and morning report

- `runs/<date>.jsonl`: one timestamped line per step, plus a regular "still running" line.
- `runs/<date>-report.md`: fixed, dropped, skipped with reasons, interruptions, and what needs you. Built from the log, so it cannot claim more than the log shows.

## Safety

- Secrets live only in `.env`, which git ignores. `.env.example` lists the names.
- The crew can push only to `night/*` branches in the configured forks.

## Approaches considered

1. **Omega runs the workflow; Tirion does all the AI work (chosen).** Strongest use of both tools, and it works with the Pro plan.
2. **Omega's own built-in agents do the thinking.** They need a paid API key, which we don't have.
3. **A simple script on a timer.** Easier, but it barely uses Omega and we would have to write crash recovery ourselves.

## To verify first

| Unknown | If it fails |
|---|---|
| SonarQube's free automatic analysis covers pull requests in a fork | Run the SonarQube scan from GitHub Actions |
| `json-2-csv` has enough suitable issues for 6 hours | Add `ts-prune` as a second target |
| Tirion's own SonarQube check (Vortex) is offered to free organizations | Pull request checks still guard every fix; ask the organizers, since the demo should show it |
| Both targets' tests pass on this Windows computer | Use a target that does |

## Timeline

| When | What |
|---|---|
| 17 Dec | Create repos and SonarQube projects; build the first full pass with Tirion |
| 18 Dec | Crash recovery, report, short trial run |
| Nights of 18, 19, 20 Dec | 6-hour runs; the best honest one is submitted |
| 21 Dec | Demo video, 3 minutes or less |
| 22 Dec | README, feedback form, submit, a day before the deadline |

## Builder's rules

- Tirion writes the project code. Other tools used, including Claude Code, are listed in the README.
- Tests come with the code, so the quality gate passes on real code.
