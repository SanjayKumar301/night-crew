import { git } from "../git.ts";
import { noteAbout, type Note } from "../memory.ts";
import { listOpenIssues } from "../sonar.ts";
import { TirionError } from "../tirion.ts";
import type { Issue, Pass } from "../types.ts";
import { ask, isProtected, logged, maxReason, tirionReason, type Deps } from "./step.ts";

export async function scout(pass: Pass, deps: Deps): Promise<Pass> {
  if (pass.status !== "active" || pass.issue) return pass;
  return logged(deps, "scout", pass, () => pick(pass, deps));
}

const idle = (pass: Pass, reason: string): Pass => ({ ...pass, status: "idle", reason: reason.slice(0, maxReason) });

async function pick(start: Pass, deps: Deps): Promise<Pass> {
  const issues = await listOpenIssues(deps.fetcher, deps.config);
  const notes = await deps.memory.notes();
  const tried = await triedKeys(deps, issues, notes);
  const open = issues.filter(({ key, file }) => !tried.has(key) && !isProtected(deps.config.protectedPaths, file));
  const isRisky = (issue: Issue) => notes.some((note) => note.kind === "skipped" && sameIssue(note, issue));
  const candidates = open.filter((issue) => !isRisky(issue));
  const remembered = open.length - candidates.length;
  const pass = remembered > 0 ? { ...start, remembered } : start;
  if (candidates.length === 0) return idle(pass, "no candidate issues");

  try {
    const { text } = await ask(deps, prompt(candidates), true, `${pass.id} scout`);
    const { key, reason, skipped } = parse(text);
    const known = new Map(issues.map((issue) => [issue.key, issue]));
    const found = { ...pass, skipped: skipped.filter((each) => known.has(each?.key) && !isRisky(known.get(each.key)!)) };
    for (const { key: skippedKey, reason: why } of found.skipped) {
      const at = deps.now().toISOString();
      await deps.memory.remember(noteAbout(known.get(skippedKey)!, { kind: "skipped", reason: String(why), at }));
    }
    const issue = candidates.find((each) => each.key === key);
    if (issue) return { ...found, issue, related: relatedTo(issue, candidates, found.skipped) };
    return idle(found, key === null ? `nothing chosen: ${reason}` : `chose an unknown issue: ${key}`);
  } catch (error) {
    if (!(error instanceof TirionError)) throw error;
    return idle(pass, tirionReason(error));
  }
}

const mostRelated = 9;

/** The other candidates of the same rule in the same file that Tirion did not just reject, in line order. */
function relatedTo(issue: Issue, candidates: Issue[], skipped: Pass["skipped"]): Issue[] {
  return candidates
    .filter((each) => each.key !== issue.key && each.rule === issue.rule && each.file === issue.file)
    .filter((each) => !skipped.some(({ key }) => key === each.key))
    .sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity))
    .slice(0, mostRelated);
}

/** A skip holds only while SonarQube reports the issue as it was: another line or message is judged again. */
const sameIssue = (note: Note, issue: Issue) =>
  note.key === issue.key && note.rule === issue.rule && note.line === issue.line && note.message === issue.message;

async function triedKeys(deps: Deps, issues: Issue[], notes: Note[]): Promise<Set<string>> {
  await git(deps.run, deps.config, "fetch", "--prune", "origin");
  const refs = await git(
    deps.run, deps.config, "for-each-ref", "--format=%(refname)", "refs/heads/night", "refs/remotes/origin/night",
  );
  const branches = new Set(refs.split("\n").map((ref) => ref.slice(ref.lastIndexOf("/") + 1)));
  const finished = deps.log.read().filter(({ event }) => event === "dropped" || event === "passed");
  const inLog = ({ key }: Issue) =>
    finished.some(({ detail }) => detail === key || detail?.startsWith(`${key}:`));
  const inMemory = ({ key }: Issue) => notes.some((note) => note.kind === "finished" && note.key === key);
  const handled = (issue: Issue) => branches.has(issue.key) || inLog(issue) || inMemory(issue);
  return new Set(issues.filter(handled).map((issue) => issue.key));
}

const prompt = (candidates: Issue[]) => `Choose one SonarQube issue that is safe to fix in this repository:
a small, local change that cannot alter behaviour. Do not change any file.
Before calling an issue risky, open its file at its line. Give the reason in one sentence.

Answer with JSON only, in this shape:
{"key": string|null, "reason": string, "skipped": [{"key": string, "reason": string}]}
Answer with exactly one JSON object; if you change your mind, give only the final answer.
Use null for "key" if none is safe. List the issues you rejected in "skipped".

Issues:
${JSON.stringify(candidates)}
`;

type Choice = { key: unknown; reason: string; skipped: Pass["skipped"] };

/** The end of the JSON object that starts at `start`, counting braces and skipping strings; -1 if it never closes. */
function objectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let at = start; at < text.length; at++) {
    const char = text[at];
    if (inString) {
      if (char === "\\") at++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return at;
  }
  return -1;
}

/** The last complete top-level JSON object with a "key" property: Tirion may correct itself before its final answer. */
function lastChoice(text: string): Partial<Choice> | undefined {
  let found: Partial<Choice> | undefined;
  let at = text.indexOf("{");
  while (at !== -1) {
    const end = objectEnd(text, at);
    if (end !== -1) {
      try {
        const value: unknown = JSON.parse(text.slice(at, end + 1));
        if (value !== null && typeof value === "object" && "key" in value) found = value;
      } catch {
        // Not JSON: look for an object further on.
      }
    }
    // Past a whole object, never inside it: a skipped entry of a broken answer has a "key" too, and must not be taken as the choice.
    at = text.indexOf("{", end === -1 ? at + 1 : end + 1);
  }
  return found;
}

function parse(text: string): Choice {
  const choice = lastChoice(text);
  if (!choice) throw new TirionError(`scout answer is not JSON: ${text}`);
  const { key, reason, skipped } = choice;
  return { key: key ?? null, reason: String(reason), skipped: Array.isArray(skipped) ? skipped : [] };
}
