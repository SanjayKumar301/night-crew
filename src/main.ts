import { isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { runCommand } from "./command.ts";
import { loadConfig } from "./config.ts";
import { consoleLine, ShiftLog } from "./log.ts";
import { CrewMemory } from "./memory.ts";
import { writeReport } from "./report.ts";
import { openShift, reportFileFor, runShift, takeLock } from "./shift.ts";
import { createTirionWorker } from "./worker.ts";

const { values } = parseArgs({
  options: {
    config: { type: "string", default: "crew.config.json" },
    hours: { type: "string" },
    report: { type: "string" },
  },
});

if (values.report) {
  const logFile = insideCrewFolder("--report", values.report);
  const file = reportFileFor(logFile);
  writeReport(new ShiftLog(logFile), file);
  console.log(`Report written to ${file}`);
} else {
  await start(insideCrewFolder("--config", values.config), values.hours);
}

/** A path given on the command line, resolved against the crew folder; one that lands outside it is refused. */
function insideCrewFolder(option: string, given: string): string {
  const path = resolve(given);
  const fromCrew = relative(process.cwd(), path);
  if (fromCrew.startsWith("..") || isAbsolute(fromCrew)) {
    throw new Error(`${option} ${given} is outside the crew folder ${process.cwd()}`);
  }
  return path;
}

async function start(configFile: string, given: string | undefined): Promise<void> {
  const hours = given === undefined ? undefined : Number(given);
  if (hours !== undefined && !(Number.isFinite(hours) && hours > 0)) {
    throw new Error("--hours must be a positive number");
  }
  const config = loadConfig(configFile);
  const unlock = takeLock(join("state", "lock"));
  const { worker, sweep, dispose } = createTirionWorker(join("state", "tirion-sessions.json"));
  try {
    const shift = openShift({ state: "state", runs: "runs" }, config, hours, new Date());
    console.log(`Night Crew on ${config.repo}, logging to ${shift.logFile}`);
    await runShift({
      config: { ...config, shiftHours: shift.hours },
      log: new ShiftLog(shift.logFile, undefined, (entry) => console.log(consoleLine(entry))),
      memory: await CrewMemory.open(join("state", `memory-${config.repo.split("/").pop()}.json`)),
      run: runCommand,
      worker,
      sweep,
      fetcher: fetch,
      now: () => new Date(),
      sleep: (ms) => sleep(ms),
      every: (ms, task) => {
        const timer = setInterval(task, ms);
        return () => clearInterval(timer);
      },
      checkpointFile: join("state", "checkpoint.json"),
      reportFile: shift.reportFile,
    });
    shift.close();
    console.log(`Shift over. Report: ${shift.reportFile}`);
  } finally {
    dispose();
    unlock();
  }
}
