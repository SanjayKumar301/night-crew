import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run } from "./command.ts";

export class UsageLimitError extends Error {}
export class TirionError extends Error {}
/** The provider is down or failing: not the fix's fault, so no step counts it against the issue. */
export class ProviderError extends Error {}

const limits = [
  "usage limit", "usage_limit", "usage-limit", "usagelimit",
  "rate limit", "rate_limit", "rate-limit", "ratelimit",
  // Claude Code. The apostrophe in "You've" varies, so these start after it.
  "hit your session limit", "hit your weekly limit", "hit your opus limit", "hit your sonnet limit",
  "temporarily limiting requests",
  // Tirion
  "5-hour limit reached", "credit balance is too low", "allowance with the provider is used up",
];
const exit75 = /exit code:? 75\b/;
// Tirion's "connection lost": safe to run again, so the crew waits as it does for a limit.
const connectionLost = 75;

export async function askTirion(
  run: Run,
  request: { prompt: string; cwd: string; readOnly: boolean; timeoutMs: number },
): Promise<{ text: string; sessionId: string | null }> {
  // A file keeps long prompts clear of the command line's length limit.
  const dir = mkdtempSync(join(tmpdir(), "night-crew-prompt-"));
  try {
    const file = join(dir, "prompt.md");
    writeFileSync(file, request.prompt);
    const args = ["--prompt", `@${file}`, "--format", "result-json"];
    if (request.readOnly) args.push("--mode", "ask");
    const { code, stdout, stderr, timedOut } = await run("tirion", args, {
      cwd: request.cwd,
      timeoutMs: request.timeoutMs,
    });

    if (code !== 0 || timedOut) {
      const output = `${stdout}\n${stderr}`.trim();
      // Earlier lines list Tirion's tool calls, which can quote these words from the code.
      const end = output.slice(-2000).toLowerCase();
      const limited = code === connectionLost || exit75.test(end) || limits.some((phrase) => end.includes(phrase));
      const outage = end.includes("provider request failed") && !end.includes("invalid_request_error");
      const Failure = limited ? UsageLimitError : outage ? ProviderError : TirionError;
      const reason = timedOut ? "timed out" : `failed with code ${code}`;
      throw new Failure(`tirion ${reason}: ${output}`);
    }
    return answer(stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function answer(stdout: string): { text: string; sessionId: string | null } {
  let result: Record<string, unknown>;
  try {
    result = Object(JSON.parse(stdout));
  } catch {
    throw new TirionError(`tirion did not return JSON: ${stdout}`);
  }
  const { final_text: text, session_id: sessionId } = result;
  if (typeof text !== "string") throw new TirionError(`tirion returned no final_text: ${stdout}`);
  return { text, sessionId: typeof sessionId === "string" ? sessionId : null };
}
