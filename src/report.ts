import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ShiftLog } from "./log.ts";
import type { LogEntry } from "./types.ts";

// What keeps the report to about one screen.
const listed = 8;
const textLength = 150;

export function writeReport(log: ShiftLog, file: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, buildReport(log.read()));
}

export function buildReport(entries: LogEntry[]): string {
  if (entries.length === 0) return "The log is empty.\n";
  // Outcomes come from the record entries only.
  const records = entries.filter(({ step }) => step === "record");
  const merge = records.filter(({ event }) => event === "passed").map((each) => outcome(each.detail));
  const dropped = records.filter(({ event }) => event === "dropped").map((each) => outcome(each.detail));
  const idle = records.filter(({ event }) => event === "idle").length;
  const skipped = skippedIssues(entries, new Set([...merge, ...dropped].map(({ key }) => key)));
  const ended = entries.findLast(({ step, event }) => step === "shift" && event === "ended");
  const hours = (Date.parse(entries.at(-1)!.at) - Date.parse(entries[0]!.at)) / 3_600_000;

  const counts = [
    `${merge.length} pull ${merge.length === 1 ? "request" : "requests"} to merge`,
    `${dropped.length} dropped`,
    `${skipped.length} skipped as too risky`,
    `${idle} ${idle === 1 ? "pass" : "passes"} without an issue`,
  ];
  const parts = [
    `${hours.toFixed(1)} hours on shift: ${counts.join(", ")}.`,
    // Never shortened: these are what the reader has to act on.
    section("What needs you", merge.map(({ key, text }) => `Merge or reject ${text} (issue ${key})`), Infinity),
    section("Tried and dropped", dropped.map(({ key, text }) => `${key}: ${short(text)}`)),
    section("Skipped as too risky", skipped.map(([key, reason]) => `${key}: ${short(reason)}`)),
    section("What went wrong", troubles(entries)),
    ended?.detail ? `When time was up, ${ended.detail}.` : "",
    closing(ended !== undefined, merge.length),
  ];
  return `${parts.filter(Boolean).join("\n\n")}\n`;
}

function closing(ended: boolean, waiting: number): string {
  if (!ended) return "This is the report so far: the log has no end of shift yet.";
  return waiting > 0 ? "Coffee first, then the merge button." : "Nothing to merge, so breakfast can have your full attention.";
}

function section(title: string, items: string[], most = listed): string {
  if (items.length === 0) return "";
  const shown = items.slice(0, most).map((item) => `- ${item}`);
  if (items.length > most) shown.push(`- and ${items.length - most} more in the log`);
  return `## ${title}\n\n${shown.join("\n")}`;
}

function short(text: string): string {
  const line = text.split(/\s+/).join(" ");
  return line.length > textLength ? `${line.slice(0, textLength)}…` : line;
}

/** A record's detail is "<issue key>: <reason or pull request URL>". */
function outcome(detail = ""): { key: string; text: string } {
  const [key, ...rest] = detail.split(": ");
  return { key: key!, text: rest.join(": ") };
}

/** Scout's entries end in "; skipped <key> (<reason>)" for each; each issue is kept once. */
function skippedIssues(entries: LogEntry[], tried: Set<string>): [string, string][] {
  const found = new Map<string, string>();
  for (const { step, detail = "" } of entries) {
    if (step !== "scout") continue;
    for (const part of detail.split("; skipped ").slice(1)) {
      const open = part.indexOf(" (");
      const key = part.slice(0, open);
      if (open > 0 && !tried.has(key) && !found.has(key)) found.set(key, part.slice(open + 2, -1));
    }
  }
  return [...found];
}

const clock = (at: string) => {
  const date = new Date(at);
  return [date.getHours(), date.getMinutes()].map((value) => String(value).padStart(2, "0")).join(":");
};

type Trouble = { text: string; first: string; last: string; count: number };

/** Restarts, limits, errors and passes that failed to pick an issue; repeats in a row are told once. */
function troubles(entries: LogEntry[]): string[] {
  const found: Trouble[] = [];
  let restart: Trouble | undefined;
  for (const entry of entries) {
    // The first resume after a restart tells where the work was picked up.
    if (entry.step === "shift" && entry.event === "resumed" && restart) restart.text += `; picked up at ${entry.detail}`;
    const text = trouble(entry);
    if (!text) {
      if (entry.event === "resumed") restart = undefined;
      continue;
    }
    const previous = found.at(-1);
    if (previous?.text === text) {
      previous.last = entry.at;
      previous.count++;
    } else {
      found.push({ text, first: entry.at, last: entry.at, count: 1 });
    }
    restart = entry.event === "restarted" ? found.at(-1) : undefined;
  }
  return found.map(({ text, first, last, count }) =>
    count === 1 ? `${clock(first)}: ${text}` : `${clock(first)} to ${clock(last)}: ${text} (${count} times)`);
}

function trouble({ step, event, detail = "" }: LogEntry): string | null {
  if (step === "shift") {
    if (event === "restarted") return `stopped and restarted, ${detail}`;
    if (event === "waiting") return detail;
    if (event === "error") return `error: ${short(detail)}`;
  }
  // Finding nothing safe is not a fault; a Scout that could not choose is.
  const failed = step === "record" && event === "idle" && /^(tirion |scout answer|chose an unknown)/.test(detail);
  return failed ? `no issue taken: ${short(detail)}` : null;
}
