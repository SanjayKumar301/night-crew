import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { openShift, runShift, takeLock, type ShiftDeps } from "../src/shift.ts";
import { issue, setup, type World } from "./helpers.ts";

const minute = 60_000;

/** A crew world with a fake clock that also drives the shift's timer. */
function shift(t: TestContext, hours: number, world: World = { issues: [] }) {
  const repo = setup(t, world);
  const root = dirname(repo.deps.config.workdir);
  const slept: number[] = [];
  const reportSeen: boolean[] = [];
  const timer: { ms?: number; task?: () => void; stopped?: boolean } = {};
  let minutes = 0;
  /** Lets fake time pass, running the timer whenever it is due. */
  const pass = (ms: number) => {
    for (let left = ms; left > 0; left -= minute) {
      void repo.deps.sleep(Math.min(left, minute));
      if (++minutes % (timer.ms! / minute) === 0 && !timer.stopped) timer.task!();
    }
  };
  const deps: ShiftDeps = {
    ...repo.deps,
    config: { ...repo.deps.config, shiftHours: hours },
    sleep: async (ms) => {
      slept.push(ms / minute);
      reportSeen.push(existsSync(deps.reportFile));
      pass(ms);
    },
    sweep: async () => 0,
    checkpointFile: join(root, "state", "checkpoint.json"),
    reportFile: join(root, "report.md"),
    every: (ms, task) => {
      Object.assign(timer, { ms, task, stopped: false });
      return () => (timer.stopped = true);
    },
  };
  const entries = (event: string) => deps.log.read().filter((entry) => entry.event === event);
  return { ...repo, deps, slept, reportSeen, timer, pass, entries, root };
}

/** A Tirion that picks the issue, changes the file and approves; `before` can fail a call. */
function working(t: TestContext, hours: number, before: (prompt: string) => { code: number; stderr: string } | void = () => {}) {
  const repo: ReturnType<typeof shift> = shift(t, hours, {
    tirion: (prompt) => {
      const failure = before(prompt);
      if (failure) return failure;
      if (prompt.startsWith("Choose one")) return JSON.stringify({ key: issue.key, reason: "small", skipped: [] });
      if (prompt.startsWith("Review this")) return "APPROVE";
      repo.write("src/a.ts", "fixed\n");
      return "done";
    },
  });
  return repo;
}

test("a shift ends after shiftHours, and looks for issues again at each pass time", async (t) => {
  const { deps, slept, reportSeen, timer, entries } = shift(t, 2);

  await runShift(deps);

  assert.deepEqual(slept, [30, 30, 30, 30]);
  assert.deepEqual(reportSeen, [true, true, true, true]);
  assert.equal(entries("idle").filter(({ step }) => step === "record").length, 4);
  assert.equal(deps.log.read()[0]!.event, "started");
  assert.equal(deps.log.read().at(-1)!.event, "ended");
  assert.equal(entries("ended")[0]!.detail, undefined);
  assert.equal(timer.stopped, true);
  assert.match(readFileSync(deps.reportFile, "utf8"), /^2\.0 hours on shift/);
});

test("after a restart the time still counts from the first log entry", async (t) => {
  const { deps, slept, entries } = shift(t, 2);
  deps.log.append({ passId: null, step: "shift", event: "started" });
  await deps.sleep(90 * minute);
  slept.length = 0;

  await runShift(deps);

  assert.deepEqual(slept, [30]);
  assert.match(entries("restarted")[0]!.detail!, /^90 minutes after the last log entry/);
  assert.equal(entries("started").length, 1);
});

test("the wait is counted from the start of the pass, and never runs past the shift", async (t) => {
  const repo = working(t, 0.75, (prompt) => {
    if (prompt.startsWith("Fix this")) repo.pass(10 * minute);
  });

  await runShift(repo.deps);

  assert.equal(repo.slept[0], 20);
  assert.equal(repo.slept.reduce((sum, each) => sum + each, 10), 45);
});

test("a usage limit is waited out and the same pass resumes, keeping its attempt", async (t) => {
  let limited = true;
  const { deps, slept, entries, prompts } = working(t, 0.5, (prompt) => {
    if (!limited || !prompt.startsWith("Fix this")) return;
    limited = false;
    return { code: 1, stderr: "usage limit reached" };
  });

  await runShift(deps);

  assert.equal(slept[0], 15);
  assert.deepEqual(entries("waiting").map(({ step, detail }) => [step, detail]), [["shift", "waiting for Claude limit"]]);
  assert.equal(entries("resumed")[0]!.detail, "fix1");
  assert.equal(entries("passed").filter(({ step }) => step === "record").length, 1);
  assert.equal(prompts.filter(({ text }) => text.startsWith("Choose one")).length, 1);
});

test("another error is logged, cut to its last 500 characters, and tried again", async (t) => {
  const { deps, slept, entries } = shift(t, 0.5);
  const fetcher = deps.fetcher;
  let broken = true;
  deps.fetcher = async (...args) => {
    if (!broken) return fetcher(...args);
    broken = false;
    throw new Error("x".repeat(600));
  };

  await runShift(deps);

  assert.equal(slept[0], 5);
  assert.equal(entries("error")[0]!.detail, "x".repeat(500));
  assert.equal(entries("idle").filter(({ step }) => step === "record").length, 1);
});

test("a long error keeps what happened and the end", async (t) => {
  const { deps, entries } = shift(t, 0.5);
  const fetcher = deps.fetcher;
  let broken = true;
  deps.fetcher = async (...args) => {
    if (!broken) return fetcher(...args);
    broken = false;
    throw new Error(`git push failed: ${"x".repeat(600)}the cause`);
  };

  await runShift(deps);

  const detail = entries("error")[0]!.detail!;
  assert.match(detail, /^git push failed: x+the cause$/);
  assert.equal(detail.length, 500);
});

test("a short error without a colon is logged whole", async (t) => {
  const { deps, entries } = shift(t, 0.5);
  const fetcher = deps.fetcher;
  let broken = true;
  deps.fetcher = async (...args) => {
    if (!broken) return fetcher(...args);
    broken = false;
    throw new Error("fetch failed");
  };

  await runShift(deps);

  assert.equal(entries("error")[0]!.detail, "fetch failed");
});

test("a provider outage is logged as an error and the same pass resumes, keeping its attempt", async (t) => {
  let down = true;
  const { deps, slept, entries, prompts } = working(t, 0.5, (prompt) => {
    if (!down || !prompt.startsWith("Fix this")) return;
    down = false;
    return { code: 1, stderr: "error: provider request failed: 404 Not Found: the server sent no error body" };
  });

  await runShift(deps);

  assert.equal(slept[0], 5);
  assert.match(entries("error")[0]!.detail!, /provider request failed: 404/);
  assert.equal(entries("resumed")[0]!.detail, "fix1");
  assert.equal(entries("passed").filter(({ step }) => step === "record").length, 1);
  assert.equal(prompts.filter(({ text }) => text.startsWith("Choose one")).length, 1);
});

test("when time is up no retry is made, and the unfinished pass is kept", async (t) => {
  const { deps, slept, entries, prompts } = working(t, 0.25, () => ({ code: 75, stderr: "" }));

  await runShift(deps);

  assert.deepEqual(slept, [15]);
  assert.equal(prompts.length, 1);
  assert.match(entries("ended")[0]!.detail!, /unfinished/);
  assert.ok(existsSync(deps.checkpointFile));
  assert.match(readFileSync(deps.reportFile, "utf8"), /unfinished/);
});

test("still running is logged every 10 minutes, also during a long step, until the shift ends", async (t) => {
  const repo = working(t, 1, (prompt) => {
    if (prompt.startsWith("Fix this")) repo.pass(25 * minute);
  });

  await runShift(repo.deps);

  assert.equal(repo.timer.ms, 10 * minute);
  assert.equal(repo.timer.stopped, true);
  assert.equal(repo.entries("still running").length, 6);
  const steps = repo.deps.log.read();
  const fixing = steps.findIndex(({ step, event }) => step === "fixer" && event === "start");
  assert.equal(steps[fixing + 1]!.event, "still running");
});

test("a shift is remembered until it ends, and another target is refused meanwhile", (t) => {
  const { deps, root } = shift(t, 8);
  const dirs = { state: join(root, "state"), runs: join(root, "runs") };
  const at = new Date(2026, 11, 18, 23, 5, 9);
  const open = (repo: string, hours?: number) => openShift(dirs, { ...deps.config, repo }, hours, at);

  const first = open("me/fork", 6);
  assert.equal(first.logFile, join(dirs.runs, "fork-2026-12-18-23-05-09.jsonl"));
  assert.equal(first.reportFile, join(dirs.runs, "fork-2026-12-18-23-05-09-report.md"));
  assert.equal(first.hours, 6);
  const again = open("me/fork");
  assert.deepEqual([again.logFile, again.hours], [first.logFile, 6]);
  assert.throws(() => open("me/other"), /shift for me\/fork is unfinished/);

  first.close();
  assert.equal(existsSync(join(dirs.state, "shift.json")), false);
  assert.equal(open("me/other").hours, deps.config.shiftHours);
});

test("a shift whose log has ended is not continued", (t) => {
  const { deps, root } = shift(t, 8);
  const dirs = { state: join(root, "state"), runs: join(root, "runs") };
  const first = openShift(dirs, deps.config, 6, new Date(2026, 11, 18));
  writeFileSync(join(dirs.state, "shift.json"), JSON.stringify({ log: deps.reportFile, repo: "me/fork", hours: 6 }));
  writeFileSync(deps.reportFile, `${JSON.stringify({ step: "shift", event: "ended" })}\n`);

  assert.equal(openShift(dirs, deps.config, undefined, new Date(2026, 11, 18)).logFile, first.logFile);
});

test("an unfinished pass of another target is not taken over", async (t) => {
  const { deps, root } = working(t, 0.25, () => ({ code: 75, stderr: "" }));
  const dirs = { state: join(root, "state"), runs: join(root, "runs") };
  await runShift(deps);
  const open = (repo: string) => openShift(dirs, { ...deps.config, repo }, undefined, new Date());

  assert.throws(() => open("me/other"), /unfinished pass of me\/fork/);
  assert.equal(existsSync(join(dirs.state, "shift.json")), false);
  open("me/fork");
});

test("a lock of a running process refuses the start, one of a gone process is ignored", (t) => {
  const { root } = shift(t, 8);
  const file = join(root, "state", "lock");

  const release = takeLock(file);
  assert.equal(readFileSync(file, "utf8"), String(process.pid));
  assert.throws(() => takeLock(file), new RegExp(`pid ${process.pid}`));
  release();
  assert.equal(existsSync(file), false);

  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  for (const text of [String(gone), ""]) {
    writeFileSync(file, text);
    takeLock(file)();
  }
});
