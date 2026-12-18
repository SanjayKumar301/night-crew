import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { gatekeeper } from "../src/steps/gatekeeper.ts";
import { onBranch, pass, setup, type World } from "./helpers.ts";

function fixed(t: TestContext, world: World = {}) {
  const repo = setup(t, world);
  repo.branchWith("src/a.ts", "fixed\n");
  return repo;
}

const url = "https://github.com/me/fork/pull/1";

test("the branch is pushed, a pull request opened and the gate awaited", async (t) => {
  const { deps, git, pulls, sleeps } = fixed(t, { gates: ["NONE", "NONE", "OK"] });

  const result = await gatekeeper(onBranch(), deps);

  assert.deepEqual(result, onBranch({ status: "passed", prNumber: 1, prUrl: url }));
  assert.equal(git("ls-remote", "origin", "night/AZ1").split("\t")[0], git("rev-parse", "night/AZ1"));
  assert.equal(pulls.length, 1);
  assert.deepEqual(sleeps, [30_000, 30_000]);
  assert.equal(deps.log.read().at(-1)!.event, "passed");
  assert.equal(deps.log.read().at(-1)!.detail, `AZ1: ${url}`);
});

test("a grouped pull request is titled by the count and lists every issue", async (t) => {
  const { deps } = fixed(t);
  const related = [{ ...onBranch().issue!, key: "AZ2", message: "Second one", line: 7 }];
  const calls: string[][] = [];
  const run = deps.run;
  deps.run = async (command, args, options) => {
    if (command === "gh") calls.push(args);
    return run(command, args, options);
  };

  await gatekeeper(onBranch({ related }), deps);

  const create = calls.find((args) => args[1] === "create")!;
  assert.equal(create[create.indexOf("--title") + 1], "Fix 2 SonarQube typescript:S1 issues in src/a.ts");
  const body = create[create.indexOf("--body") + 1]!;
  assert.ok(body.includes("AZ1: Remove this") && body.includes("AZ2: Second one"));
});

test("killed after the push, or run twice, there is exactly one pull request", async (t) => {
  const { deps, git, pulls } = fixed(t);
  git("push", "origin", "night/AZ1");
  await gatekeeper(onBranch(), deps);
  await gatekeeper(onBranch(), deps);
  assert.equal(pulls.length, 1);
});

test("a failed gate is retried once, then dropped and closed", async (t) => {
  const { deps, pulls } = fixed(t, { gates: ["ERROR"] });
  const first = await gatekeeper(onBranch(), deps);
  assert.equal(first.status, "retry");
  assert.equal(first.reason, "SonarQube quality gate failed");
  assert.equal(pulls[0]!.state, "open");

  const second = await gatekeeper(onBranch({ attempt: 2 }), deps);
  assert.equal(second.status, "dropped");
  assert.equal(pulls.length, 1);
  assert.equal(pulls[0]!.state, "closed");
  assert.equal(pulls[0]!.comment, "SonarQube quality gate failed");
});

test("the first commit's ERROR is not taken for the second fix", async (t) => {
  const { deps, git, write, pulls, sleeps } = fixed(t, { gates: ["ERROR", "OLD_ERROR", "OK"] });
  assert.equal((await gatekeeper(onBranch(), deps)).status, "retry");

  write("src/a.ts", "fixed again\n");
  git("commit", "--all", "-m", "Fix again");
  const second = await gatekeeper(onBranch({ attempt: 2 }), deps);

  assert.equal(second.status, "passed");
  assert.deepEqual(sleeps, [30_000]);
  assert.equal(pulls[0]!.state, "open");
});

test("killed after closing a dropped pull request, no new one is opened", async (t) => {
  const { deps, pulls } = fixed(t, { gates: ["ERROR"] });
  await gatekeeper(onBranch({ attempt: 2 }), deps);
  const again = await gatekeeper(onBranch({ attempt: 2 }), deps);
  assert.equal(again.status, "dropped");
  assert.equal(pulls.length, 1);
});

test("no result after 20 minutes is a drop, never a pass", async (t) => {
  const { deps, pulls, sleeps } = fixed(t, { gates: ["NONE"] });
  const result = await gatekeeper(onBranch(), deps);
  assert.equal(result.status, "dropped");
  assert.equal(result.reason, "no SonarQube result");
  assert.equal(pulls[0]!.state, "closed");
  assert.equal(sleeps.reduce((sum, ms) => sum + ms, 0), 20 * 60_000);
});

test("only a night/ branch is pushed", async (t) => {
  const { deps } = setup(t);
  await assert.rejects(gatekeeper(onBranch({ branch: "main" }), deps), /night\//);
});

test("a pass that does not need the gate is unchanged", async (t) => {
  const { deps, pulls } = setup(t);
  for (const given of [pass(), onBranch({ status: "retry" }), onBranch({ status: "dropped" })]) {
    assert.equal(await gatekeeper(given, deps), given);
  }
  assert.equal(pulls.length, 0);
});
