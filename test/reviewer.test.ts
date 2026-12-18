import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewer } from "../src/steps/reviewer.ts";
import { UsageLimitError } from "../src/tirion.ts";
import { onBranch, pass, setup } from "./helpers.ts";

test("the reviewer sees the issue and the diff, read-only", async (t) => {
  const { deps, branchWith, prompts } = setup(t, { tirion: () => "APPROVE\nSame behaviour." });
  branchWith("src/a.ts", "fixed\n");

  assert.deepEqual(await reviewer(onBranch(), deps), onBranch());

  const { text, args } = prompts[0]!;
  assert.ok(text.includes("Remove this"));
  assert.ok(text.includes("-old\n+fixed"));
  assert.deepEqual(args.slice(-2), ["--mode", "ask"]);
});

test("the reviewer sees the related issues and rejects a changed behaviour for any of them", async (t) => {
  const { deps, branchWith, prompts } = setup(t, { tirion: () => "APPROVE" });
  branchWith("src/a.ts", "fixed\n");
  const related = [{ ...onBranch().issue!, key: "AZ2", message: "Second one", line: 7 }];

  await reviewer(onBranch({ related }), deps);

  const { text } = prompts[0]!;
  assert.ok(text.includes(JSON.stringify(related)));
  assert.match(text, /changes behaviour for any of them/);
});

test("anything but the first word APPROVE is a rejection", async (t) => {
  for (const answer of ["REJECT: changes output", "APPROVED", "approve", "I APPROVE", ""]) {
    const { deps, branchWith } = setup(t, { tirion: () => answer });
    branchWith("src/a.ts", "fixed\n");
    const result = await reviewer(onBranch(), deps);
    assert.equal(result.status, "retry", answer);
    assert.equal(result.reason, `reviewer rejected: ${answer}`);
  }
});

test("a failed Tirion is a failed attempt, but a usage limit is not caught", async (t) => {
  const failed = setup(t, { tirion: () => ({ code: 1, stderr: "boom" }) });
  failed.branchWith("src/a.ts", "fixed\n");
  assert.equal((await reviewer(onBranch({ attempt: 2 }), failed.deps)).status, "dropped");

  const limited = setup(t, { tirion: () => ({ code: 75 }) });
  limited.branchWith("src/a.ts", "fixed\n");
  await assert.rejects(reviewer(onBranch(), limited.deps), UsageLimitError);
});

test("an incomplete run is a failed attempt for the reviewer", async (t) => {
  const stdout = JSON.stringify({ final_text: "APPROVE", outcome: { status: "incomplete" } });
  const { deps, branchWith } = setup(t, { tirion: () => ({ code: 1, stdout, stderr: "stopped early" }) });
  branchWith("src/a.ts", "fixed\n");
  const result = await reviewer(onBranch(), deps);
  assert.equal(result.status, "retry");
  assert.match(result.reason!, /^tirion failed with code 1: /);
});

test("a pass that does not need review is unchanged", async (t) => {
  const { deps, prompts } = setup(t);
  for (const given of [pass(), onBranch({ status: "retry" }), onBranch({ status: "passed" })]) {
    assert.equal(await reviewer(given, deps), given);
  }
  assert.equal(prompts.length, 0);
});
