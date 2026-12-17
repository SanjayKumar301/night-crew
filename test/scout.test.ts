import assert from "node:assert/strict";
import { test } from "node:test";
import { scout } from "../src/steps/scout.ts";
import { UsageLimitError } from "../src/tirion.ts";
import { issue, pass, setup } from "./helpers.ts";

const fresh = pass({ issue: null });
const choose = (key: string | null, skipped: unknown[] = []) => () => JSON.stringify({ key, reason: "why", skipped });
const issues = ["AZ1", "AZ2", "AZ3", "AZ4", "AZ5", "AZ6"].map((key) => ({ ...issue, key }));

test("the chosen issue is taken, and only real skipped keys are kept", async (t) => {
  const skipped = [{ key: "AZ2", reason: "risky" }, { key: "MADE-UP", reason: "no" }, null];
  const { deps, prompts } = setup(t, { issues, tirion: () => `\`\`\`json\n${choose("AZ1", skipped)()}\n\`\`\`` });

  const result = await scout(fresh, deps);

  assert.deepEqual(result, { ...fresh, issue: issues[0], skipped: [{ key: "AZ2", reason: "risky" }] });
  assert.deepEqual(prompts[0]!.args.slice(-2), ["--mode", "ask"]);
  assert.ok(prompts[0]!.text.includes(JSON.stringify(issues)));
  assert.deepEqual(deps.log.read().map(({ step, event, detail }) => [step, event, detail]), [
    ["scout", "start", undefined],
    ["scout", "done", "AZ1; skipped AZ2 (risky)"],
  ]);
});

test("an invented key, no choice, a broken answer or a failed Tirion gives idle", async (t) => {
  const answers = [choose("MADE-UP"), choose(null), () => "I cannot say", () => ({ code: 1, stderr: "boom" })];
  for (const tirion of answers) {
    const { deps } = setup(t, { tirion });
    const result = await scout(fresh, deps);
    assert.equal(result.status, "idle");
    assert.equal(result.issue, null);
    assert.ok(result.reason);
  }
});

test("the reason of a failed Tirion keeps the end", async (t) => {
  const { deps } = setup(t, { tirion: () => ({ code: 1, stderr: `${"x".repeat(900)}the cause` }) });
  const { reason } = await scout(fresh, deps);
  assert.match(reason!, /^tirion failed with code 1: x+the cause$/);
  assert.equal(reason!.length, 500);
});

test("issues with a branch or a finished log entry are not offered again", async (t) => {
  const { deps, git, prompts } = setup(t, { issues, tirion: choose("AZ1") });
  git("branch", "night/AZ1");
  git("push", "origin", "HEAD:night/AZ2");
  deps.log.append({ passId: "p0", step: "gatekeeper", event: "dropped", detail: "AZ3: no SonarQube result" });
  deps.log.append({ passId: "p0", step: "gatekeeper", event: "passed", detail: "AZ4: url" });
  deps.log.append({ passId: "p0", step: "fixer", event: "retry", detail: "AZ5: no change made" });

  const result = await scout(fresh, deps);

  assert.equal(result.status, "idle");
  assert.ok(prompts[0]!.text.includes(JSON.stringify(issues.slice(4))));
  assert.equal(prompts[0]!.text.includes('"AZ1"'), false);
});

test("issues in protected files are not offered", async (t) => {
  const found = [{ ...issue, key: "AZ1", file: "test/a.test.ts" }, { ...issue, key: "AZ2" }];
  const { deps, prompts } = setup(t, { issues: found, tirion: choose("AZ1") });

  assert.equal((await scout(fresh, deps)).status, "idle");
  assert.ok(prompts[0]!.text.includes(JSON.stringify(found.slice(1))));
  assert.equal(prompts[0]!.text.includes("test/a.test.ts"), false);
});

test("without candidates Tirion is not called", async (t) => {
  const { deps, prompts } = setup(t, { issues: [] });
  assert.equal((await scout(fresh, deps)).status, "idle");
  assert.equal(prompts.length, 0);
});

test("a usage limit is not caught", async (t) => {
  const { deps } = setup(t, { tirion: () => ({ code: 75 }) });
  await assert.rejects(scout(fresh, deps), UsageLimitError);
});

test("a pass that already has an issue, or is over, is unchanged", async (t) => {
  const { deps, prompts } = setup(t);
  for (const given of [pass(), pass({ issue: null, status: "idle" })]) {
    assert.equal(await scout(given, deps), given);
  }
  assert.equal(prompts.length, 0);
  assert.deepEqual(deps.log.read(), []);
});
