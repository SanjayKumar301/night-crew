import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { scout } from "../src/steps/scout.ts";
import { UsageLimitError } from "../src/tirion.ts";
import { issue, pass, setup, sibling } from "./helpers.ts";

const fresh = pass({ issue: null });
const choose = (key: string | null, skipped: unknown[] = []) => () => JSON.stringify({ key, reason: "why", skipped });
const issues = ["AZ1", "AZ2", "AZ3", "AZ4", "AZ5", "AZ6"].map((key) => ({ ...issue, key }));

test("the chosen issue is taken, and only real skipped keys are kept", async (t) => {
  const skipped = [{ key: "AZ2", reason: "risky" }, { key: "MADE-UP", reason: "no" }, null];
  const { deps, prompts } = setup(t, { issues, tirion: () => `\`\`\`json\n${choose("AZ1", skipped)()}\n\`\`\`` });

  const result = await scout(fresh, deps);

  assert.deepEqual(result, { ...fresh, issue: issues[0], skipped: [{ key: "AZ2", reason: "risky" }], related: issues.slice(2) });
  assert.deepEqual(prompts[0]!.args.slice(-2), ["--mode", "ask"]);
  assert.ok(prompts[0]!.text.includes(JSON.stringify(issues)));
  assert.deepEqual(deps.log.read().map(({ step, event, detail }) => [step, event, detail]), [
    ["scout", "start", undefined],
    ["scout", "done", "AZ1; related AZ3, AZ4, AZ5, AZ6; skipped AZ2 (risky)"],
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

test("the last JSON object of an answer with corrections is the choice", async (t) => {
  const answer: string = JSON.parse(readFileSync(new URL("./fixtures-scout-corrections.json", import.meta.url), "utf8"));
  const keys = ["AaKHqPwMbhSRBp0p9CYZ", "AaKHqPw-bhSRBp0p9CYc", "AaKHqPwQbhSRBp0p9CYa", "AaKHqPwQbhSRBp0p9CYb",
    "AaKHqPutbhSRBp0p9CYX", "AaKHqPwMbhSRBp0p9CYY"];
  const { deps } = setup(t, { issues: keys.map((key) => ({ ...issue, key })), tirion: () => answer });

  const result = await scout(fresh, deps);

  assert.equal(result.issue!.key, "AaKHqPwMbhSRBp0p9CYZ");
  assert.equal(result.skipped.length, 5);
});

test("a skipped entry inside a broken last answer is never taken as the choice", async (t) => {
  const answer = 'ok {"key": "AZ1", "reason": "safe", "skipped": []} then {"key": "AZ1", "skipped": [{"key": "AZ2", "reason": "risky"}], oops}';
  const { deps } = setup(t, { issues, tirion: () => answer });
  assert.equal((await scout(fresh, deps)).issue!.key, "AZ1");
});

test("a string with braces and escapes does not end an object early", async (t) => {
  const answer = 'first {"key": "AZ2"} then {"key": "AZ1", "reason": "a } \\" { b", "skipped": []} end {';
  const { deps } = setup(t, { issues, tirion: () => answer });
  assert.equal((await scout(fresh, deps)).issue!.key, "AZ1");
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

const noteFor = (found: typeof issue, fields: Record<string, unknown> = {}) => ({
  kind: "skipped" as const, key: found.key, rule: found.rule, file: found.file, line: found.line,
  message: found.message, reason: "risky", at: "2026-12-18T00:00:00.000Z", ...fields,
});

test("a remembered skip is not sent to Tirion again, but a changed issue is", async (t) => {
  const changed = { ...issues[1]!, line: 9 };
  const found = [issues[0]!, changed, issues[2]!];
  const { deps, prompts } = setup(t, { issues: found, tirion: choose("AZ2") });
  await deps.memory.remember(noteFor(issues[0]!));
  await deps.memory.remember(noteFor(issues[1]!));

  const result = await scout(fresh, deps);

  assert.deepEqual(result.issue, changed);
  assert.deepEqual(result.related, [issues[2]]);
  assert.ok(prompts[0]!.text.includes(JSON.stringify([changed, issues[2]])));
  assert.equal(prompts[0]!.text.includes('"AZ1"'), false);
  assert.match(prompts[0]!.text, /open its file at its line/);
  assert.equal(deps.log.read().at(-1)!.detail, "AZ2; remembered 1 risky; related AZ3");
  assert.equal(result.remembered, 1);
});

test("a finished note blocks an issue that has no branch", async (t) => {
  const { deps, prompts } = setup(t, { issues, tirion: choose(null) });
  await deps.memory.remember(noteFor(issues[0]!, { kind: "finished", outcome: "passed" }));

  await scout(fresh, deps);

  assert.equal(prompts[0]!.text.includes('"AZ1"'), false);
  assert.ok(prompts[0]!.text.includes('"AZ2"'));
});

test("issues with the same rule and file come along, in line order, and are logged", async (t) => {
  const other = { ...issue, key: "OTHER", rule: "typescript:S2" };
  const elsewhere = { ...issue, key: "FILE", file: "src/b.ts" };
  const found = [sibling("AZ1", 5), sibling("AZ3", 30), other, elsewhere, sibling("AZ2", 10), sibling("AZ4", 20)];
  const { deps } = setup(t, { issues: found, tirion: choose("AZ1", [{ key: "AZ4", reason: "risky" }]) });
  await deps.memory.remember(noteFor(sibling("AZ3", 30)));

  const result = await scout(fresh, deps);

  assert.equal(result.issue!.key, "AZ1");
  assert.deepEqual(result.related.map(({ key }) => key), ["AZ2"]);
  assert.equal(deps.log.read().at(-1)!.detail, "AZ1; remembered 1 risky; related AZ2; skipped AZ4 (risky)");
});

test("at most nine issues come along", async (t) => {
  const found = Array.from({ length: 12 }, (_, index) => sibling(`S${index}`, index + 1));
  const { deps } = setup(t, { issues: found, tirion: choose("S0") });
  const result = await scout(fresh, deps);
  assert.deepEqual(result.related.map(({ key }) => key), found.slice(1, 10).map(({ key }) => key));
});

test("a new skip is remembered once, and the log tells how many were remembered", async (t) => {
  const { deps } = setup(t, { issues: issues.slice(0, 3), tirion: choose(null, [{ key: "AZ2", reason: "risky" }]) });

  await scout(fresh, deps);
  const second = await scout(fresh, deps);

  const notes = await deps.memory.notes();
  assert.deepEqual(notes.map(({ key, kind, reason }) => [key, kind, reason]), [["AZ2", "skipped", "risky"]]);
  assert.equal(second.remembered, 1);
  assert.deepEqual(second.skipped, []);
  assert.equal(deps.log.read().at(-1)!.detail, "nothing chosen: why; remembered 1 risky");
});
