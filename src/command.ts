import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { join } from "node:path";

export type Run = (
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs: number },
) => Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }>;

const windows = process.platform === "win32";
// Absolute, so that a taskkill planted on PATH is never started.
const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");

// npm is a .cmd file on Windows, which only a shell can start, so its arguments need quoting.
const quote = (arg: string) => (/^[\w./:=@-]+$/.test(arg) ? arg : `"${arg}"`);

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (!windows) process.kill(-child.pid, "SIGKILL");
  // If taskkill is refused, at least the command itself must stop.
  else if (spawnSync(taskkill, ["/pid", String(child.pid), "/t", "/f"]).status !== 0) child.kill("SIGKILL");
  // A process that escaped the tree must not keep the pipes, and so the caller, open.
  child.stdout?.destroy();
  child.stderr?.destroy();
}

export const runCommand: Run = (command, args, { cwd, timeoutMs }) =>
  new Promise((resolve) => {
    // No stdin: tirion would otherwise wait to read more prompt from it.
    const options = { cwd, stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"], detached: !windows };
    const child = windows && command === "npm"
      ? spawn([command, ...args.map(quote)].join(" "), { ...options, shell: true })
      : spawn(command, args, options);

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);

    child.on("error", (error) => (stderr += error.message));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr, timedOut });
    });
  });
