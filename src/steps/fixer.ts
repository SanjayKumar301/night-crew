import { git } from "../git.ts";
import type { Issue, Pass } from "../types.ts";
import { ask, fail, fixTitle, logged, maxReason, orFail, type Deps } from "./step.ts";

export async function fixer(pass: Pass, deps: Deps): Promise<Pass> {
  const { issue, status } = pass;
  if (!issue || (status !== "active" && status !== "retry")) return pass;
  const current: Pass = {
    ...pass,
    status: "active",
    attempt: status === "retry" ? 2 : pass.attempt,
    branch: `night/${issue.key}`,
    reason: null,
  };
  return logged(deps, "fixer", current, () => orFail(deps, current, () => fix(deps, current, issue, pass.reason)));
}

async function fix(deps: Deps, pass: Pass, issue: Issue, rejected: string | null): Promise<Pass> {
  const inRepo = (...args: string[]) => git(deps.run, deps.config, ...args);
  const mark = `${issue.key} ${pass.attempt}`;
  if (await checkOut(deps, pass, mark)) return pass;

  const before = await inRepo("rev-parse", "HEAD");
  const notes = await deps.memory.notes();
  const earlier = notes.findLast(({ kind, key, outcome }) => kind === "finished" && key === issue.key && outcome === "dropped");
  const { text } = await ask(deps, prompt(deps, issue, pass.related, rejected, earlier?.reason), false, `${pass.id} fixer`, true);
  // Should Tirion commit after all, keep its changes and drop its commits.
  await inRepo("reset", "--soft", before);
  await inRepo("add", "--all");
  // Tirion explains first, so its explanation keeps its start (unlike an error, whose cause is at the end).
  if (!(await inRepo("status", "--porcelain"))) return fail(deps, pass, `no change made: ${text.trim()}`.slice(0, maxReason));
  await inRepo(
    "commit", "-m", fixTitle(pass), "-m", `Night-Crew-Attempt: ${mark}`,
  );
  return pass;
}

/** Puts a clean copy of the issue's branch in place; true if this attempt is already committed on it. */
async function checkOut(deps: Deps, pass: Pass, mark: string): Promise<boolean> {
  const inRepo = (...args: string[]) => git(deps.run, deps.config, ...args);
  const branch = pass.branch!;
  const base = `origin/${deps.config.baseBranch}`;
  await inRepo("reset", "--hard");
  await inRepo("clean", "--force", "-d");
  await inRepo("fetch", "--prune", "origin");

  const refs = await inRepo(
    "for-each-ref", "--format=%(refname:short)", `refs/heads/${branch}`, `refs/remotes/origin/${branch}`,
  );
  // The local branch is listed first, and is ahead of the pushed one after a kill.
  const existing = refs.split("\n")[0];
  const marks = existing
    ? await inRepo("log", "--format=%(trailers:key=Night-Crew-Attempt,valueonly)", `${base}..${existing}`)
    : "";
  const done = marks.split("\n").includes(mark);
  // An unfinished first attempt starts again from the base branch.
  const start = existing && (done || pass.attempt === 2) ? existing : base;
  await inRepo("checkout", "--no-track", "-B", branch, start);
  return done;
}

// Single quotes keep PowerShell from reading *, spaces and the like; a quoted command needs & to run.
const quote = (arg: string) => (/^[\w./:=-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "''")}'`);
const commandLine = (command: string[]) => {
  const line = command.map(quote).join(" ");
  return line.startsWith("'") ? `& ${line}` : line;
};

function prompt({ config }: Deps, issue: Issue, related: Issue[], rejected: string | null, earlier?: string): string {
  const others = related.length > 0
    ? `\nFix these related issues too (same rule, same file):\n${JSON.stringify(related)}\nIf one of them cannot be fixed without changing behaviour, leave it as it is.\n`
    : "";
  const before = earlier ? `\nAn earlier attempt on this issue was dropped, so avoid its mistake: ${earlier}\n` : "";
  const again = before + (rejected ? `\nThe first attempt was rejected, so correct it: ${rejected}\n` : "");
  return `Fix this SonarQube issue in this repository:
${JSON.stringify(issue)}
${others}${again}
Rules:
- Fix only ${related.length > 0 ? "these issues" : "this issue"}, without changing behaviour.
- Do not edit anything under these protected paths: ${config.protectedPaths.join(", ")}
- Run the check commands below exactly as written, without adding files or options.
- Do not commit, push or switch branches. Leave the change in the working directory.

To verify the change, run only these commands:
${config.checks.map((command) => `  ${commandLine(command)}`).join("\n")}
Other checks may already fail without the change, so do not run them.
`;
}
