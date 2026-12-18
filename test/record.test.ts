import assert from "node:assert/strict";
import { test } from "node:test";
import { record } from "../src/workflow.ts";
import { onBranch, setup } from "./helpers.ts";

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
