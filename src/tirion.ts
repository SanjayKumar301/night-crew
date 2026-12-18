import type { TirionWorker } from "./worker.ts";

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
  worker: TirionWorker,
  request: { prompt: string; cwd: string; readOnly: boolean; timeoutMs: number; label: string },
): Promise<Answer> {
  const { prompt, cwd, timeoutMs, label } = request;
  const args = ["--format", "result-json"];
  if (request.readOnly) args.push("--mode", "ask");
  // The worker sends the prompt on stdin, which keeps it clear of the command line's length limit.
  const { code, stdout, stderr, timedOut } = await worker({ prompt, cwd, args, timeoutMs, label });

  if (code !== 0 || timedOut) {
    const output = `${stdout}\n${stderr}`.trim();
    // Earlier lines list Tirion's tool calls, which can quote these words from the code.
    const end = output.slice(-2000).toLowerCase();
    const limited = code === connectionLost || exit75.test(end) || limits.some((phrase) => end.includes(phrase));
    const outage = end.includes("provider request failed") && !end.includes("invalid_request_error");
    const Failure = limited ? UsageLimitError : outage ? ProviderError : TirionError;
    if (Failure === TirionError && code === 1 && !timedOut) {
      const partial = incomplete(stdout);
      if (partial) return partial;
    }
    throw new Failure(failureMessage({ code, stdout, stderr, timedOut }));
  }
  return answer(stdout);
}

export type Answer = { text: string; sessionId: string | null; incomplete?: boolean };

/** What a failed run reads as: `tirion failed with code 1: output`. */
export function failureMessage({ code, stdout, stderr, timedOut }: { code: number | null; stdout: string; stderr: string; timedOut: boolean }) {
  return `tirion ${timedOut ? "timed out" : `failed with code ${code}`}: ${`${stdout}\n${stderr}`.trim()}`;
}

/** Tirion's own verification failed, but it did finish: its answer is still there. */
function incomplete(stdout: string): Answer | null {
  let result: unknown;
  try {
    result = JSON.parse(stdout);
  } catch {
    return null;
  }
  const { final_text: text, session_id: sessionId, outcome } = Object(result);
  if (typeof text !== "string" || Object(outcome).status !== "incomplete") return null;
  return { text, sessionId: typeof sessionId === "string" ? sessionId : null, incomplete: true };
}

function answer(stdout: string): Answer {
  let result: Record<string, unknown>;
  try {
    result = Object(JSON.parse(stdout));
  } catch {
    throw new TirionError(`tirion did not return JSON: ${stdout}`);
  }
  const { final_text: text, session_id: sessionId } = result;
  if (typeof text !== "string") throw new TirionError(`tirion returned no final_text: ${stdout}`);
  return { text, sessionId: typeof sessionId === "string" ? sessionId : null, incomplete: false };
}
