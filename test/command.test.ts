import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runCommand } from "../src/command.ts";

const options = { cwd: process.cwd(), timeoutMs: 30_000 };

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("a command returns its exit code and output", async () => {
  const script = "process.stdout.write(process.argv[1]); process.stderr.write('warn'); process.exit(3)";
  assert.deepEqual(await runCommand(process.execPath, ["-e", script, "a & b"], options), {
    code: 3, stdout: "a & b", stderr: "warn", timedOut: false,
  });
});

test("a command that cannot start fails with the reason", async () => {
  const result = await runCommand("night-crew-no-such-command", [], options);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /ENOENT/);
});

test("npm runs, also on Windows", async () => {
  const result = await runCommand("npm", ["--version"], options);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /^\d+\./);
});

test("a timed-out command is killed with its whole process tree", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "night-crew-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pidFile = join(dir, "grandchild.pid");
  const script = `
    const child = require("node:child_process").spawn(
      process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "inherit" });
    require("node:fs").writeFileSync(process.argv[1], String(child.pid));
    setTimeout(() => {}, 60000);`;

  const result = await runCommand(process.execPath, ["-e", script, pidFile], { ...options, timeoutMs: 3000 });

  assert.equal(result.timedOut, true);
  assert.notEqual(result.code, 0);
  assert.equal(existsSync(pidFile), true);
  const pid = Number(readFileSync(pidFile, "utf8"));
  for (let tries = 0; tries < 50 && isAlive(pid); tries++) await sleep(100);
  assert.equal(isAlive(pid), false);
});
