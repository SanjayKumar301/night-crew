import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildReport } from "../src/report.ts";
import type { LogEntry } from "../src/types.ts";

// Local times, so the expected clock times hold in any time zone.
const entry = (time: string, step: string, event: string, detail?: string): LogEntry => {
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  return { at: new Date(2026, 11, 18, hour, minute).toISOString(), passId: null, step, event, detail };
};

// The crew writes an entry at least every 10 minutes while it runs.
const minutes = (time: string) => Number(time.split(":")[0]) * 60 + Number(time.split(":")[1]);
const running = (from: string, to: string): LogEntry[] => {
  const found: LogEntry[] = [];
  for (let at = minutes(from); at <= minutes(to); at += 10) {
    found.push(entry(`${Math.floor(at / 60)}:${at % 60}`, "shift", "still running"));
  }
  return found;
};
const inOrder = (entries: LogEntry[]) => entries.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));

const night = inOrder([
  ...running("00:00", "08:00"),
  entry("00:00", "shift", "started", "me/fork, 8 hours"),
  entry("00:01", "scout", "done", "AZ1; skipped AZ9 (touches the parser (risky)); skipped AZ8 (public API)"),
  entry("00:20", "gatekeeper", "passed", "AZ1: https://github.com/me/fork/pull/1"),
  entry("00:20", "record", "passed", "AZ1: https://github.com/me/fork/pull/1"),
  entry("00:31", "scout", "done", "AZ2; skipped AZ9 (still the parser)"),
  entry("00:40", "checker", "retry", "AZ2: lint failed"),
  entry("00:50", "record", "dropped", 'AZ2: "npm test" failed:\n  1 test failed'),
  entry("01:00", "shift", "waiting", "waiting for Claude limit"),
  entry("01:15", "shift", "resumed", "fix1"),
  entry("01:15", "shift", "waiting", "waiting for Claude limit"),
  entry("01:30", "shift", "error", "SonarQube answered 500"),
  entry("02:00", "shift", "restarted", "20 minutes after the last log entry"),
  entry("02:00", "shift", "resumed", "review1"),
  entry("02:30", "record", "idle", "tirion failed with code 1: boom"),
  entry("03:00", "record", "idle", "no candidate issues"),
  entry("08:00", "shift", "ended"),
]);

test("the report tells what was done, dropped, skipped and what went wrong", () => {
  assert.equal(buildReport(night), `8.0 hours on shift: 1 pull request to merge, 1 dropped, 2 skipped as too risky, 2 passes without an issue.

## What needs you

- Merge or reject https://github.com/me/fork/pull/1 (issue AZ1)

## Tried and dropped

- AZ2: "npm test" failed: 1 test failed

## Skipped as too risky

- AZ9: touches the parser (risky)
- AZ8: public API

## What went wrong

- 01:00 to 01:15: waiting for Claude limit (2 times)
- 01:30: error: SonarQube answered 500
- 02:00: stopped and restarted, 20 minutes after the last log entry; picked up at review1
- 02:30: no issue taken: tirion failed with code 1: boom

Coffee first, then the merge button.
`);
});

test("a grouped pass names its related issues and keeps the URL clean", () => {
  const report = buildReport([
    entry("00:00", "record", "passed", "AZ1: https://github.com/me/fork/pull/1 (+2 related)"),
    entry("00:10", "record", "dropped", "AZ5: lint failed (+1 related)"),
  ]);
  assert.match(report, /- Merge or reject https:\/\/github.com\/me\/fork\/pull\/1 \(issue AZ1, \+2 related\)\n/);
  assert.match(report, /- AZ5 \(\+1 related\): lint failed\n/);
});

test("empty sections are left out, and only record entries are counted", () => {
  const report = buildReport(inOrder([
    ...running("00:00", "01:30"),
    entry("00:20", "gatekeeper", "passed", "AZ1: url"),
  ]));

  assert.match(report, /^1\.5 hours on shift: 0 pull requests to merge, 0 dropped/);
  assert.equal(report.includes("##"), false);
  assert.equal(report.includes("url"), false);
  assert.match(report, /no end of shift/);
});

test("a long silence is not counted as time on shift and is listed once, with a restart", () => {
  const report = buildReport(inOrder([
    ...running("15:00", "17:30"),
    entry("22:44", "shift", "restarted", "5 hours after the last log entry"),
    entry("22:44", "shift", "resumed", "scout1"),
    ...running("22:50", "23:20"),
    entry("23:30", "shift", "error", "boom"),
    entry("23:45", "shift", "still running"),
  ]));

  assert.match(report, /^3\.5 hours on shift \(5\.2 hours off in between\): 0 pull requests/);
  assert.match(
    report,
    /- 17:30 to 22:44: no log entries for 5\.2 hours \(machine asleep or crew stopped\)\n- 22:44: stopped and restarted, 5 hours after the last log entry; picked up at scout1\n- 23:30: error: boom\n/,
  );
  assert.equal(report.split("no log entries").length, 2);
});

test("a silence of exactly 15 minutes is not a gap", () => {
  const report = buildReport([entry("00:00", "shift", "started"), entry("00:15", "shift", "still running")]);

  assert.match(report, /^0\.3 hours on shift: /);
  assert.equal(report.includes("no log entries"), false);
});

test("an unfinished pass and long lists are told briefly", () => {
  const skipped = Array.from({ length: 30 }, (_, index) => `; skipped K${index} (${"long ".repeat(100)})`).join("");
  const report = buildReport(inOrder([
    ...running("00:00", "01:00"),
    entry("00:00", "scout", "idle", `nothing chosen: all risky${skipped}`),
    entry("01:00", "shift", "ended", "an unfinished pass is kept for the next shift"),
  ]));

  assert.match(report, /and 22 more in the log/);
  assert.match(report, /an unfinished pass is kept for the next shift/);
  assert.ok(report.split("\n").every((line) => line.length < 220));
});

test("npm run report rebuilds the report next to the log", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "night-crew-report-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "fork.jsonl");
  writeFileSync(log, `${night.map((each) => JSON.stringify(each)).join("\n")}\n{"at":`);
  const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));

  const { status, stderr } = spawnSync(process.execPath, [main, "--report", log], { cwd: dir, encoding: "utf8" });

  assert.equal(status, 0, stderr);
  assert.equal(readFileSync(join(dir, "fork-report.md"), "utf8"), buildReport(night));
});

test("the report tells how many risky issues were remembered, once, under the counts", () => {
  const report = buildReport([
    entry("00:00", "shift", "started", "me/fork, 8 hours"),
    entry("00:01", "scout", "done", "AZ1; remembered 3 risky; skipped AZ9 (the parser)"),
    entry("00:31", "scout", "done", "AZ2; remembered 4 risky"),
    entry("08:00", "shift", "ended"),
  ]);
  assert.match(report, /\n\nRemembered 4 risky issues from earlier passes and did not ask about them again\.\n\n/);
  assert.match(report, /- AZ9: the parser/);
  assert.equal(report.split("Remembered").length, 2);
  assert.equal(buildReport(night).includes("Remembered"), false);
});
