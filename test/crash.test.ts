import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs, { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { loadCheckpoint, saveCheckpoint } from "../src/checkpoint.ts";
import { UsageLimitError } from "../src/tirion.ts";
import { runPass } from "../src/workflow.ts";
import { issue, setup, sibling, type World } from "./helpers.ts";

const script = fileURLToPath(new URL("crash-pass.ts", import.meta.url));

function temporary(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "night-crew-crash-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Runs the fixture, killing it once it says it is hanging. */
function child(args: string[]): Promise<{ output: string; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    const started = spawn(process.execPath, [script, ...args], { stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
    let output = "";
    let errors = "";
    started.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
      if (output.includes("hanging")) started.kill("SIGKILL");
    });
    started.stderr.setEncoding("utf8").on("data", (chunk: string) => (errors += chunk));
    started.on("error", reject);
    started.on("close", (code, signal) => {
      if (code === 0 || signal) resolve({ output, signal });
      else reject(new Error(`fixture failed with code ${code}: ${errors}`));
    });
  });
}

/** A world where Tirion scouts, fixes and approves; `answer` can override any call. */
function crew(t: TestContext, world: World = {}, answer: (prompt: string) => ReturnType<NonNullable<World["tirion"]>> | undefined = () => undefined) {
  const repo = setup(t, {
    ...world,
    tirion: (prompt) => {
      const given = answer(prompt);
      if (given !== undefined) return given;
      if (prompt.startsWith("Choose one")) return JSON.stringify({ key: issue.key, reason: "small", skipped: [] });
      if (prompt.startsWith("Review this")) return "APPROVE";
      repo.write("src/a.ts", `fixed ${repo.prompts.length}\n`);
      return "done";
    },
  });
  const file = join(temporary(t), "state", "checkpoint.json");
  const called = (start: string) => repo.prompts.filter(({ text }) => text.startsWith(start)).length;
  const records = () => repo.deps.log.read().filter(({ step }) => step === "record");
  return { ...repo, file, called, records };
}

test("killed during review1, a second process finishes without repeating scout or fix1", async (t) => {
  const dir = temporary(t);
  const calls = () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n");

  assert.equal((await child([dir, "review"])).signal, "SIGKILL");
  assert.deepEqual(calls(), ["scout", "fix", "review"]);
  assert.ok(existsSync(join(dir, "checkpoint.json")));

  assert.match((await child([dir])).output, /passed/);
  assert.deepEqual(calls(), ["scout", "fix", "review", "review"]);
  assert.equal(existsSync(join(dir, "checkpoint.json")), false);
  const log = readFileSync(join(dir, "log.jsonl"), "utf8");
  assert.match(log, /"step":"shift","event":"resumed","detail":"review1"/);
});

test("a pass runs every step once, records it and deletes the checkpoint", async (t) => {
  const { deps, file, called, records, pulls } = crew(t);

  const result = await runPass(deps, file);

  assert.equal(result.status, "passed");
  assert.equal(result.attempt, 1);
  assert.deepEqual([called("Choose one"), called("Fix this"), called("Review this")], [1, 1, 1]);
  assert.equal(pulls.length, 1);
  assert.deepEqual(records().map(({ passId, event, detail }) => ({ passId, event, detail })), [
    { passId: result.id, event: "passed", detail: `AZ1: ${result.prUrl}` },
  ]);
  assert.equal(existsSync(file), false);
});

test("three issues of one rule in one file make one pass, one pull request, three finished notes", async (t) => {
  const found = [issue, sibling("AZ2", 2), sibling("AZ3", 3), { ...issue, key: "AZ4", file: "src/b.ts" }];
  const { deps, file, called, pulls, prompts } = crew(t, { issues: found });

  const result = await runPass(deps, file);

  assert.equal(result.status, "passed");
  assert.deepEqual(result.related.map(({ key }) => key), ["AZ2", "AZ3"]);
  assert.equal(pulls.length, 1);
  assert.equal(called("Fix this"), 1);
  assert.ok(prompts.every(({ text }) => !text.startsWith("Fix this") || text.includes('"AZ3"')));
  assert.deepEqual((await deps.memory.notes()).map(({ key, kind }) => [key, kind]), [
    ["AZ1", "finished"], ["AZ2", "finished"], ["AZ3", "finished"],
  ]);
  assert.equal(deps.log.read().findLast(({ step }) => step === "record")!.detail, `AZ1: ${result.prUrl} (+2 related)`);
});

test("a checkpoint from before related existed still resumes", async (t) => {
  let limited = true;
  const { deps, file } = crew(t, {}, (prompt) =>
    limited && prompt.startsWith("Fix this") ? { code: 1, stdout: "", stderr: "usage limit reached" } : undefined);
  await assert.rejects(runPass(deps, file), UsageLimitError);
  const saved = readFileSync(file, "utf8");
  assert.ok(saved.includes('"related"'));
  writeFileSync(file, JSON.stringify(JSON.parse(saved), (key, value: unknown) => (key === "related" ? undefined : value)));
  assert.equal(readFileSync(file, "utf8").includes('"related"'), false);
  limited = false;

  const result = await runPass(deps, file);

  assert.equal(result.status, "passed");
  assert.deepEqual(result.related, []);
});

test("a rejected first fix goes back to the fixer once", async (t) => {
  let reviews = 0;
  const { deps, file, called } = crew(t, {}, (prompt) =>
    prompt.startsWith("Review this") && ++reviews === 1 ? "REJECT: changes behaviour" : undefined);

  const result = await runPass(deps, file);

  assert.equal(result.status, "passed");
  assert.equal(result.attempt, 2);
  assert.equal(called("Fix this"), 2);
});

test("a usage limit is rethrown and the next call resumes at that step", async (t) => {
  let limited = true;
  const { deps, file, called, records } = crew(t, {}, (prompt) =>
    limited && prompt.startsWith("Fix this") ? { code: 1, stdout: "", stderr: "usage limit reached" } : undefined);

  await assert.rejects(runPass(deps, file), UsageLimitError);
  assert.ok(existsSync(file));
  assert.equal(records().length, 0);
  limited = false;
  const result = await runPass(deps, file);

  assert.equal(result.status, "passed");
  assert.equal(result.attempt, 1);
  assert.equal(called("Choose one"), 1);
  const resumed = deps.log.read().filter(({ event }) => event === "resumed");
  assert.deepEqual(resumed.map(({ passId, step, detail }) => ({ passId, step, detail })), [
    { passId: result.id, step: "shift", detail: "fix1" },
  ]);
});

test("any other error from a step is rethrown as it is", async (t) => {
  const { deps, file } = crew(t);
  const broken = new Error("SonarQube is down");

  const failing = { ...deps, fetcher: (async () => Promise.reject(broken)) as typeof fetch };

  await assert.rejects(runPass(failing, file), (error) => error === broken);
  assert.equal((await runPass(deps, file)).status, "passed");
});

test("killed after the record, it is not written twice", async (t) => {
  const { deps, file, records } = crew(t);
  const kept = `${file}.kept`;
  const append = deps.log.append.bind(deps.log);
  deps.log.append = (entry) => {
    if (entry.step === "record") copyFileSync(file, kept);
    return append(entry);
  };
  const first = await runPass(deps, file);
  copyFileSync(kept, file);

  assert.deepEqual(await runPass(deps, file), first);
  assert.equal(records().length, 1);
  assert.equal(existsSync(file), false);
});

test("killed before the checkpoint was deleted, the pass is not run again", async (t) => {
  const { deps, file, records, prompts, pulls } = crew(t);
  const remove = fs.rmSync;
  const mocked = t.mock.method(fs, "rmSync", (path: string, options?: fs.RmOptions) => {
    if (path === file) throw new Error("killed");
    remove(path, options);
  });
  syncBuiltinESMExports();
  await assert.rejects(runPass(deps, file), /killed/);
  mocked.mock.restore();
  syncBuiltinESMExports();
  const calls = prompts.length;

  const result = await runPass(deps, file);

  assert.equal(result.status, "passed");
  assert.equal(prompts.length, calls);
  assert.equal(pulls.length, 1);
  assert.equal(records().length, 1);
  assert.equal(existsSync(file), false);
});

test("a checkpoint that cannot be read is an error naming the file, and nothing starts", async (t) => {
  const { deps, file, prompts } = crew(t);
  mkdirSync(join(file, ".."), { recursive: true });

  for (const text of ["", '{"id":', "{}", "null"]) {
    writeFileSync(file, text);
    await assert.rejects(runPass(deps, file), (error: Error) => error.message.includes(file));
    assert.equal(readFileSync(file, "utf8"), text);
  }
  assert.equal(prompts.length, 0);
  assert.deepEqual(deps.log.read(), []);
});

test("a checkpoint is written to a temporary file, then renamed", (t) => {
  const file = join(temporary(t), "checkpoint.json");
  const checkpoint = (id: string) => ({
    id, phase: "after_superstep" as const, superstep: 0, createdAt: "", completedNodeIds: [], scheduledNodeIds: [],
    matchedEdgeIds: [], nextNodeIds: [], state: { input: {} },
  });
  saveCheckpoint(file, checkpoint("first"));
  assert.equal(existsSync(`${file}.tmp`), false);

  // With the temporary file's place taken, the write fails and the old checkpoint is whole.
  mkdirSync(`${file}.tmp`);
  assert.throws(() => saveCheckpoint(file, checkpoint("second")));
  assert.equal(loadCheckpoint(file)!.id, "first");
});

test("a checkpoint that cannot be saved stops the pass", async (t) => {
  const { deps, file, prompts } = crew(t);
  mkdirSync(`${file}.tmp`, { recursive: true });

  await assert.rejects(runPass(deps, file), (error: Error) => error.message.includes("checkpoint.json.tmp"));
  assert.equal(prompts.length, 0);
});
