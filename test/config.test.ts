import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadConfig } from "../src/config.ts";

const valid = {
  repo: "owner/name",
  baseBranch: "main",
  workdir: "../name",
  sonarProject: "owner_name",
  sonarUrl: "https://sonarcloud.io",
  checks: [["npm", "test"]],
  protectedPaths: ["test/"],
};

function configFile(t: TestContext, content: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "night-crew-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "crew.config.json");
  writeFileSync(file, JSON.stringify(content));
  return file;
}

test("a valid file loads with the default timings", (t) => {
  assert.deepEqual(loadConfig(configFile(t, valid)), {
    ...valid,
    shiftHours: 8,
    minutesBetweenPasses: 30,
    tirionTimeoutMinutes: 20,
  });
});

test("given timings replace the defaults", (t) => {
  const timings = { shiftHours: 6, minutesBetweenPasses: 10, tirionTimeoutMinutes: 5 };
  assert.deepEqual(loadConfig(configFile(t, { ...valid, ...timings })), { ...valid, ...timings });
});

test("a missing field is named in the error", (t) => {
  for (const field of Object.keys(valid)) {
    const file = configFile(t, { ...valid, [field]: undefined });
    assert.throws(() => loadConfig(file), new RegExp(field));
  }
});

test("a wrongly typed field is named in the error", (t) => {
  const wrong: [string, unknown][] = [
    ["repo", 1],
    ["baseBranch", ""],
    ["workdir", null],
    ["sonarProject", []],
    ["sonarUrl", false],
    ["checks", ["npm test"]],
    ["checks", [[]]],
    ["protectedPaths", "test/"],
    ["protectedPaths", [1]],
    ["shiftHours", "8"],
    ["minutesBetweenPasses", 0],
    ["tirionTimeoutMinutes", null],
  ];
  for (const [field, value] of wrong) {
    const file = configFile(t, { ...valid, [field]: value });
    assert.throws(() => loadConfig(file), new RegExp(field), `${field}: ${JSON.stringify(value)}`);
  }
});
