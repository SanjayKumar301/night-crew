import { git } from "../git.ts";
import type { Pass } from "../types.ts";
import { fail, logged, maxReason, type Deps } from "./step.ts";

const timeoutMs = 15 * 60_000;

export async function checker(pass: Pass, deps: Deps): Promise<Pass> {
  if (pass.status !== "active" || !pass.branch) return pass;
  return logged(deps, "checker", pass, () => check(pass, deps));
}

async function check(pass: Pass, deps: Deps): Promise<Pass> {
  const { baseBranch, checks, protectedPaths, workdir } = deps.config;
  // Without renames a moved file also shows under its old path; -z leaves unusual names unquoted.
  const diff = await git(
    deps.run, deps.config, "diff", "--name-only", "--no-renames", "-z", `origin/${baseBranch}...HEAD`,
  );
  const files = diff.split("\0").filter(Boolean);
  if (files.length === 0) return fail(deps, pass, "no change made");

  const isProtected = (file: string) =>
    protectedPaths.some((path) => file === path || file.startsWith(path.endsWith("/") ? path : `${path}/`));
  const touched = files.filter(isProtected);
  if (touched.length > 0) return fail(deps, pass, `changed protected files: ${touched.join(", ")}`);

  for (const [command, ...args] of checks) {
    const { code, stdout, stderr, timedOut } = await deps.run(command!, args, { cwd: workdir, timeoutMs });
    if (code === 0 && !timedOut) continue;
    const name = `"${[command, ...args].join(" ")}" ${timedOut ? "timed out" : "failed"}`;
    // The end of the output is where the failure is told.
    const output = `${stdout}\n${stderr}`.trim().slice(name.length + ": ".length - maxReason);
    return fail(deps, pass, `${name}: ${output}`);
  }
  return pass;
}
