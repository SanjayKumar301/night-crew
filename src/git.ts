import type { Run } from "./command.ts";
import type { Config } from "./config.ts";

const timeoutMs = 120_000;

/** Runs git in the target's working directory and returns what it prints. */
export async function git(run: Run, config: Config, ...args: string[]): Promise<string> {
  const { code, stdout, stderr } = await run("git", args, { cwd: config.workdir, timeoutMs });
  if (code !== 0) throw new Error(`git ${args[0]} failed with code ${code}: ${stderr.trim()}`);
  return stdout.trim();
}
