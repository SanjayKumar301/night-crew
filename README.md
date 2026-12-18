# Night Crew

[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=SanjayKumar301_night-crew&metric=alert_status)](https://sonarcloud.io/project/overview?id=SanjayKumar301_night-crew)

A small team of AI agents that works through a project's SonarQube issues overnight. In the morning you get a short report and a few pull requests to merge or reject. Each one has passed the project's own checks, a separate AI review and SonarQube.

Built with [Tirion](https://github.com/tirioncode/tirion) and run on [Omega](https://github.com/future-agi/omega) for the WeMakeDevs Night Shift hackathon, December 2026.

## The crew

One pass handles one issue, together with any other issues of the same rule in the same file: one pull request per kind of fix per file, so fixes don't clash when you merge them.

| Role | Done by | What it does |
|---|---|---|
| Scout | Tirion, read-only | Reads the open SonarQube issues, opens the code, picks a safe one and says in a sentence why it skipped others |
| Fixer | Tirion | Fixes that issue on its own branch |
| Checker | plain code | Runs the project's checks and rejects changes to tests and other protected files |
| Reviewer | Tirion, read-only, new session | Sees only the issue and the diff; rejects anything that could change behaviour |
| Gatekeeper | plain code | Opens the pull request and waits for SonarQube's result on that exact commit |

A rejected fix goes back to the Fixer once, with the reason. After a second rejection the issue is dropped, its pull request is closed, and the report says why.

**The crew never merges.** It pushes only `night/*` branches, and only to the repo in its config file.

### How Night Crew uses Omega

| Omega feature | What it does here |
|---|---|
| Workflow runner and checkpoints ([recipe 39](https://github.com/future-agi/omega/tree/main/examples/cookbook/39-crash-safe-workflow)) | Each pass is a workflow of the five roles. After every step the checkpoint is saved to disk, so a restart carries on from the step it was in |
| Supervised worker sessions ([recipe 52](https://github.com/future-agi/omega/tree/main/examples/cookbook/52-supervise-cli-subagents)) | Every Tirion run is an Omega session: Omega starts it, sends the task, enforces its time limit and records it in `state/tirion-sessions.json`. Tirion gets only the settings it needs to find its sign-in, not the crew's environment. When a killed crew restarts, Omega closes the sessions it left behind, and the log says how many |
| Memory | The crew remembers every issue it finished or judged risky, across passes and nights, in `state/memory-<project>.json`. The Scout doesn't ask Tirion about a remembered risky issue again unless SonarQube reports it differently. A Fixer retrying an issue that was dropped before is told why it was dropped |

Tirion does all the AI work. SonarQube provides the work list and has the last word on every fix.

Omega's `FileMemoryStore` locks its file with a symlink, which Windows refuses unless Developer Mode is on. So the memory lives in Omega's `InMemoryMemoryStore`, and after every note its exported snapshot is written to a temporary file and renamed over the memory file.

## Setup

You need Node.js 22.18 or later, Git, the [GitHub CLI](https://cli.github.com) signed in, and Tirion with a model connected. We ran it on Windows 11.

1. Install the crew:

   ```
   git clone https://github.com/SanjayKumar301/night-crew.git
   cd night-crew
   npm install
   ```

2. Clone the project you want fixed next to this folder, and import it in SonarQube Cloud. You need push access to it.
3. Describe it in a config file. [crew.config.json](crew.config.json) and [crew.pg-mem.config.json](crew.pg-mem.config.json) are working examples.

   | Field | Meaning |
   |---|---|
   | `repo`, `baseBranch`, `workdir` | The GitHub repo, its main branch, and where you cloned it |
   | `sonarProject`, `sonarUrl` | The project's key in SonarQube, and the server |
   | `checks` | The commands a fix must pass. They must pass before you start |
   | `protectedPaths` | Files the crew may not change, such as tests |
   | `minutesBetweenPasses` | Time from one pass's start to the next; 30 by default |
   | `shiftHours` | Length of a shift; 8 by default |

A public SonarQube project needs no token. For a private one, copy `.env.example` to `.env` and set `SONAR_TOKEN`.

> The crew cleans the project's folder before every fix. Give it a clone of its own, not one you work in.

## Run a shift

```
npm start -- --config crew.pg-mem.config.json --hours 7
```

It prints each step and writes to `runs/`:

- `<project>-<date>.jsonl`: every step with its time, and a "still running" line every 10 minutes
- `<project>-<date>-report.md`: the morning report, built only from the log

If the Claude limit runs out, the crew waits 15 minutes and tries again. After an outage it waits 5 minutes. Neither counts against the fix.

## Pull the plug

Close the window in the middle of a step, then run the same command again. The log shows where it picked up:

```
shift restarted 1 minutes after the last log entry
shift resumed review1
```

Finished steps don't run again. The interrupted step does, so each step first looks for its own earlier work: a branch, a commit or a pull request. `npm test` includes this test: it kills a real process during a review and finishes the pass in a second one.

## What can still go wrong

- "Safe" is the judgement of an AI. The checks and the review catch a lot, but read each pull request before you merge it.
- Each fix starts from the main branch. Same-kind fixes in one file share a pull request, but two pull requests of different kinds in one file can still conflict.
- In a grouped fix, the Fixer may leave a related issue alone when fixing it would change behaviour. The pull request title still counts it, and the crew won't try it again; SonarQube will still list it as open.
- On Windows, three `pg-mem` test files don't work with the Bun version we used, with or without our changes. They are left out of its checks, so a fix that breaks only those would not be noticed.

## Development

```
npm test
npm run typecheck
```

The [design](docs/design.md), the [build plan](docs/plan.md) and the [second-round plan](docs/plan-2.md) are in `docs/`.

Tirion wrote the code in `src/` and `test/`. Claude Code was used for the design, the plan, code review and this README. Tirion ran on Claude Sonnet 5.5.

## License

[MIT](LICENSE)
