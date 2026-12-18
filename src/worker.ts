import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import {
  createShellSubagentProfile, FileSubagentSessionStore, LocalSandbox, SubagentSupervisor,
} from "@future-agi/omega-core";

export type TirionWorker = (request: {
  prompt: string;
  cwd: string;
  args: string[];
  timeoutMs: number;
  label: string;
}) => Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }>;

// The only variables Tirion gets: where it finds its sign-in and its programs.
const passed = [
  "PATH", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "ProgramData", "ProgramFiles", "USERNAME",
  "COMPUTERNAME", "PATHEXT", "ComSpec",
];

function findTirion(): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const file = join(dir, "tirion.exe");
    if (dir && existsSync(file)) return file;
  }
  throw new Error("tirion.exe is not on PATH");
}

/** Runs Tirion as an Omega-supervised session. `command` is the program, found on PATH unless given. */
export function createTirionWorker(sessionsFile: string, command = findTirion()) {
  // A fixed id: Omega sweeps only its own supervisor's sessions, so a restarted crew must be the same supervisor as the one that was killed.
  const supervisor = new SubagentSupervisor({ store: new FileSubagentSessionStore(sessionsFile), supervisorId: "night-crew" });
  const env = Object.fromEntries(
    passed.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]])),
  ) as Record<string, string>;

  const worker: TirionWorker = async ({ prompt, cwd, args, timeoutMs, label }) => {
    const sandbox = new LocalSandbox({ mode: "local", root: cwd, inheritEnv: false });
    try {
      const profile = createShellSubagentProfile({ command, args, env, timeoutMs });
      const started = await supervisor.start({ task: prompt, profile, sandbox, timeoutMs, metadata: { label } });
      const { result, error } = await supervisor.wait(started.id);
      if (!result) return { code: 1, stdout: "", stderr: error ?? "no result", timedOut: false };
      return { code: result.exitCode, stdout: result.stdout, stderr: result.stderr, timedOut: result.timedOut };
    } finally {
      sandbox.dispose();
    }
  };

  /** Closes the sessions a killed crew left running; returns how many. */
  const sweep = async () => (await supervisor.sweepStaleSessions("the crew was restarted")).length;

  return { worker, sweep, dispose: () => supervisor.dispose() };
}
