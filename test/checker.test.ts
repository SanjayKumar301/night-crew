import assert from "node:assert/strict";
import { test } from "node:test";
import { checker } from "../src/steps/checker.ts";
import { onBranch, pass, setup } from "./helpers.ts";

test("a change that passes every check stays active", async (t) => {
  const { deps, branchWith, checks } = setup(t);
  branchWith("src/a.ts", "fixed\n");
  assert.deepEqual(await checker(onBranch(), deps), onBranch());
  assert.deepEqual(checks, [["npm", "run", "lint"], ["npm", "test"]]);
});

test("a change under a protected path is rejected before any check runs", async (t) => {
  const { deps, branchWith, checks } = setup(t);
  branchWith("test/a.test.ts", "weaker\n");
  const result = await checker(onBranch(), deps);
  assert.equal(result.status, "retry");
  assert.equal(result.reason, "changed protected files: test/a.test.ts");
  assert.equal(checks.length, 0);
});

test("a grouped fix is held to the same protected paths and checks", async (t) => {
  const related = [{ ...onBranch().issue!, key: "AZ2", line: 2 }];
  const protectedRun = setup(t);
  protectedRun.branchWith("test/a.test.ts", "weaker\n");
  const result = await checker(onBranch({ related }), protectedRun.deps);
  assert.equal(result.reason, "changed protected files: test/a.test.ts");
  assert.equal(protectedRun.checks.length, 0);

  const failing = setup(t, { check: (command) => (command[1] === "test" ? { code: 1, stdout: "1 test failed" } : {}) });
  failing.branchWith("src/a.ts", "fixed\n");
  assert.match((await checker(onBranch({ related }), failing.deps)).reason!, /^"npm test" failed/);
});

test("moving a test out of a protected path is rejected", async (t) => {
  const { deps, git, branchWith } = setup(t);
  branchWith("src/a.ts", "fixed\n");
  git("mv", "test/a.test.ts", "src/moved.ts");
  git("commit", "-m", "Move");
  assert.equal((await checker(onBranch(), deps)).reason, "changed protected files: test/a.test.ts");
});

test("a branch that changes nothing is rejected", async (t) => {
  const { deps, git } = setup(t);
  git("checkout", "-b", "night/AZ1");
  assert.equal((await checker(onBranch(), deps)).reason, "no change made");
});

test("a failing or timed-out check is a failed attempt, then a drop", async (t) => {
  for (const failure of [{ code: 1, stdout: "1 test failed" }, { timedOut: true, stdout: "1 test failed" }]) {
    const { deps, branchWith, pulls } = setup(t, { check: (command) => (command[1] === "test" ? failure : {}) });
    branchWith("src/a.ts", "fixed\n");
    pulls.push({ number: 1, url: "u", head: "night/AZ1", state: "open" });

    const first = await checker(onBranch(), deps);
    assert.equal(first.status, "retry");
    assert.match(first.reason!, /^"npm test" (failed|timed out): 1 test failed/);
    assert.equal(pulls[0]!.state, "open");

    const second = await checker(onBranch({ attempt: 2 }), deps);
    assert.equal(second.status, "dropped");
    assert.equal(pulls[0]!.state, "closed");
  }
});

test("a pass that does not need checking is unchanged", async (t) => {
  const { deps, checks } = setup(t);
  for (const given of [pass(), onBranch({ status: "retry" }), onBranch({ status: "dropped" })]) {
    assert.equal(await checker(given, deps), given);
  }
  assert.equal(checks.length, 0);
});
