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
  const remembered = rememberedRisky(entries);
  const ended = entries.findLast(({ step, event }) => step === "shift" && event === "ended");
  const off = silences(entries);
  const offHours = off.reduce((sum, { hours }) => sum + hours, 0);
  const hours = (Date.parse(entries.at(-1)!.at) - Date.parse(entries[0]!.at)) / 3_600_000 - offHours;

  const counts = [
    `${merge.length} pull ${merge.length === 1 ? "request" : "requests"} to merge`,
    `${dropped.length} dropped`,
    `${skipped.length} skipped as too risky`,
    `${idle} ${idle === 1 ? "pass" : "passes"} without an issue`,
  ];
  const parts = [
    `${hours.toFixed(1)} hours on shift${off.length ? ` (${offHours.toFixed(1)} hours off in between)` : ""}: ${counts.join(", ")}.`,
    remembered > 0 ? `Remembered ${remembered} risky issues from earlier passes and did not ask about them again.` : "",
    // Never shortened: these are what the reader has to act on.
    section("What needs you", merge.map(({ key, text, related }) => `Merge or reject ${text} (issue ${key}${related ? `, +${related} related` : ""})`), Infinity),
    section("Tried and dropped", dropped.map(({ key, text, related }) => `${key}${related ? ` (+${related} related)` : ""}: ${short(text)}`)),
    section("Skipped as too risky", skipped.map(([key, reason]) => `${key}: ${short(reason)}`)),
    section("What went wrong", troubles(entries, off)),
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

/** A record's detail is "<issue key>: <reason or pull request URL>", then " (+<n> related)" for a group. */
function outcome(detail = ""): { key: string; text: string; related: number } {
  const [key, ...rest] = detail.split(": ");
  const text = rest.join(": ");
  const group = text.lastIndexOf(" (+");
  const related = group < 0 ? null : /^ \(\+(\d+) related\)$/.exec(text.slice(group));
  return { key: key!, text: related ? text.slice(0, group) : text, related: Number(related?.[1] ?? 0) };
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

/** Scout's entries tell "; remembered <n> risky"; the same issues come back each pass, so the most is the count. */
function rememberedRisky(entries: LogEntry[]): number {
  const counts = entries.map(({ step, detail = "" }) => (step === "scout" ? /; remembered (\d+) risky/.exec(detail)?.[1] : undefined));
  return Math.max(0, ...counts.map(Number).filter(Number.isFinite));
}

const clock = (at: string) => {
  const date = new Date(at);
  return [date.getHours(), date.getMinutes()].map((value) => String(value).padStart(2, "0")).join(":");
};

type Trouble = { text: string; first: string; last: string; count: number };
type Silence = { start: string; end: string; hours: number };

// While the crew runs there is an entry at least every 10 minutes, so more than 15 minutes is a gap.
const gapMinutes = 15;

function silences(entries: LogEntry[]): Silence[] {
  const found: Silence[] = [];
  for (const [index, { at }] of entries.entries()) {
    const start = entries[index - 1]?.at;
    if (start === undefined) continue;
    const hours = (Date.parse(at) - Date.parse(start)) / 3_600_000;
    if (hours * 60 > gapMinutes) found.push({ start, end: at, hours });
  }
  return found;
}

/** Restarts, limits, errors and passes that failed to pick an issue; repeats in a row are told once. */
function troubles(entries: LogEntry[], off: Silence[]): string[] {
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
  const lines = found.map(({ text, first, last, count }) => ({
    first,
    line: count === 1 ? `${clock(first)}: ${text}` : `${clock(first)} to ${clock(last)}: ${text} (${count} times)`,
  }));
  for (const { start, end, hours } of off) {
    lines.push({
      first: start,
      line: `${clock(start)} to ${clock(end)}: no log entries for ${hours.toFixed(1)} hours (machine asleep or crew stopped)`,
    });
  }
  // The sort is stable, so entries at the same time keep their order.
  return lines.sort((a, b) => Date.parse(a.first) - Date.parse(b.first)).map(({ line }) => line);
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
