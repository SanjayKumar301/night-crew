import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { ShiftLog } from "../src/log.ts";

const now = () => new Date("2026-12-17T22:00:00.000Z");
const entry = { passId: "p1", step: "scout", event: "picked" };

function logFile(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "night-crew-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "runs", "shift.jsonl");
}

test("append creates the folder, writes one JSON line and stamps the time", (t) => {
  const file = logFile(t);
  const written = new ShiftLog(file, now).append(entry);
  assert.deepEqual(written, { at: "2026-12-17T22:00:00.000Z", ...entry });
  assert.equal(readFileSync(file, "utf8"), `${JSON.stringify(written)}\n`);
});

test("read on a missing file returns nothing", (t) => {
  assert.deepEqual(new ShiftLog(logFile(t)).read(), []);
});

test("read skips a cut-off last line", (t) => {
  const file = logFile(t);
  const log = new ShiftLog(file, now);
  const complete = [log.append(entry), log.append({ ...entry, event: "done", detail: "ok" })];
  appendFileSync(file, '{"at":"2026-12-17T22:');
  assert.deepEqual(log.read(), complete);
});

test("an entry appended after a cut-off line is not lost", (t) => {
  const file = logFile(t);
  const log = new ShiftLog(file, now);
  const before = log.append(entry);
  appendFileSync(file, '{"at":"2026-12-17T22:');
  const after = log.append({ ...entry, event: "resumed" });
  assert.deepEqual(log.read(), [before, after]);
});
