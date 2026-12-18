import { git } from "../git.ts";
import { findPullRequest, openPullRequest } from "../github.ts";
import { pullRequestGate } from "../sonar.ts";
import type { Pass } from "../types.ts";
import { fail, fixTitle, logged, type Deps } from "./step.ts";

const pollMs = 30_000;
const waitMs = 20 * 60_000;

export async function gatekeeper(pass: Pass, deps: Deps): Promise<Pass> {
  if (pass.status !== "active" || !pass.branch) return pass;
  return logged(deps, "gatekeeper", pass, () => gate(pass, deps));
}

async function gate(pass: Pass, deps: Deps): Promise<Pass> {
  const { run, config } = deps;
  const branch = pass.branch!;
  if (!branch.startsWith("night/")) throw new Error(`refusing to push ${branch}: not a night/ branch`);

  const open = await findPullRequest(run, config, branch);
  // Only a drop closes one: a kill right after it must not open another.
  if (!open && (await findPullRequest(run, config, branch, "closed"))) {
    return { ...pass, status: "dropped", reason: "its pull request is already closed" };
  }
  await git(run, config, "push", "origin", `refs/heads/${branch}:refs/heads/${branch}`);
  const sha = await git(run, config, "rev-parse", `refs/heads/${branch}`);
  const { number, url } = open ?? (await openPullRequest(run, config, describe(pass)));

  const opened: Pass = { ...pass, prNumber: number, prUrl: url };
  const result = await awaitGate(deps, number, sha);
  if (result === "passed") return { ...opened, status: "passed" };
  if (result === "failed") return fail(deps, opened, "SonarQube quality gate failed");
  return fail(deps, opened, "no SonarQube result", true);
}

async function awaitGate({ fetcher, config, now, sleep }: Deps, number: number, sha: string) {
  const deadline = now().getTime() + waitMs;
  let result = await pullRequestGate(fetcher, config, number, sha);
  while (result === "pending" && now().getTime() < deadline) {
    await sleep(pollMs);
    result = await pullRequestGate(fetcher, config, number, sha);
  }
  return result;
}

function describe(pass: Pass) {
  const { key, message } = pass.issue!;
  const fixes = pass.related.length > 0
    ? `Fixes SonarQube issues:\n${[pass.issue!, ...pass.related].map((each) => `- ${each.key}: ${each.message}`).join("\n")}`
    : `Fixes SonarQube issue ${key}: ${message}`;
  return {
    branch: pass.branch!,
    title: fixTitle(pass),
    body: `${fixes}\n\nMade by Night Crew. Merging is up to you.`,
  };
}
