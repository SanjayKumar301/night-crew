import assert from "node:assert/strict";
import { test } from "node:test";
import { tirionReason } from "../src/steps/step.ts";
import { askTirion, ProviderError, TirionError, UsageLimitError } from "../src/tirion.ts";
import type { TirionWorker } from "../src/worker.ts";

const request = { prompt: "Fix it\n\"carefully\"", cwd: "work", readOnly: false, timeoutMs: 1000, label: "p1 fixer" };
const json = JSON.stringify({ final_text: "done", session_id: "s1" });

type Result = Awaited<ReturnType<TirionWorker>>;

function fakeWorker(result: Partial<Result> = {}) {
  const calls: Parameters<TirionWorker>[0][] = [];
  const worker: TirionWorker = async (call) => {
    calls.push(call);
    return { code: 0, stdout: json, stderr: "", timedOut: false, ...result };
  };
  return { worker, calls };
}

test("the prompt goes to the worker, not to a file or an argument", async () => {
  const { worker, calls } = fakeWorker();
  await askTirion(worker, request);
  assert.deepEqual(calls, [{
    prompt: request.prompt, cwd: "work", args: ["--format", "result-json"], timeoutMs: 1000, label: "p1 fixer",
  }]);
});

test("a read-only request asks in ask mode", async () => {
  const { worker, calls } = fakeWorker();
  await askTirion(worker, { ...request, readOnly: true });
  assert.deepEqual(calls[0]!.args, ["--format", "result-json", "--mode", "ask"]);
});

test("the final text and session id come from the JSON", async () => {
  assert.deepEqual(await askTirion(fakeWorker().worker, request), { text: "done", sessionId: "s1", incomplete: false });
  const { worker } = fakeWorker({ stdout: JSON.stringify({ final_text: "done" }) });
  assert.deepEqual(await askTirion(worker, request), { text: "done", sessionId: null, incomplete: false });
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
    await assert.rejects(askTirion(fakeWorker(result).worker, request), UsageLimitError, JSON.stringify(result));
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
    await assert.rejects(askTirion(fakeWorker({ code: 1, stderr }).worker, request), UsageLimitError, stderr);
  }
});

test("a provider outage throws ProviderError, which is not a TirionError", async () => {
  for (const result of [{ code: 1, stderr: outage }, { code: 143, timedOut: true, stderr: outage }]) {
    await assert.rejects(
      askTirion(fakeWorker(result).worker, request),
      (error) => error instanceof ProviderError && !(error instanceof TirionError),
      JSON.stringify(result),
    );
  }
});

test("only the last 2000 characters of the output are searched for these messages", async () => {
  for (const message of ["You've hit your session limit", "exit code 75", outage]) {
    const stderr = `${message}\n${"x".repeat(2000)}\nboom`;
    await assert.rejects(askTirion(fakeWorker({ code: 1, stderr }).worker, request), TirionError, message);
  }
  const stderr = `${"x".repeat(3000)}\n${outage}`;
  await assert.rejects(askTirion(fakeWorker({ code: 1, stderr }).worker, request), ProviderError);
});

test("a long result on stdout does not hide the cause at the end of stderr", async () => {
  const cause = "You've hit your session limit";
  const stdout = JSON.stringify({ final_text: "x".repeat(2000) });
  await assert.rejects(askTirion(fakeWorker({ code: 1, stdout, stderr: cause }).worker, request), (error) => {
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
    await assert.rejects(askTirion(fakeWorker(result).worker, request), TirionError, JSON.stringify(result));
  }
});

const incompleteOutput = (final_text: string, status = "incomplete") =>
  JSON.stringify({ final_text, session_id: "s1", outcome: { status } });

test("an incomplete run that failed with code 1 returns its answer", async () => {
  const stdout = incompleteOutput("fixed it");
  const stderr = "stopped early ... Completion recovery stopped: the check still fails";
  assert.deepEqual(
    await askTirion(fakeWorker({ code: 1, stdout, stderr }).worker, request),
    { text: "fixed it", sessionId: "s1", incomplete: true },
  );
});

test("other failed runs with a result still throw", async () => {
  const failures: Partial<Result>[] = [
    { code: 2, stdout: incompleteOutput("x") },
    { code: 1, stdout: incompleteOutput("x", "failed") },
    { code: 1, stdout: JSON.stringify({ final_text: "x" }) },
    { code: 1, stdout: JSON.stringify({ outcome: { status: "incomplete" } }) },
    { code: 1, timedOut: true, stdout: incompleteOutput("x") },
    { code: 1, stdout: "not JSON" },
  ];
  for (const result of failures) {
    await assert.rejects(askTirion(fakeWorker(result).worker, request), TirionError, JSON.stringify(result));
  }
});

test("a limit message in an incomplete run is still a UsageLimitError", async () => {
  const stdout = incompleteOutput("x");
  await assert.rejects(askTirion(fakeWorker({ code: 1, stdout, stderr: "You've hit your session limit" }).worker, request), UsageLimitError);
});

test("a successful answer about rate limits is not an error", async () => {
  const { worker } = fakeWorker({ stdout: JSON.stringify({ final_text: "added a rate limit" }) });
  assert.equal((await askTirion(worker, request)).text, "added a rate limit");
});
