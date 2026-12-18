import assert from "node:assert/strict";
import { test } from "node:test";
import { record } from "../src/workflow.ts";
import { onBranch, setup, sibling } from "./helpers.ts";

test("the chosen and every related issue are finished, and the detail counts the related", async (t) => {
  const { deps } = setup(t);
  const related = [sibling("AZ2", 2), sibling("AZ3", 3)];
  await record(onBranch({ status: "passed", prUrl: "u", related }), deps);

  const notes = await deps.memory.notes();
  assert.deepEqual(notes.map(({ key, kind, outcome, line }) => [key, kind, outcome, line]), [
    ["AZ1", "finished", "passed", 1], ["AZ2", "finished", "passed", 2], ["AZ3", "finished", "passed", 3],
  ]);
  assert.equal(deps.log.read().at(-1)!.detail, "AZ1: u (+2 related)");
});

test("a passed or dropped pass is remembered as finished, once", async (t) => {
  const { deps } = setup(t);
  await record(onBranch({ status: "passed", prUrl: "https://github.com/me/fork/pull/1" }), deps);
  await record(onBranch({ id: "p2", status: "dropped", reason: "lint failed" }), deps);
  await record(onBranch({ id: "p2", status: "dropped", reason: "lint failed" }), deps);
  await record(onBranch({ id: "p3", status: "idle", issue: null, reason: "no candidate issues" }), deps);

  const notes = await deps.memory.notes();
  assert.deepEqual(
    notes.map(({ kind, key, rule, file, line, outcome, reason }) => ({ kind, key, rule, file, line, outcome, reason })),
    [
      { kind: "finished", key: "AZ1", rule: "typescript:S1", file: "src/a.ts", line: 1, outcome: "passed", reason: "https://github.com/me/fork/pull/1" },
      { kind: "finished", key: "AZ1", rule: "typescript:S1", file: "src/a.ts", line: 1, outcome: "dropped", reason: "lint failed" },
    ],
  );
});
