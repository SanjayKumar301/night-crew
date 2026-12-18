import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fixer } from "../src/steps/fixer.ts";
import { UsageLimitError } from "../src/tirion.ts";
import { onBranch, pass, setup, type World } from "./helpers.ts";

/** A repository where Tirion writes `text` to src/a.ts on each call. */
function fixing(t: TestContext, world: World = {}) {
  let calls = 0;
  const repo = setup(t, {
    tirion: () => {
      repo.write("src/a.ts", `fix ${++calls}\n`);
      return "done";
    },
    ...world,
  });
  return repo;
}

const commits = (git: (...args: string[]) => string) => git("log", "--format=%B", "origin/main..night/AZ1");

test("the fix is committed on the issue's branch with an attempt trailer", async (t) => {
  const { deps, git, write, prompts } = fixing(t);
  write("leftover.txt", "from a killed run");
  write("test/a.test.ts", "half edited");

  const result = await fixer(pass(), deps);

  assert.deepEqual(result, onBranch());
  assert.equal(git("branch", "--show-current"), "night/AZ1");
  assert.match(commits(git), /Night-Crew-Attempt: AZ1 1/);
  assert.equal(git("diff", "--name-only", "origin/main...HEAD"), "src/a.ts");
  assert.equal(git("status", "--porcelain"), "");
  const { text, args } = prompts[0]!;
  for (const needed of ["AZ1", "Remove this", "test/", "Do not commit", "behaviour"]) assert.ok(text.includes(needed));
  assert.equal(args.includes("--mode"), false);
});

test("a grouped fix lists every issue, may leave one that would change behaviour, and is titled by the count", async (t) => {
  const { deps, git, prompts } = fixing(t);
  const related = [{ ...pass().issue!, key: "AZ2", message: "Second one", line: 7 }];

  await fixer(pass({ related }), deps);

  const { text } = prompts[0]!;
  assert.ok(text.includes(JSON.stringify(related)));
  assert.match(text, /leave it as it is/);
  assert.equal(commits(git).split("\n")[0], "Fix 2 SonarQube typescript:S1 issues in src/a.ts");
});

test("the prompt names the configured checks as the only ones to run, ready for PowerShell", async (t) => {
  const { deps, prompts } = fixing(t);
  deps.config.checks = [
    ["bun", "run", "typecheck"],
    ["bun", "test", "--path-ignore-patterns=**/a b.spec.ts", "it's", "@x", "a,b"],
    ["C:/Program Files/bun.exe", "test"],
  ];

  await fixer(pass(), deps);

  const { text } = prompts[0]!;
  assert.ok(text.includes([
    "  bun run typecheck",
    "  bun test '--path-ignore-patterns=**/a b.spec.ts' 'it''s' '@x' 'a,b'",
    "  & 'C:/Program Files/bun.exe' test",
  ].join("\n")), text);
  assert.match(text, /run only these commands/);
  assert.match(text, /Other checks may already fail without the change/);
});

test("the branch starts from the freshly fetched base branch", async (t) => {
  const { deps, git, write } = fixing(t);
  git("checkout", "-b", "other");
  write("new.txt", "merged overnight");
  git("add", "-A");
  git("commit", "-m", "Upstream");
  const head = git("rev-parse", "HEAD");
  git("push", "origin", "HEAD:main");
  git("update-ref", "refs/remotes/origin/main", "HEAD~1");

  await fixer(pass(), deps);

  assert.equal(git("rev-parse", "night/AZ1~1"), head);
});

test("an attempt that is already committed does not call Tirion again", async (t) => {
  const { deps, git, prompts } = fixing(t);
  await fixer(pass(), deps);
  assert.deepEqual(await fixer(pass(), deps), onBranch());
  assert.equal(prompts.length, 1);

  const retry = onBranch({ status: "retry", reason: "reviewer said no" });
  const second = onBranch({ attempt: 2 });
  assert.deepEqual(await fixer(retry, deps), second);
  assert.deepEqual(await fixer(retry, deps), second);
  assert.equal(prompts.length, 2);
  assert.ok(prompts[1]!.text.includes("reviewer said no"));
  assert.match(commits(git), /AZ1 2[\s\S]*AZ1 1/);
  assert.equal(git("rev-list", "--count", "origin/main..night/AZ1"), "2");
});

test("a commit that only exists on origin still counts", async (t) => {
  const { deps, git, prompts } = fixing(t);
  await fixer(pass(), deps);
  git("push", "origin", "night/AZ1");
  git("checkout", "main");
  git("branch", "-D", "night/AZ1");

  await fixer(pass(), deps);

  assert.equal(prompts.length, 1);
  assert.match(commits(git), /AZ1 1/);
});

test("a commit made by Tirion is replaced by the crew's own", async (t) => {
  const repo = fixing(t, {
    tirion: () => {
      repo.write("src/a.ts", "fixed\n");
      repo.git("commit", "-am", "Tirion commits anyway");
      return "done";
    },
  });

  assert.equal((await fixer(pass(), repo.deps)).status, "active");

  assert.equal(repo.git("rev-list", "--count", "origin/main..HEAD"), "1");
  assert.match(commits(repo.git), /AZ1 1/);
});

test("no changed files is a failed attempt, then a drop", async (t) => {
  const { deps } = setup(t, { tirion: () => "Nothing to fix here." });
  const reason = "no change made: Nothing to fix here.";
  const first = await fixer(pass(), deps);
  assert.deepEqual(first, onBranch({ status: "retry", reason }));
  const second = await fixer(first, deps);
  assert.deepEqual(second, onBranch({ status: "dropped", attempt: 2, reason }));
  assert.equal(deps.log.read().at(-1)!.detail, `AZ1: ${reason}`);
});

test("a long explanation of no change keeps its start", async (t) => {
  const explanation = `Leaving it: the argument is used. ${"More detail. ".repeat(80)}`;
  const { deps } = setup(t, { tirion: () => explanation });
  const { reason } = await fixer(pass(), deps);
  assert.ok(reason!.startsWith("no change made: Leaving it: the argument is used."));
  assert.ok(reason!.length <= 500);
});

test("a failed Tirion is a failed attempt, with a short reason that keeps the end", async (t) => {
  const { deps } = setup(t, { tirion: () => ({ code: 1, stderr: `${"x".repeat(900)}the cause` }) });
  const result = await fixer(pass(), deps);
  assert.equal(result.status, "retry");
  assert.match(result.reason!, /^tirion failed with code 1: x/);
  assert.match(result.reason!, /xthe cause$/);
  assert.equal(result.reason!.length, 500);
});

const incomplete = (text: string) => ({
  code: 1, stderr: "stopped early ... Completion recovery stopped",
  stdout: JSON.stringify({ final_text: text, outcome: { status: "incomplete" } }),
});

test("an incomplete run with a change is committed like any other", async (t) => {
  const repo = setup(t, { tirion: () => { repo.write("src/a.ts", "fixed\n"); return incomplete("fixed"); } });
  const result = await fixer(pass(), repo.deps);
  assert.deepEqual(result, onBranch());
  assert.equal(repo.git("diff", "--name-only", "origin/main...HEAD"), "src/a.ts");
});

test("an incomplete run without a change is a failed attempt", async (t) => {
  const { deps } = setup(t, { tirion: () => incomplete("lint still fails") });
  assert.deepEqual(await fixer(pass(), deps), onBranch({ status: "retry", reason: "no change made: lint still fails" }));
});

test("the prompt says to run the checks exactly as written", async (t) => {
  const { deps, prompts } = fixing(t);
  await fixer(pass(), deps);
  assert.match(prompts[0]!.text, /exactly as written, without adding files or options/);
});

test("a limit message in an incomplete run is a usage limit", async (t) => {
  const { deps } = setup(t, { tirion: () => ({ ...incomplete("x"), stderr: "You've hit your session limit" }) });
  await assert.rejects(fixer(pass(), deps), UsageLimitError);
});

test("a final drop closes the pull request of the first attempt", async (t) => {
  const { deps, pulls } = setup(t);
  pulls.push({ number: 1, url: "u", head: "night/AZ1", state: "open" });
  await fixer(onBranch({ status: "retry", reason: "gate failed" }), deps);
  assert.equal(pulls[0]!.state, "closed");
  assert.equal(pulls[0]!.comment, "no change made: ");
});

test("a usage limit is not caught and keeps the attempt", async (t) => {
  const { deps } = setup(t, { tirion: () => ({ code: 75 }) });
  await assert.rejects(fixer(pass(), deps), UsageLimitError);
});

test("a pass without an issue, or already over, is unchanged", async (t) => {
  const { deps, prompts } = fixing(t);
  const given = [pass({ issue: null }), onBranch({ status: "passed" }), onBranch({ status: "dropped" }), pass({ status: "idle" })];
  for (const each of given) assert.equal(await fixer(each, deps), each);
  assert.equal(prompts.length, 0);
});

test("an earlier dropped attempt's reason goes into the prompt", async (t) => {
  const { deps, prompts } = fixing(t);
  const { key, rule, file, line, message } = pass().issue!;
  const note = { key, rule, file, line, message, at: "2026-12-18T00:00:00.000Z" };
  await deps.memory.remember({ ...note, kind: "finished", outcome: "passed", reason: "https://github.com/me/fork/pull/1" });
  await deps.memory.remember({ ...note, kind: "finished", outcome: "dropped", reason: "lint failed on the parser" });

  await fixer(pass(), deps);

  assert.match(prompts[0]!.text, /earlier attempt.*lint failed on the parser/s);
  assert.equal(prompts[0]!.text.includes("pull/1"), false);
});
