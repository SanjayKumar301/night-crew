import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadCheckpoint } from "./checkpoint.ts";
import type { Config } from "./config.ts";
import { ShiftLog } from "./log.ts";
import { writeReport } from "./report.ts";
import { shortReason, type Deps } from "./steps/step.ts";
import { UsageLimitError } from "./tirion.ts";
import { runPass } from "./workflow.ts";

export type ShiftDeps = Deps & {
  checkpointFile: string;
  reportFile: string;
  /** Closes the Tirion sessions a killed crew left running; returns how many. */
  sweep: () => Promise<number>;
  /** Runs `task` every `ms` until the returned function is called. */
  every: (ms: number, task: () => void) => () => void;
};

const minute = 60_000;

const note = ({ log }: Deps, event: string, detail?: string) =>
  log.append({ passId: null, step: "shift", event, detail });

/** Runs passes until `shiftHours` after the log's first entry. */
export async function runShift(deps: ShiftDeps): Promise<void> {
  const { log, config, now, every } = deps;
  const last = log.read().at(-1);
  if (last) {
    const minutes = Math.round((now().getTime() - Date.parse(last.at)) / minute);
    note(deps, "restarted", `${minutes} minutes after the last log entry`);
  } else {
    note(deps, "started", `${config.repo}, ${config.shiftHours} hours`);
  }
  const end = Date.parse(log.read()[0]!.at) + config.shiftHours * 60 * minute;
  const swept = await deps.sweep();
  if (swept > 0) note(deps, "swept", `${swept} stale Tirion sessions`);

  const stop = every(10 * minute, () => note(deps, "still running"));
  try {
    while (now().getTime() < end) await turn(deps, end);
    const unfinished = existsSync(deps.checkpointFile);
    note(deps, "ended", unfinished ? "an unfinished pass is kept for the next shift" : undefined);
    writeReport(log, deps.reportFile);
  } finally {
    stop();
  }
}

/** One pass, or one failed try at it, and the wait that follows. */
async function turn(deps: ShiftDeps, end: number): Promise<void> {
  const started = deps.now().getTime();
  try {
    await runPass(deps, deps.checkpointFile);
    writeReport(deps.log, deps.reportFile);
  } catch (error) {
    if (error instanceof UsageLimitError) {
      note(deps, "waiting", "waiting for Claude limit");
      return deps.sleep(15 * minute);
    }
    note(deps, "error", shortReason(String((error as Error)?.message ?? error)));
    return deps.sleep(5 * minute);
  }
  const next = Math.min(started + deps.config.minutesBetweenPasses * minute, end);
  await deps.sleep(Math.max(0, next - deps.now().getTime()));
}

type Saved = { log: string; repo: string; hours: number };
export type Shift = { logFile: string; reportFile: string; hours: number; close: () => void };

export const reportFileFor = (logFile: string) => `${logFile.replace(/\.jsonl$/, "")}-report.md`;

/** The unfinished shift if there is one, else a new one. It is remembered until `close`. */
export function openShift(
  dirs: { state: string; runs: string },
  config: Config,
  hours: number | undefined,
  now: Date,
): Shift {
  const file = join(dirs.state, "shift.json");
  const saved = unfinished(file);
  if (saved && saved.repo !== config.repo) {
    throw new Error(
      `a shift for ${saved.repo} is unfinished (${saved.log}): run it with its config, or delete ${file} to give it up`,
    );
  }
  checkTarget(join(dirs.state, "checkpoint.json"), config.repo);

  const shift: Saved = {
    log: saved?.log ?? join(dirs.runs, `${config.repo.split("/").at(-1)}-${stamp(now)}.jsonl`),
    repo: config.repo,
    hours: hours ?? saved?.hours ?? config.shiftHours,
  };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(shift));
  renameSync(`${file}.tmp`, file);
  return {
    logFile: shift.log,
    reportFile: reportFileFor(shift.log),
    hours: shift.hours,
    close: () => rmSync(file, { force: true }),
  };
}

function unfinished(file: string): Saved | undefined {
  if (!existsSync(file)) return undefined;
  const saved = JSON.parse(readFileSync(file, "utf8")) as Saved;
  // A kill can come between the shift's end and the removal of the file.
  const ended = new ShiftLog(saved.log).read().some(({ step, event }) => step === "shift" && event === "ended");
  return ended ? undefined : saved;
}

/** A pass left by one target must not be carried on in another's repo. */
function checkTarget(checkpointFile: string, repo: string): void {
  const input = loadCheckpoint(checkpointFile)?.state.input as { repo?: string } | undefined;
  if (input?.repo && input.repo !== repo) {
    throw new Error(
      `${checkpointFile} holds an unfinished pass of ${input.repo}: run its config first, or delete the file`,
    );
  }
}

/** Local date and time, fit for a file name. */
function stamp(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  const day = [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())];
  return [...day, two(date.getHours()), two(date.getMinutes()), two(date.getSeconds())].join("-");
}

/** Takes the lock file for this process; the returned function gives it back. */
export function takeLock(file: string): () => void {
  mkdirSync(dirname(file), { recursive: true });
  const take = () => writeFileSync(file, String(process.pid), { flag: "wx" });
  try {
    take();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const pid = Number(readFileSync(file, "utf8"));
    if (isRunning(pid)) throw new Error(`another crew process is running (pid ${pid}, ${file})`);
    rmSync(file);
    take();
  }
  return () => rmSync(file, { force: true });
}

function isRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0); // signal 0 only asks whether the process is there
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
