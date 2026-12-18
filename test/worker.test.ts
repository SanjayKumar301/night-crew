import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createTirionWorker } from "../src/worker.ts";

// Echoes its stdin and the variable that must not reach it as result JSON.
const script = `
let input = "";
process.stdin.setEncoding("utf8").on("data", (chunk) => (input += chunk)).on("end", () => {
  process.stdout.write(JSON.stringify({ final_text: input, secret: process.env.NIGHT_CREW_SECRET ?? null }));
});
`;

test("a worker run is a saved session that gets the prompt on stdin and only the listed variables", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "night-crew-worker-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.NIGHT_CREW_SECRET = "hidden";
  t.after(() => delete process.env.NIGHT_CREW_SECRET);
  const file = join(dir, "echo.js");
  writeFileSync(file, script);
  const sessions = join(dir, "sessions.json");

  const { worker, sweep, dispose } = createTirionWorker(sessions, process.execPath);
  t.after(dispose);
  const result = await worker({ prompt: "Fix it", cwd: dir, args: [file], timeoutMs: 30_000, label: "p1 fixer" });

  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), { final_text: "Fix it", secret: null });
  assert.ok(readFileSync(sessions).length > 0);
  assert.equal(await sweep(), 0);
});

test("a failed run is a result, not an exception", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "night-crew-worker-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "fail.js");
  writeFileSync(file, 'console.error("boom"); process.exit(3);');

  const { worker, dispose } = createTirionWorker(join(dir, "sessions.json"), process.execPath);
  t.after(dispose);
  const result = await worker({ prompt: "x", cwd: dir, args: [file], timeoutMs: 30_000, label: "p1 scout" });

  assert.equal(result.code, 3);
  assert.match(result.stderr, /boom/);
});

test("a session left running by a crew that was killed is swept by the next crew", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "night-crew-worker-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sessions = join(dir, "sessions.json");
  const hang = join(dir, "hang.js");
  writeFileSync(hang, "setInterval(() => {}, 1000);");
  // A crew that starts a Tirion session and is killed while it runs.
  const crew = join(dir, "crew.mjs");
  writeFileSync(crew, `
import { createTirionWorker } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "src", "worker.ts")).href)};
const { worker } = createTirionWorker(${JSON.stringify(sessions)}, process.execPath);
setTimeout(() => process.stdout.write("started\\n"), 1500);
await worker({ prompt: "Fix it", cwd: ${JSON.stringify(dir)}, args: [${JSON.stringify(hang)}], timeoutMs: 60_000, label: "p1 fixer" });
`);
  const killed = spawn(process.execPath, [crew], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve) => killed.stdout.on("data", () => resolve()));
  killed.kill("SIGKILL");
  await new Promise((resolve) => killed.on("close", resolve));

  const { sweep, dispose } = createTirionWorker(sessions, process.execPath);
  t.after(dispose);
  assert.equal(await sweep(), 1);
  assert.equal(await sweep(), 0);
});
