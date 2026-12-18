// Runs one pass with fake tools, for crash.test.ts to kill. Every Tirion call is noted in <dir>/calls.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import type { Run } from "../src/command.ts";
import { ShiftLog } from "../src/log.ts";
import { CrewMemory } from "../src/memory.ts";
import { runPass } from "../src/workflow.ts";
import type { TirionWorker } from "../src/worker.ts";
import { issue } from "./helpers.ts";

const [dir, hang] = process.argv.slice(2) as [string, string?];
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "", timedOut: false });

const roles = [["Choose one", "scout"], ["Fix this", "fix"], ["Review this", "review"]] as const;
const answers = { scout: JSON.stringify({ key: issue.key, reason: "small", skipped: [] }), fix: "", review: "APPROVE" };

const worker: TirionWorker = async ({ prompt }) => {
  const role = roles.find(([start]) => prompt.startsWith(start))![1];
  appendFileSync(join(dir, "calls"), `${role}\n`);
  if (role === hang) {
    process.stdout.write("hanging\n");
    // Held until the test kills this process.
    await new Promise(() => setInterval(() => {}, 1000));
  }
  return ok(JSON.stringify({ final_text: answers[role] }));
};

const run: Run = async (command, args) => {
  if (command === "gh") return ok(args[1] === "list" ? "[]" : "https://github.com/me/fork/pull/1\n");
  if (args[0] === "status" || args[0] === "diff") return ok("src/a.ts");
  return ok(args[0] === "rev-parse" ? "abc" : "");
};

const fetcher = (async (input: URL) => {
  if (input.pathname === "/api/project_pull_requests/list") {
    return Response.json({ pullRequests: [{ key: "1", commit: { sha: "abc" }, status: { qualityGateStatus: "OK" } }] });
  }
  const { file, ...found } = issue;
  return Response.json({ paging: { total: 1 }, issues: [{ ...found, component: `fork:${file}` }] });
}) as typeof fetch;

const pass = await runPass(
  {
    config: {
      repo: "me/fork", baseBranch: "main", workdir: dir, sonarProject: "fork", sonarUrl: "https://sonar.invalid",
      checks: [], protectedPaths: ["test/"], minutesBetweenPasses: 30, shiftHours: 8, tirionTimeoutMinutes: 20,
    },
    log: new ShiftLog(join(dir, "log.jsonl")),
    memory: new CrewMemory(join(dir, "memory.json")),
    run,
    worker,
    fetcher,
    now: () => new Date(),
    sleep: async () => {},
  },
  join(dir, "checkpoint.json"),
);
process.stdout.write(`${pass.status}\n`);
