import assert from "node:assert/strict";
import { test } from "node:test";
import type { Run } from "../src/command.ts";
import type { Config } from "../src/config.ts";
import { closePullRequest, findPullRequest, openPullRequest } from "../src/github.ts";

const config = { repo: "me/fork", baseBranch: "main", workdir: "work" } as Config;
const url = "https://github.com/me/fork/pull/12";
const request = { branch: "night/A", title: "Fix A", body: "Why" };

function fakeRun(stdout: string, code = 0) {
  const calls: string[][] = [];
  const run: Run = async (command, args) => {
    calls.push([command, ...args]);
    return { code, stdout, stderr: code === 0 ? "" : "gh broke", timedOut: false };
  };
  return { run, calls };
}

test("an open pull request is found by its branch", async () => {
  const { run, calls } = fakeRun(JSON.stringify([{ number: 12, url }]));
  assert.deepEqual(await findPullRequest(run, config, "night/A"), { number: 12, url });
  assert.deepEqual(calls, [[
    "gh", "pr", "list", "--repo", "me/fork", "--head", "night/A", "--state", "open", "--json", "number,url",
  ]]);
});

test("a branch without a pull request gives null", async () => {
  assert.equal(await findPullRequest(fakeRun("[]").run, config, "night/A"), null);
});

test("a pull request is opened against the base branch", async () => {
  const { run, calls } = fakeRun(`${url}\n`);
  assert.deepEqual(await openPullRequest(run, config, request), { number: 12, url });
  assert.deepEqual(calls, [[
    "gh", "pr", "create", "--repo", "me/fork", "--base", "main", "--head", "night/A",
    "--title", "Fix A", "--body", "Why",
  ]]);
});

test("a pull request is closed with a comment", async () => {
  const { run, calls } = fakeRun("");
  await closePullRequest(run, config, 12, "Gate failed");
  assert.deepEqual(calls, [["gh", "pr", "close", "12", "--repo", "me/fork", "--comment", "Gate failed"]]);
});

test("a failing gh call throws with its message", async () => {
  const { run } = fakeRun("", 1);
  await assert.rejects(findPullRequest(run, config, "night/A"), /gh broke/);
  await assert.rejects(openPullRequest(run, config, request), /gh broke/);
  await assert.rejects(closePullRequest(run, config, 12, "no"), /gh broke/);
});
