import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import type { Run } from "../src/command.ts";
import { tirionReason } from "../src/steps/step.ts";
import { askTirion, ProviderError, TirionError, UsageLimitError } from "../src/tirion.ts";

const request = { prompt: "Fix it\n\"carefully\"", cwd: "work", readOnly: false, timeoutMs: 1000 };
const json = JSON.stringify({ final_text: "done", session_id: "s1" });

type Result = Awaited<ReturnType<Run>>;

function fakeRun(result: Partial<Result> = {}) {
  const calls: { command: string; args: string[]; cwd: string; timeoutMs: number; file: string; prompt: string }[] = [];
  const run: Run = async (command, args, options) => {
    const file = args[args.indexOf("--prompt") + 1]!.slice(1);
    calls.push({ command, args, ...options, file, prompt: readFileSync(file, "utf8") });
    return { code: 0, stdout: json, stderr: "", timedOut: false, ...result };
  };
  return { run, calls };
}

test("the prompt is passed in a temporary file that is deleted afterwards", async () => {
  const { run, calls } = fakeRun();
  await askTirion(run, request);
  const [call] = calls;
  assert.equal(call!.command, "tirion");
  assert.deepEqual(call!.args, ["--prompt", `@${call!.file}`, "--format", "result-json"]);
  assert.equal(call!.prompt, request.prompt);
  assert.equal(call!.cwd, "work");
  assert.equal(call!.timeoutMs, 1000);
  assert.equal(existsSync(call!.file), false);
});

test("a read-only request asks in ask mode", async () => {
  const { run, calls } = fakeRun();
  await askTirion(run, { ...request, readOnly: true });
  assert.deepEqual(calls[0]!.args.slice(2), ["--format", "result-json", "--mode", "ask"]);
});

test("the final text and session id come from the JSON", async () => {
  assert.deepEqual(await askTirion(fakeRun().run, request), { text: "done", sessionId: "s1" });
  const { run } = fakeRun({ stdout: JSON.stringify({ final_text: "done" }) });
  assert.deepEqual(await askTirion(run, request), { text: "done", sessionId: null });
});

test("a usage limit, rate limit or exit code 75 throws UsageLimitError", async () => {
  const limits: Partial<Result>[] = [
    { code: 1, stderr: "Claude usage limit reached" },
    { code: 1, stdout: '{"error":"429 rate_limit_error"}' },
    { code: 1, stderr: "Rate limit exceeded" },
    { code: 1, stderr: "worker failed with exit code 75" },
    { code: 75 },
  ];
  for (const result of limits) {
    const { run, calls } = fakeRun(result);
    await assert.rejects(askTirion(run, request), UsageLimitError, JSON.stringify(result));
    assert.equal(existsSync(calls[0]!.file), false);
  }
});

const creditTooLow = `error: provider request failed: Anthropic rejected request (invalid_request_error): Your credit balance is too low to access the Anthropic API. [...]
  next: your allowance with the provider is used up until your account with it has more: continue it in the session with \`tirion --resume sess_x\` once it does`;
const outage = "error: provider request failed: 404 Not Found: the server sent no error body";

test("the limit messages of Claude Code and Tirion throw UsageLimitError", async () => {
  const messages = [
    "You've hit your session limit",
    "You’ve hit your weekly limit",
    "You've hit your Opus limit",
    "You’ve hit your Sonnet limit",
    "Usage limit reached",
    "Server is temporarily limiting requests",
    "Monthly usage limit reached",
    "5-hour limit reached",
    creditTooLow,
    "error: provider request failed: Your credit balance is too low",
    "next: your allowance with the provider is used up",
  ];
  for (const stderr of messages) {
    await assert.rejects(askTirion(fakeRun({ code: 1, stderr }).run, request), UsageLimitError, stderr);
  }
});

test("a provider outage throws ProviderError, which is not a TirionError", async () => {
  for (const result of [{ code: 1, stderr: outage }, { code: 143, timedOut: true, stderr: outage }]) {
    await assert.rejects(
      askTirion(fakeRun(result).run, request),
      (error) => error instanceof ProviderError && !(error instanceof TirionError),
      JSON.stringify(result),
    );
  }
});

test("only the last 2000 characters of the output are searched for these messages", async () => {
  for (const message of ["You've hit your session limit", "exit code 75", outage]) {
    const stderr = `${message}\n${"x".repeat(2000)}\nboom`;
    await assert.rejects(askTirion(fakeRun({ code: 1, stderr }).run, request), TirionError, message);
  }
  const stderr = `${"x".repeat(3000)}\n${outage}`;
  await assert.rejects(askTirion(fakeRun({ code: 1, stderr }).run, request), ProviderError);
});

test("a long result on stdout does not hide the cause at the end of stderr", async () => {
  const cause = "You've hit your session limit";
  const stdout = JSON.stringify({ final_text: "x".repeat(2000) });
  await assert.rejects(askTirion(fakeRun({ code: 1, stdout, stderr: cause }).run, request), (error) => {
    assert.ok(error instanceof UsageLimitError);
    assert.ok(error.message.slice(-2000).endsWith(cause));
    assert.ok(tirionReason(error).endsWith(cause));
    return true;
  });
});

test("other failures throw TirionError", async () => {
  const failures: Partial<Result>[] = [
    { code: 1, stderr: "boom" },
    { code: 1, stderr: "error: provider request failed: rejected request (invalid_request_error): prompt is too long" },
    { code: 1, stderr: "worker failed with exit code 750" },
    { code: 143, timedOut: true },
    { stdout: "not JSON" },
    { stdout: "null" },
    { stdout: "{}" },
  ];
  for (const result of failures) {
    await assert.rejects(askTirion(fakeRun(result).run, request), TirionError, JSON.stringify(result));
  }
});

test("a successful answer about rate limits is not an error", async () => {
  const { run } = fakeRun({ stdout: JSON.stringify({ final_text: "added a rate limit" }) });
  assert.equal((await askTirion(run, request)).text, "added a rate limit");
});
