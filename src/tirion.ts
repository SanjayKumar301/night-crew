import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run } from "./command.ts";

export class UsageLimitError extends Error {}
export class TirionError extends Error {}

const limit = /usage[ _-]?limit|rate[ _-]?limit|exit code:? 75\b/i;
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
      const output = `${stderr}\n${stdout}`.trim();
      const Failure = code === connectionLost || limit.test(output) ? UsageLimitError : TirionError;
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
