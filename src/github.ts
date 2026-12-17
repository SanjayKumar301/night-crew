import type { Run } from "./command.ts";
import type { Config } from "./config.ts";

type PullRequest = { number: number; url: string };

const timeoutMs = 60_000;

// Every call names the fork, so none can reach the original project.
async function gh(run: Run, config: Config, command: string, args: string[]): Promise<string> {
  const { code, stdout, stderr } = await run("gh", ["pr", command, ...args], { cwd: config.workdir, timeoutMs });
  if (code !== 0) throw new Error(`gh pr ${command} failed with code ${code}: ${stderr.trim()}`);
  return stdout;
}

export async function findPullRequest(
  run: Run,
  config: Config,
  branch: string,
  state: "open" | "closed" = "open",
): Promise<PullRequest | null> {
  const found = await gh(run, config, "list", [
    "--repo", config.repo, "--head", branch, "--state", state, "--json", "number,url",
  ]);
  return (JSON.parse(found) as PullRequest[])[0] ?? null;
}

export async function openPullRequest(
  run: Run,
  config: Config,
  { branch, title, body }: { branch: string; title: string; body: string },
): Promise<PullRequest> {
  const output = await gh(run, config, "create", [
    "--repo", config.repo, "--base", config.baseBranch, "--head", branch, "--title", title, "--body", body,
  ]);
  const [url, number] = output.match(/https:\/\/\S+\/pull\/(\d+)/) ?? [];
  if (!url) throw new Error(`gh pr create printed no pull request URL: ${output}`);
  return { number: Number(number), url };
}

export async function closePullRequest(run: Run, config: Config, number: number, comment: string): Promise<void> {
  await gh(run, config, "close", [String(number), "--repo", config.repo, "--comment", comment]);
}
