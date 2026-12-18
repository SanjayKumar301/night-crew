import type { Run } from "../command.ts";
import type { Config } from "../config.ts";
import { closePullRequest, findPullRequest } from "../github.ts";
import type { ShiftLog } from "../log.ts";
import type { CrewMemory } from "../memory.ts";
import { askTirion, failureMessage, TirionError } from "../tirion.ts";
import type { Pass } from "../types.ts";
import type { TirionWorker } from "../worker.ts";

export type Deps = {
  config: Config;
  log: ShiftLog;
  memory: CrewMemory;
  run: Run;
  worker: TirionWorker;
  fetcher: typeof fetch;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
};

export const maxReason = 500;

/** `name: output`, cut to `maxReason` from the front of the output: its end is where the failure is told. */
export const withEnd = (name: string, output: string) =>
  `${name}: ${output.slice(name.length + ": ".length - maxReason)}`;

/** `what happened: output`, shortened in the output. Without such a start, only the end is kept. */
export function shortReason(message: string): string {
  const colon = message.indexOf(": ");
  if (colon < 0 || colon + ": ".length >= maxReason) return message.slice(-maxReason);
  return withEnd(message.slice(0, colon), message.slice(colon + 2));
}

/** A TirionError reads `what happened: output`. */
export const tirionReason = ({ message }: TirionError) => shortReason(message);

/** The commit and pull request title: one issue, or the group Scout took from one file. */
export function fixTitle({ issue, related }: Pass): string {
  const { rule, file } = issue!;
  return related.length > 0 ? `Fix ${related.length + 1} SonarQube ${rule} issues in ${file}` : `Fix SonarQube ${rule} in ${file}`;
}

/** Whether `file` is, or is inside, one of the protected paths. */
export const isProtected = (protectedPaths: string[], file: string) =>
  protectedPaths.some((path) => file === path || file.startsWith(path.endsWith("/") ? path : `${path}/`));

/** Logs the start and the end of a step that has work to do. */
export async function logged(
  deps: Deps,
  step: string,
  pass: Pass,
  work: () => Promise<Pass>,
): Promise<Pass> {
  deps.log.append({ passId: pass.id, step, event: "start", detail: pass.issue?.key });
  const next = await work();
  // The key comes first: Scout reads it back to leave finished issues alone.
  const outcome = [next.issue?.key, next.reason ?? next.prUrl].filter(Boolean).join(": ");
  const skipped = step === "scout" ? next.skipped.map(({ key, reason }) => `; skipped ${key} (${reason})`) : [];
  // Before the skips: the report reads each of them up to the end of the entry.
  const remembered = step === "scout" && next.remembered ? `; remembered ${next.remembered} risky` : "";
  const related = step === "scout" && next.related.length > 0 ? `; related ${next.related.map(({ key }) => key).join(", ")}` : "";
  const event = next.status === "active" ? "done" : next.status;
  deps.log.append({ passId: pass.id, step, event, detail: outcome + remembered + related + skipped.join("") });
  return next;
}

/** `label` is `<passId> <step>`: it names the supervised session. */
export async function ask(deps: Deps, prompt: string, readOnly: boolean, label: string, acceptIncomplete = false) {
  const { workdir: cwd, tirionTimeoutMinutes } = deps.config;
  let last: Awaited<ReturnType<TirionWorker>> | undefined;
  const worker: TirionWorker = async (call) => (last = await deps.worker(call));
  const answer = await askTirion(worker, { prompt, cwd, readOnly, timeoutMs: tirionTimeoutMinutes * 60_000, label });
  // Only the Fixer may go on with an answer that Tirion's own verification did not pass.
  if (answer.incomplete && !acceptIncomplete) throw new TirionError(failureMessage(last!));
  return answer;
}

/** A failed attempt: the first goes back to the fixer, the second, or a final one, drops the issue. */
export async function fail(deps: Deps, pass: Pass, reason: string, final = pass.attempt === 2): Promise<Pass> {
  const short = reason.slice(0, maxReason);
  if (!final) return { ...pass, status: "retry", reason: short };
  const open = await findPullRequest(deps.run, deps.config, pass.branch!);
  if (open) await closePullRequest(deps.run, deps.config, open.number, short);
  return { ...pass, status: "dropped", reason: short };
}

/** Counts a failed Tirion run as a failed attempt. A usage limit is left to the caller. */
export async function orFail(deps: Deps, pass: Pass, work: () => Promise<Pass>): Promise<Pass> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof TirionError)) throw error;
    return fail(deps, pass, tirionReason(error));
  }
}
