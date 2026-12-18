import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));

/** Runs main.ts from a fresh crew folder inside a parent folder that holds a file outside it. */
function crew(t: TestContext, args: string[]) {
  const parent = mkdtempSync(join(tmpdir(), "night-crew-main-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const folder = join(parent, "crew");
  mkdirSync(folder);
  writeFileSync(join(parent, "outside.json"), "{}");
  writeFileSync(join(parent, "outside.jsonl"), "");
  return { parent, folder, run: spawnSync(process.execPath, [main, ...args], { cwd: folder, encoding: "utf8" }) };
}

test("--config outside the crew folder is refused with its name", (t) => {
  const { run } = crew(t, ["--config", "../outside.json"]);

  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /--config .*\.\.\/outside\.json.* outside the crew folder/);
});

test("--report outside the crew folder is refused and writes no report", (t) => {
  const { parent, run } = crew(t, ["--report", "../outside.jsonl"]);

  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /--report .*\.\.\/outside\.jsonl.* outside the crew folder/);
  assert.equal(existsSync(join(parent, "outside-report.md")), false);
});

test("an absolute --report outside the crew folder is refused", (t) => {
  const outside = join(tmpdir(), "elsewhere.jsonl");
  const { run } = crew(t, ["--report", outside]);

  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /outside the crew folder/);
});

test("--report inside the crew folder still writes its report", (t) => {
  const { folder, run } = crew(t, ["--report", "log.jsonl"]);

  assert.equal(run.status, 0, run.stderr);
  assert.ok(existsSync(join(folder, "log-report.md")));
});
