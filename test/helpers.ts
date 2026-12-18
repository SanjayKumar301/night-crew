import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { runCommand, type Run } from "../src/command.ts";
import type { Config } from "../src/config.ts";
import { ShiftLog } from "../src/log.ts";
import { CrewMemory } from "../src/memory.ts";
import type { Deps } from "../src/steps/step.ts";
import type { Issue, Pass } from "../src/types.ts";
import type { TirionWorker } from "../src/worker.ts";

export const issue: Issue = {
  key: "AZ1", rule: "typescript:S1", severity: "MAJOR", message: "Remove this", file: "src/a.ts", line: 1,
};

/** The same rule and file as `issue`, so Scout groups it with that one. */
export const sibling = (key: string, line: number): Issue => ({ ...issue, key, line });

export const pass = (fields: Partial<Pass> = {}): Pass => ({
  id: "p1", status: "active", attempt: 1, issue, skipped: [], related: [], branch: null, reason: null, prNumber: null, prUrl: null,
  ...fields,
});

/** A pass whose first fix is already committed by the fixer. */
export const onBranch = (fields: Partial<Pass> = {}): Pass => pass({ branch: "night/AZ1", ...fields });

type Result = Awaited<ReturnType<Run>>;
const ok = (stdout = ""): Result => ({ code: 0, stdout, stderr: "", timedOut: false });

export type World = {
  issues?: Issue[];
  /** Answers one Tirion call: the final text, or a failed command. */
  tirion?: (prompt: string) => string | Partial<Result>;
  /** Gate statuses in order; the last one repeats. OLD_ERROR is an ERROR still reported for the previous commit. */
  gates?: ("OK" | "ERROR" | "NONE" | "OLD_ERROR")[];
  check?: (command: string[]) => Partial<Result>;
};

export function setup(t: TestContext, world: World = {}) {
  const root = mkdtempSync(join(tmpdir(), "night-crew-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git");
  const workdir = join(root, "work");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: workdir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(workdir, file)), { recursive: true });
    writeFileSync(join(workdir, file), text);
  };

  execFileSync("git", ["init", "--bare", "--initial-branch=main", origin], { stdio: "ignore" });
  execFileSync("git", ["clone", origin, workdir], { stdio: "ignore" });
  for (const [name, value] of [["user.name", "Crew"], ["user.email", "crew@example.com"], ["core.autocrlf", "false"]]) {
    git("config", name!, value!);
  }
  write("src/a.ts", "old\n");
  write("test/a.test.ts", "test\n");
  git("add", "-A");
  git("commit", "-m", "Start");
  git("push", "origin", "HEAD:main");

  const prompts: { text: string; args: string[]; label: string }[] = [];
  const checks: string[][] = [];
  const pulls: { number: number; url: string; head: string; state: "open" | "closed"; comment?: string }[] = [];
  const gates = [...(world.gates ?? ["OK"])];
  const sleeps: number[] = [];
  let time = Date.parse("2026-12-18T00:00:00Z");

  const gh = (args: string[]): Result => {
    const value = (name: string) => args[args.indexOf(name) + 1]!;
    if (args[1] === "list") {
      const found = pulls.filter((pull) => pull.head === value("--head") && pull.state === value("--state"));
      return ok(JSON.stringify(found.map(({ number, url }) => ({ number, url }))));
    }
    if (args[1] === "create") {
      const number = pulls.length + 1;
      const url = `https://github.com/me/fork/pull/${number}`;
      pulls.push({ number, url, head: value("--head"), state: "open" });
      return ok(`${url}\n`);
    }
    const pull = pulls.find((each) => each.number === Number(args[2]))!;
    pull.state = "closed";
    pull.comment = value("--comment");
    return ok();
  };

  const run: Run = async (command, args, options) => {
    if (command === "git") return runCommand(command, args, options);
    if (command === "gh") return gh(args);
    checks.push([command, ...args]);
    return { ...ok(), ...world.check?.([command, ...args]) };
  };

  const worker: TirionWorker = async ({ prompt, args, label }) => {
    prompts.push({ text: prompt, args, label });
    const answer = world.tirion?.(prompt) ?? "";
    return typeof answer === "string" ? ok(JSON.stringify({ final_text: answer })) : { ...ok(), ...answer };
  };

  const fetcher = (async (input: URL) => {
    if (input.pathname === "/api/project_pull_requests/list") {
      const gate = gates.length > 1 ? gates.shift() : gates[0];
      const old = gate === "OLD_ERROR";
      const pullRequests = pulls.map(({ number, head }) => ({
        key: String(number),
        commit: { sha: git("rev-parse", old ? `${head}~1` : head) },
        status: { qualityGateStatus: old ? "ERROR" : gate },
      }));
      return Response.json({ pullRequests });
    }
    const issues = (world.issues ?? [issue]).map(({ file, ...found }) => ({ ...found, component: `fork:${file}` }));
    return Response.json({ paging: { total: issues.length }, issues });
  }) as typeof fetch;

  const config: Config = {
    repo: "me/fork", baseBranch: "main", workdir, sonarProject: "fork", sonarUrl: "https://sonar.invalid",
    checks: [["npm", "run", "lint"], ["npm", "test"]], protectedPaths: ["test/"],
    minutesBetweenPasses: 30, shiftHours: 8, tirionTimeoutMinutes: 20,
  };
  const deps: Deps = {
    config,
    log: new ShiftLog(join(root, "log.jsonl"), () => new Date(time)),
    memory: new CrewMemory(join(root, "memory.json")),
    run,
    worker,
    fetcher,
    now: () => new Date(time),
    sleep: async (ms) => {
      sleeps.push(ms);
      time += ms;
    },
  };

  /** Commits a change on the issue's branch, as the fixer would have. */
  const branchWith = (file: string, text: string) => {
    git("checkout", "-b", "night/AZ1", "origin/main");
    write(file, text);
    git("add", "-A");
    git("commit", "-m", "Fix");
  };

  return { deps, git, write, branchWith, prompts, checks, pulls, sleeps };
}
